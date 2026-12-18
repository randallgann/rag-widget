-- Initialize the YouTube RAG database

-- Create extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
-- pgvector not needed - Qdrant handles vector storage

-- ENUM types (need to be created before tables that use them)
DROP TYPE IF EXISTS user_role_enum CASCADE;
DROP TYPE IF EXISTS product_surface_enum CASCADE;
DROP TYPE IF EXISTS status_enum CASCADE;
DROP TYPE IF EXISTS processing_status_enum CASCADE;
DROP TYPE IF EXISTS content_type_enum CASCADE;

CREATE TYPE user_role_enum AS ENUM ('admin', 'user');
CREATE TYPE product_surface_enum AS ENUM ('creator', 'studio');
CREATE TYPE status_enum AS ENUM ('active', 'inactive', 'pending');
CREATE TYPE processing_status_enum AS ENUM ('pending', 'processing', 'completed', 'failed');
CREATE TYPE content_type_enum AS ENUM ('youtube', 'upload', 'mixed');
CREATE TYPE subscription_status_enum AS ENUM ('none', 'active', 'past_due', 'canceled', 'unpaid', 'incomplete', 'paused');
CREATE TYPE cost_tier_enum AS ENUM ('low', 'medium', 'high');
-- Channel type enum (public channel vs user's own channel)
CREATE TYPE channel_type_enum AS ENUM ('public', 'owned');
-- Video privacy status enum (from YouTube API)
CREATE TYPE privacy_status_enum AS ENUM ('public', 'unlisted', 'private');

-- Create basic tables
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email VARCHAR(255) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    auth0_id VARCHAR(255) NOT NULL UNIQUE,
    last_login TIMESTAMP WITH TIME ZONE,
    role user_role_enum DEFAULT 'user',
    product_surface product_surface_enum NOT NULL DEFAULT 'studio',
    picture VARCHAR(255),
    preferences JSONB DEFAULT '{}',
    is_active BOOLEAN DEFAULT TRUE,
    -- Billing fields
    stripe_customer_id VARCHAR(255),
    stripe_subscription_id VARCHAR(255),
    subscription_plan_id UUID,  -- FK added after subscription_plans table exists
    subscription_status VARCHAR(50) DEFAULT 'none',
    token_balance INTEGER NOT NULL DEFAULT 0 CHECK (token_balance >= 0),
    trial_tokens_remaining INTEGER NOT NULL DEFAULT 10000 CHECK (trial_tokens_remaining >= 0),
    current_period_start TIMESTAMP WITH TIME ZONE,
    current_period_end TIMESTAMP WITH TIME ZONE,
    cancel_at_period_end BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Folders table for organizing both YouTube and uploaded content (also called "Collections" in UI)
-- Note: Must be created before channels table due to foreign key reference
CREATE TABLE IF NOT EXISTS folders (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(255), -- URL-safe version of name for Qdrant collection naming
    parent_id UUID REFERENCES folders(id) ON DELETE CASCADE,
    content_type content_type_enum DEFAULT 'mixed',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    -- Unique constraint: user can't have duplicate slugs
    CONSTRAINT folders_user_slug_unique UNIQUE (user_id, slug)
);

-- Channels table
CREATE TABLE IF NOT EXISTS channels (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    user_id UUID NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    folder_id UUID REFERENCES folders(id) ON DELETE SET NULL, -- Links channel to a collection/folder
    channel_type channel_type_enum NOT NULL DEFAULT 'public', -- 'public' for monitoring, 'owned' for user's own channel
    config JSONB DEFAULT '{}',
    status status_enum DEFAULT 'active',
    kernel_status VARCHAR(20) DEFAULT 'pending' CHECK (kernel_status IN ('pending', 'creating', 'created', 'failed')),
    kernel_error TEXT,
    kernel_created_at TIMESTAMP WITH TIME ZONE,
    kernel_last_updated TIMESTAMP WITH TIME ZONE,
    qdrant_collection_status VARCHAR(20) DEFAULT 'pending' CHECK (qdrant_collection_status IN ('pending', 'creating', 'created', 'failed')),
    qdrant_collection_error TEXT,
    qdrant_collection_created_at TIMESTAMP WITH TIME ZONE,
    qdrant_collection_last_updated TIMESTAMP WITH TIME ZONE,
    retry_count INTEGER DEFAULT 0,
    last_video_refresh TIMESTAMP WITH TIME ZONE,
    is_refreshing BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Widgets table
CREATE TABLE IF NOT EXISTS widgets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    channel_id UUID NOT NULL REFERENCES channels(id) ON UPDATE CASCADE ON DELETE CASCADE,
    config JSONB DEFAULT '{}',
    branding JSONB DEFAULT '{"primaryColor": "#3B82F6", "position": "bottom-right"}',
    show_powered_by BOOLEAN DEFAULT TRUE,
    status status_enum DEFAULT 'active',
    is_demo BOOLEAN NOT NULL DEFAULT false,
    expires_at TIMESTAMPTZ NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

COMMENT ON COLUMN widgets.is_demo IS 'When true, widget bypasses API key requirement; owned by demo system account or ephemeral paste-URL session.';
COMMENT ON COLUMN widgets.expires_at IS 'NULL = permanent. Non-null = ephemeral demo widget TTL; cleanup job deletes rows past this timestamp.';

-- API Keys table for public widget access
CREATE TABLE IF NOT EXISTS api_keys (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON UPDATE CASCADE ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    key_hash VARCHAR(500) NOT NULL,
    key_prefix VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    allowed_domains TEXT[] DEFAULT '{}',
    rate_limit_per_minute INTEGER DEFAULT 100,
    token_limit_daily INTEGER DEFAULT 10000,
    is_active BOOLEAN DEFAULT TRUE,
    last_used_at TIMESTAMP WITH TIME ZONE,
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Usage logs table for tracking API usage
CREATE TABLE IF NOT EXISTS usage_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    api_key_id UUID NOT NULL REFERENCES api_keys(id) ON UPDATE CASCADE ON DELETE CASCADE,
    widget_id UUID NOT NULL REFERENCES widgets(id) ON UPDATE CASCADE ON DELETE CASCADE,
    query_hash VARCHAR(64),
    prompt_tokens INTEGER DEFAULT 0,
    completion_tokens INTEGER DEFAULT 0,
    response_time_ms INTEGER,
    end_user_ip_hash VARCHAR(64),
    origin_domain VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Videos table (enhanced with folder support)
CREATE TABLE IF NOT EXISTS videos (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    youtube_id VARCHAR(255) NOT NULL,
    title VARCHAR(255),
    description TEXT,
    channel_id UUID NOT NULL REFERENCES channels(id) ON UPDATE CASCADE ON DELETE CASCADE,
    thumbnail_url VARCHAR(255),
    duration VARCHAR(50),
    duration_seconds INTEGER,
    view_count INTEGER,
    like_count INTEGER,
    published_at TIMESTAMP WITH TIME ZONE,
    privacy_status privacy_status_enum, -- YouTube privacy status: public, unlisted, private
    selected_for_processing BOOLEAN DEFAULT FALSE,
    processing_progress FLOAT DEFAULT 0,
    processing_error TEXT,
    processing_stage VARCHAR(100),
    processing_last_updated TIMESTAMP WITH TIME ZONE,
    status status_enum DEFAULT 'active',
    processing_status processing_status_enum DEFAULT 'pending',
    folder_id UUID REFERENCES folders(id) ON DELETE SET NULL,
    tags TEXT[],
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Uploads table for file uploads (parallel to videos table)
CREATE TABLE IF NOT EXISTS uploads (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    -- File information
    original_filename VARCHAR(500) NOT NULL,
    file_size BIGINT NOT NULL,
    mime_type VARCHAR(100),
    format VARCHAR(50) NOT NULL,
    duration_seconds INTEGER,
    -- User metadata
    title VARCHAR(500) NOT NULL,
    description TEXT,
    language VARCHAR(10),
    -- Processing (mirrors videos table structure)
    processing_status processing_status_enum DEFAULT 'pending',
    processing_progress FLOAT DEFAULT 0,
    processing_stage VARCHAR(100),
    processing_error TEXT,
    processing_started_at TIMESTAMP WITH TIME ZONE,
    processing_completed_at TIMESTAMP WITH TIME ZONE,
    processing_last_updated TIMESTAMP WITH TIME ZONE,
    -- Storage paths
    file_path VARCHAR(1000), -- GCS path to original file
    audio_path VARCHAR(1000), -- GCS path to extracted/converted audio
    transcript_path VARCHAR(1000), -- GCS path to transcript
    -- Organization
    folder_id UUID REFERENCES folders(id) ON DELETE SET NULL,
    tags TEXT[],
    -- Status and timestamps
    status status_enum DEFAULT 'active',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Video segments table
CREATE TABLE IF NOT EXISTS video_segments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    start_time INTEGER NOT NULL,
    end_time INTEGER NOT NULL,
    transcript TEXT NOT NULL,
    embedding TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Transcripts table (unified for both YouTube and uploads)
CREATE TABLE IF NOT EXISTS transcripts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- Source references (one will be NULL)
    video_id UUID REFERENCES videos(id) ON DELETE CASCADE,
    upload_id UUID REFERENCES uploads(id) ON DELETE CASCADE,
    source_type VARCHAR(50) DEFAULT 'youtube' CHECK (source_type IN ('youtube', 'upload')),
    -- Transcript content
    full_text TEXT NOT NULL,
    segments JSONB, -- Timestamped segments
    -- Processing info
    model_used VARCHAR(100),
    confidence_score FLOAT,
    language_detected VARCHAR(10),
    -- Vector embeddings
    embedding_status VARCHAR(50) DEFAULT 'pending' CHECK (embedding_status IN ('pending', 'processing', 'completed', 'failed')),
    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    -- Ensure only one source is set
    CONSTRAINT check_single_source CHECK (
        (video_id IS NOT NULL AND upload_id IS NULL AND source_type = 'youtube') OR
        (video_id IS NULL AND upload_id IS NOT NULL AND source_type = 'upload')
    )
);

-- Sessions table
CREATE TABLE IF NOT EXISTS sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id VARCHAR(255) NOT NULL,
    refresh_token TEXT NOT NULL,
    last_used TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    requires_reauth BOOLEAN DEFAULT FALSE,
    reauth_reason VARCHAR(255),
    custom_data JSONB,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- User Activity Logs table - tracks user login history and other activities
CREATE TABLE IF NOT EXISTS user_activity_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action VARCHAR(50) NOT NULL,
    timestamp TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ip_address VARCHAR(45), -- Supports IPv6
    user_agent TEXT,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for user_activity_logs
CREATE INDEX IF NOT EXISTS idx_user_activity_logs_user_id ON user_activity_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_user_activity_logs_timestamp ON user_activity_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_user_activity_logs_user_action ON user_activity_logs(user_id, action);

-- Chat sessions table - links users to channels/widgets with persistent chat state
CREATE TABLE IF NOT EXISTS chat_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    channel_id UUID REFERENCES channels(id) ON UPDATE CASCADE ON DELETE CASCADE, -- Now optional (for channel-based chats); 024: sessions go with the channel
    widget_id UUID REFERENCES widgets(id) ON UPDATE CASCADE ON DELETE CASCADE,     -- for widget-centric chats; 024 (R2): sessions go with the widget
    session_origin VARCHAR(20) DEFAULT 'dashboard'                                  -- NEW: dashboard|embed|api|preview
        CHECK (session_origin IN ('dashboard', 'embed', 'api', 'preview')),
    embed_url TEXT,                                                                  -- NEW: tracks embed source URL
    external_session_id VARCHAR(255), -- ID from chat-copilot-webapi
    title VARCHAR(255) NOT NULL,
    system_description TEXT,
    memory_balance DECIMAL(5,2) DEFAULT 0.5,
    enabled_plugins JSONB DEFAULT '["YouTubePlugin"]',
    context_id VARCHAR(255), -- Usually channel_id or widget slug, but kept for flexibility
    is_active BOOLEAN DEFAULT TRUE,
    last_message_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    -- Constraint: either channelId OR widgetId must be set
    CONSTRAINT chat_session_context_check CHECK (channel_id IS NOT NULL OR widget_id IS NOT NULL)
);

-- Chat messages table - stores all chat interactions
CREATE TABLE IF NOT EXISTS chat_messages (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    chat_session_id UUID NOT NULL REFERENCES chat_sessions(id) ON UPDATE CASCADE ON DELETE CASCADE,
    external_message_id VARCHAR(255), -- ID from chat-copilot-webapi
    author_role VARCHAR(50) NOT NULL CHECK (author_role IN ('user', 'assistant', 'system', 'tool', 'function')),
    content TEXT NOT NULL,
    prompt TEXT, -- Original prompt if different from content
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    token_usage JSONB, -- Store token counts
    citations JSONB, -- Store any citations/sources
    metadata JSONB DEFAULT '{}', -- Additional properties
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Subscription plans table
CREATE TABLE IF NOT EXISTS subscription_plans (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    description TEXT,
    price_cents INTEGER NOT NULL,
    tokens_included INTEGER NOT NULL,
    widgets_included INTEGER NOT NULL DEFAULT 3,
    stripe_price_id VARCHAR(255),
    features JSONB DEFAULT '[]',
    is_active BOOLEAN DEFAULT TRUE,
    sort_order INTEGER DEFAULT 0,
    product_surface product_surface_enum,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Model pricing table for dynamic token multipliers
CREATE TABLE IF NOT EXISTS model_pricing (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    model_id VARCHAR(100) NOT NULL UNIQUE,
    display_name VARCHAR(200),
    cost_tier cost_tier_enum NOT NULL DEFAULT 'medium',
    token_multiplier INTEGER NOT NULL DEFAULT 1 CHECK (token_multiplier >= 1),
    effective_date TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Token transactions table
CREATE TABLE IF NOT EXISTS token_transactions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_type VARCHAR(50) NOT NULL CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment', 'adjustment_shortfall', 'subscription_grant', 'subscription_renewal', 'ingest', 'x402_credit')),  -- 'ingest': migration 016; 'x402_credit': 018
    tokens INTEGER NOT NULL,
    description TEXT,
    chat_session_id UUID REFERENCES chat_sessions(id) ON DELETE SET NULL,
    stripe_charge_id VARCHAR(255) UNIQUE,
    model_id VARCHAR(100),  -- For consumption tracking with multipliers
    actual_tokens_used INTEGER,  -- Original token count before multiplier
    multiplier_applied INTEGER,  -- The multiplier that was applied
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Payment intents tracking table
CREATE TABLE IF NOT EXISTS payment_intents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stripe_payment_intent_id VARCHAR(255) NOT NULL UNIQUE,
    amount_cents INTEGER NOT NULL,
    tokens_to_credit INTEGER NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'created',
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE
);

-- Create unified content library view
CREATE OR REPLACE VIEW content_library AS
SELECT 
    id,
    channel_id as parent_id,
    title,
    description,
    'youtube' as source_type,
    created_at,
    updated_at,
    processing_status,
    duration_seconds,
    folder_id,
    tags,
    NULL as user_id
FROM videos
UNION ALL
SELECT 
    id,
    NULL as parent_id,
    title,
    description,
    'upload' as source_type,
    created_at,
    updated_at,
    processing_status,
    duration_seconds,
    folder_id,
    tags,
    user_id
FROM uploads;

-- Create indexes for efficient searches
CREATE INDEX IF NOT EXISTS idx_video_segments_video_id ON video_segments(video_id);
CREATE INDEX IF NOT EXISTS idx_videos_youtube_id ON videos(youtube_id);
CREATE INDEX IF NOT EXISTS idx_videos_channel_id ON videos(channel_id);
-- Per-channel video uniqueness: same youtube_id may appear under different channel_id values (MULTI-02)
-- DO $$ guard because ADD CONSTRAINT has no IF NOT EXISTS form (mirrors migration 011)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'videos_channel_youtube_unique'
  ) THEN
    ALTER TABLE videos ADD CONSTRAINT videos_channel_youtube_unique
      UNIQUE (channel_id, youtube_id);
  END IF;
END$$;
CREATE INDEX IF NOT EXISTS idx_videos_folder_id ON videos(folder_id);
CREATE INDEX IF NOT EXISTS idx_videos_tags ON videos USING GIN(tags);
CREATE INDEX IF NOT EXISTS idx_widgets_channel_id ON widgets(channel_id);

-- Indexes for api_keys table
CREATE INDEX IF NOT EXISTS idx_api_keys_widget_id ON api_keys(widget_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_is_active ON api_keys(is_active);
CREATE INDEX IF NOT EXISTS idx_api_keys_key_prefix ON api_keys(key_prefix);

-- Indexes for usage_logs table
CREATE INDEX IF NOT EXISTS idx_usage_logs_api_key_id ON usage_logs(api_key_id);
CREATE INDEX IF NOT EXISTS idx_usage_logs_widget_id ON usage_logs(widget_id);
CREATE INDEX IF NOT EXISTS idx_usage_logs_created_at ON usage_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_logs_origin_domain ON usage_logs(origin_domain);

CREATE INDEX IF NOT EXISTS idx_channels_user_id ON channels(user_id);
CREATE INDEX IF NOT EXISTS idx_channels_folder_id ON channels(folder_id);
CREATE INDEX IF NOT EXISTS idx_channels_channel_type ON channels(channel_type);

-- Index for video privacy status
CREATE INDEX IF NOT EXISTS idx_videos_privacy_status ON videos(privacy_status);

-- Indexes for folders table (slug for Qdrant collection lookups)
CREATE INDEX IF NOT EXISTS idx_folders_slug ON folders(slug);

-- Indexes for uploads table
CREATE INDEX IF NOT EXISTS idx_uploads_user_id ON uploads(user_id);
CREATE INDEX IF NOT EXISTS idx_uploads_processing_status ON uploads(processing_status);
CREATE INDEX IF NOT EXISTS idx_uploads_folder_id ON uploads(folder_id);
CREATE INDEX IF NOT EXISTS idx_uploads_created_at ON uploads(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_uploads_tags ON uploads USING GIN(tags);

-- Indexes for folders table
CREATE INDEX IF NOT EXISTS idx_folders_user_id ON folders(user_id);
CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);

-- Indexes for transcripts table
CREATE INDEX IF NOT EXISTS idx_transcripts_video_id ON transcripts(video_id);
CREATE INDEX IF NOT EXISTS idx_transcripts_upload_id ON transcripts(upload_id);
CREATE INDEX IF NOT EXISTS idx_transcripts_source_type ON transcripts(source_type);
CREATE INDEX IF NOT EXISTS idx_transcripts_embedding_status ON transcripts(embedding_status);

-- Add a GIN index for text search on transcripts
CREATE INDEX IF NOT EXISTS idx_video_segments_transcript_trgm ON video_segments USING GIN (transcript gin_trgm_ops);

-- Indexes for sessions table
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id_expires_at ON sessions(user_id, expires_at);

-- Indexes for kernel-related fields
CREATE INDEX IF NOT EXISTS idx_channels_kernel_status ON channels(kernel_status);
CREATE INDEX IF NOT EXISTS idx_channels_qdrant_collection_status ON channels(qdrant_collection_status);

-- Indexes for chat-related tables
CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_channel ON chat_sessions(user_id, channel_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_external_id ON chat_sessions(external_session_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_channel_id ON chat_sessions(channel_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_widget_id ON chat_sessions(widget_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_widget_origin ON chat_sessions(widget_id, session_origin);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_widget ON chat_sessions(user_id, widget_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON chat_messages(chat_session_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_timestamp ON chat_messages(chat_session_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_chat_messages_external_id ON chat_messages(external_message_id);

-- Chat telemetry table - stores timing metrics for chat interactions
CREATE TABLE IF NOT EXISTS chat_telemetry (
    id SERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    channel_id UUID REFERENCES channels(id) ON DELETE CASCADE,  -- Optional for widget-centric telemetry
    widget_id UUID REFERENCES widgets(id) ON DELETE CASCADE,    -- Optional for channel-based telemetry
    message_id UUID NOT NULL,
    rtt_ms INTEGER NOT NULL,
    ttft_ms INTEGER,
    model_name VARCHAR(100) NOT NULL,
    region VARCHAR(50),
    is_error BOOLEAN DEFAULT FALSE,
    is_partial BOOLEAN DEFAULT FALSE,
    error_message TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for chat_telemetry table
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_channel_created ON chat_telemetry(channel_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_widget_created ON chat_telemetry(widget_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_model_created ON chat_telemetry(model_name, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_region_created ON chat_telemetry(region, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_created ON chat_telemetry(created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_user_created ON chat_telemetry(user_id, created_at);

-- Indexes for billing-related tables
CREATE INDEX IF NOT EXISTS idx_users_stripe_customer_id ON users(stripe_customer_id);
CREATE INDEX IF NOT EXISTS idx_users_subscription_status ON users(subscription_status);
CREATE INDEX IF NOT EXISTS idx_token_transactions_user_id ON token_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_token_transactions_type ON token_transactions(transaction_type);
CREATE INDEX IF NOT EXISTS idx_token_transactions_created_at ON token_transactions(created_at);
-- Compound index for token reconciliation queries (user_id, chat_session_id, transaction_type, created_at)
-- Optimizes the common pattern: find most recent consumption transaction for a user/session
CREATE INDEX IF NOT EXISTS idx_token_transactions_reconciliation
  ON token_transactions(user_id, chat_session_id, transaction_type, created_at DESC);
-- Secondary compound index for session-based lookups
CREATE INDEX IF NOT EXISTS idx_token_transactions_session_lookup
  ON token_transactions(chat_session_id, transaction_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_intents_user_id ON payment_intents(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_intents_stripe_id ON payment_intents(stripe_payment_intent_id);
CREATE INDEX IF NOT EXISTS idx_payment_intents_status ON payment_intents(status);

-- Indexes for model pricing table
CREATE INDEX IF NOT EXISTS idx_model_pricing_model_id ON model_pricing(model_id);
CREATE INDEX IF NOT EXISTS idx_model_pricing_active ON model_pricing(is_active);
CREATE INDEX IF NOT EXISTS idx_model_pricing_cost_tier ON model_pricing(cost_tier);

-- Indexes for subscription-related fields on users
CREATE INDEX IF NOT EXISTS idx_users_stripe_subscription_id ON users(stripe_subscription_id);
CREATE INDEX IF NOT EXISTS idx_users_subscription_plan_id ON users(subscription_plan_id);

-- Add foreign key from users to subscription_plans (after both tables exist)
ALTER TABLE users
    ADD CONSTRAINT fk_users_subscription_plan
    FOREIGN KEY (subscription_plan_id)
    REFERENCES subscription_plans(id)
    ON DELETE SET NULL;

-- Add sample data for testing (optional, can be removed for production)
INSERT INTO users (auth0_id, email, name, role)
VALUES ('auth0|123456789', 'admin@example.com', 'Admin User', 'admin')
ON CONFLICT (auth0_id) DO NOTHING;

-- Seed demo system account (migration 010)
-- DEMO_ACCOUNT_ID env var = '00000000-0000-0000-0000-000000000001'
-- Security: synthetic auth0_id 'system|demo-account' can never authenticate via Auth0 (T-17-01)
INSERT INTO users (id, auth0_id, email, name, role, created_at, updated_at)
SELECT
  '00000000-0000-0000-0000-000000000001',
  'system|demo-account',
  'demo@system.internal',
  'Demo System Account',
  'admin',
  NOW(),
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM users WHERE auth0_id = 'system|demo-account'
);

-- Insert default subscription plans (updated pricing per plan)
-- Creator/Studio rows: stripe_price_id must be UPDATED post-init via env (STRIPE_CREATOR_PRICE_ID/STRIPE_STUDIO_PRICE_ID).
-- Legacy Starter/Pro/Business rows keep product_surface NULL so the Stripe webhook does NOT flip subscribers' user.product_surface (phase-16 D-L1).
INSERT INTO subscription_plans (name, description, price_cents, tokens_included, widgets_included, stripe_price_id, features, is_active, sort_order, product_surface)
VALUES
    ('Starter', '50,000 tokens/month, 3 widgets, custom branding', 2900, 50000, 3, NULL, '["All AI models", "Custom branding", "Email support"]', TRUE, 1, NULL),
    ('Pro', '250,000 tokens/month, 10 widgets, custom domain, API access', 7900, 250000, 10, NULL, '["All AI models", "Custom branding", "Custom domain", "API access", "Analytics dashboard", "Priority email support"]', TRUE, 2, NULL),
    ('Business', '1,000,000 tokens/month, 50 widgets, priority support', 19900, 1000000, 50, NULL, '["All AI models", "Custom branding", "Custom domain", "API access", "Advanced analytics", "Priority support", "Team management"]', TRUE, 3, NULL),
    ('Creator', 'Turn your YouTube channel into an AI knowledge base', 4900, 250000, 1, NULL, '["1 YouTube channel", "Transcript-based knowledge base", "Embeddable chat widget for your site", "Included tokens for conversations"]', TRUE, 10, 'creator'),
    ('Studio', 'For educators who need full content flexibility', 14900, 500000, 999, NULL, '["Unlimited channels", "Transcript-based knowledge base", "Embeddable chat widget for your site", "Document upload", "URL crawl", "Multi-model selector", "Included tokens for conversations"]', TRUE, 11, 'studio')
ON CONFLICT DO NOTHING;

-- Insert model pricing multipliers
INSERT INTO model_pricing (model_id, display_name, cost_tier, token_multiplier, is_active)
VALUES
    -- OpenAI Platform-Provided Models
    ('openai-gpt35-turbo', 'GPT-3.5 Turbo', 'low', 1, TRUE),
    ('openai-gpt4o-mini', 'GPT-4o Mini', 'medium', 2, TRUE),
    ('openai-gpt4o', 'GPT-4o', 'high', 5, TRUE),
    -- Google BYOK Models
    ('google-gemini-15-flash', 'Gemini 1.5 Flash', 'medium', 2, TRUE),
    ('google-gemini-15-pro', 'Gemini 1.5 Pro', 'high', 5, TRUE),
    -- Anthropic BYOK Models
    ('anthropic-claude-35-haiku', 'Claude 3.5 Haiku', 'low', 1, TRUE),
    ('anthropic-claude-35-sonnet', 'Claude 3.5 Sonnet', 'high', 5, TRUE),
    ('anthropic-claude-35-opus', 'Claude 3.5 Opus', 'high', 5, TRUE),
    -- xAI BYOK Models
    ('xai-grok-beta', 'Grok Beta', 'high', 5, TRUE),
    ('xai-grok-2', 'Grok 2', 'high', 5, TRUE)
ON CONFLICT (model_id) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    cost_tier = EXCLUDED.cost_tier,
    token_multiplier = EXCLUDED.token_multiplier,
    is_active = EXCLUDED.is_active,
    updated_at = CURRENT_TIMESTAMP;

-- ENUM types for user API keys (BYOK - Bring Your Own Key)
DROP TYPE IF EXISTS ai_provider_enum CASCADE;
DROP TYPE IF EXISTS key_validation_status_enum CASCADE;

CREATE TYPE ai_provider_enum AS ENUM ('openai', 'google', 'anthropic', 'xai');
CREATE TYPE key_validation_status_enum AS ENUM ('valid', 'invalid', 'pending', 'expired');

-- User API Keys table for BYOK (Bring Your Own Key) feature
-- Allows users to store their own AI provider API keys securely
CREATE TABLE IF NOT EXISTS user_api_keys (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider ai_provider_enum NOT NULL,
    encrypted_key TEXT NOT NULL,
    key_name VARCHAR(100) DEFAULT 'default',
    is_active BOOLEAN DEFAULT TRUE,
    last_validated_at TIMESTAMP WITH TIME ZONE,
    validation_status key_validation_status_enum DEFAULT 'pending',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for user_api_keys table
CREATE INDEX IF NOT EXISTS idx_user_api_keys_user_provider ON user_api_keys(user_id, provider, is_active);
CREATE INDEX IF NOT EXISTS idx_user_api_keys_validation ON user_api_keys(validation_status, last_validated_at);
-- Partial unique index: only active keys must be unique per user/provider/name
-- This allows soft-deleted keys to not block new key creation
CREATE UNIQUE INDEX IF NOT EXISTS unique_user_provider_name_active ON user_api_keys(user_id, provider, key_name) WHERE is_active = true;

-- Audit log for API key access (security compliance)
CREATE TABLE IF NOT EXISTS api_key_audit_log (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action VARCHAR(50) NOT NULL,  -- 'create', 'update', 'delete', 'validate', 'use'
    provider ai_provider_enum,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for api_key_audit_log table
CREATE INDEX IF NOT EXISTS idx_api_key_audit_user ON api_key_audit_log(user_id, created_at);

-- URL Sources table for web content crawling
-- Allows users to add URLs to widgets for content extraction and RAG
CREATE TABLE IF NOT EXISTS url_sources (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url VARCHAR(2048) NOT NULL,
    normalized_url VARCHAR(2048) NOT NULL,
    title VARCHAR(500),
    description TEXT,
    -- Processing status (matches existing pattern)
    processing_status processing_status_enum DEFAULT 'pending',
    processing_progress FLOAT DEFAULT 0,
    processing_stage VARCHAR(100),
    processing_error TEXT,
    processing_started_at TIMESTAMP WITH TIME ZONE,
    processing_completed_at TIMESTAMP WITH TIME ZONE,
    processing_last_updated TIMESTAMP WITH TIME ZONE,
    -- Crawl metadata
    content_hash VARCHAR(64),          -- SHA-256 for change detection
    page_count INTEGER DEFAULT 0,
    chunk_count INTEGER DEFAULT 0,
    character_count INTEGER DEFAULT 0,
    last_crawled_at TIMESTAMP WITH TIME ZONE,
    crawl_depth INTEGER DEFAULT 1,     -- 1 = single page
    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    -- Unique constraint: widget can't have duplicate normalized URLs
    CONSTRAINT url_sources_widget_url_unique UNIQUE (widget_id, normalized_url)
);

-- Indexes for url_sources table
CREATE INDEX IF NOT EXISTS idx_url_sources_widget_id ON url_sources(widget_id);
CREATE INDEX IF NOT EXISTS idx_url_sources_user_id ON url_sources(user_id);
CREATE INDEX IF NOT EXISTS idx_url_sources_status ON url_sources(processing_status);
CREATE INDEX IF NOT EXISTS idx_url_sources_created_at ON url_sources(created_at DESC);

-- ============================================================================
-- WIDGET-CENTRIC CONTENT CONSOLIDATION
-- Added as part of widget-centric refactor to make Widget the primary entity
-- that owns kernels and Qdrant collections
-- ============================================================================

-- ENUM type for content source types
CREATE TYPE content_source_type_enum AS ENUM ('youtube', 'upload', 'url');

-- Add new columns to widgets table for kernel/collection management
-- These columns allow widgets to own their own kernels independently of channels
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS slug VARCHAR(100);
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS kernel_status VARCHAR(20) DEFAULT 'pending' CHECK (kernel_status IN ('pending', 'creating', 'created', 'failed'));
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS kernel_error TEXT;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS kernel_created_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS kernel_last_updated TIMESTAMP WITH TIME ZONE;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS qdrant_collection_status VARCHAR(20) DEFAULT 'pending' CHECK (qdrant_collection_status IN ('pending', 'creating', 'created', 'failed'));
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS qdrant_collection_error TEXT;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS qdrant_collection_name VARCHAR(255);
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS qdrant_collection_created_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS qdrant_collection_last_updated TIMESTAMP WITH TIME ZONE;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS retry_count INTEGER DEFAULT 0;

-- Make channel_id nullable (widgets can now exist independently)
ALTER TABLE widgets ALTER COLUMN channel_id DROP NOT NULL;

-- Add unique constraint for user_id + slug combination
-- Use DO block since ALTER TABLE ADD CONSTRAINT doesn't support IF NOT EXISTS
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'widgets_user_slug_unique') THEN
        ALTER TABLE widgets ADD CONSTRAINT widgets_user_slug_unique UNIQUE (user_id, slug);
    END IF;
END $$;

-- Unified content sources table
-- This table consolidates videos, uploads, and url_sources into a single polymorphic model
CREATE TABLE IF NOT EXISTS content_sources (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_type content_source_type_enum NOT NULL,

    -- Common fields across all content types
    title VARCHAR(500) NOT NULL,
    description TEXT,

    -- Processing status (matches existing pattern)
    processing_status processing_status_enum DEFAULT 'pending',
    processing_progress FLOAT DEFAULT 0 CHECK (processing_progress >= 0 AND processing_progress <= 100),
    processing_stage VARCHAR(100),
    processing_error TEXT,
    processing_started_at TIMESTAMP WITH TIME ZONE,
    processing_completed_at TIMESTAMP WITH TIME ZONE,
    processing_last_updated TIMESTAMP WITH TIME ZONE,

    -- Vector tracking
    vector_count INTEGER DEFAULT 0,
    last_processed_at TIMESTAMP WITH TIME ZONE,

    -- Type-specific metadata stored as JSONB for flexibility
    -- YouTube: { youtubeVideoId, youtubeChannelId, thumbnailUrl, duration, durationSeconds, viewCount, publishedAt, channelId }
    -- Upload: { originalFilename, fileSize, mimeType, format, gcsPath, transcriptPath, pageCount, language }
    -- URL: { url, normalizedUrl, crawlDepth, maxPages, pagesProcessed, contentHash, characterCount, chunkCount, lastCrawledAt }
    metadata JSONB NOT NULL DEFAULT '{}',

    -- Status and timestamps
    status status_enum DEFAULT 'active',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for content_sources table
CREATE INDEX IF NOT EXISTS idx_content_sources_widget_id ON content_sources(widget_id);
CREATE INDEX IF NOT EXISTS idx_content_sources_user_id ON content_sources(user_id);
CREATE INDEX IF NOT EXISTS idx_content_sources_type ON content_sources(source_type);
CREATE INDEX IF NOT EXISTS idx_content_sources_status ON content_sources(processing_status);
CREATE INDEX IF NOT EXISTS idx_content_sources_widget_type ON content_sources(widget_id, source_type);
CREATE INDEX IF NOT EXISTS idx_content_sources_metadata ON content_sources USING GIN(metadata);
CREATE INDEX IF NOT EXISTS idx_content_sources_created_at ON content_sources(created_at DESC);

-- Indexes for new widget columns
CREATE INDEX IF NOT EXISTS idx_widgets_user_id ON widgets(user_id);
CREATE INDEX IF NOT EXISTS idx_widgets_slug ON widgets(slug);
CREATE INDEX IF NOT EXISTS idx_widgets_kernel_status ON widgets(kernel_status);
CREATE INDEX IF NOT EXISTS idx_widgets_qdrant_status ON widgets(qdrant_collection_status);

-- Backfill user_id from channel for existing widgets
UPDATE widgets w
SET user_id = c.user_id
FROM channels c
WHERE w.channel_id = c.id
AND w.user_id IS NULL;

-- ============================================================================
-- AI-POWERED USP (UNIQUE SELLING POINT) GENERATION
-- Feature: Automatically generate compelling USPs from widget content
-- ============================================================================

-- Add USP-related columns to widgets table
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS usp_enabled BOOLEAN DEFAULT FALSE;
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS business_sector VARCHAR(100);

-- Widget USPs table for storing generated unique selling points
CREATE TABLE IF NOT EXISTS widget_usps (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    usp_text TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'active' CHECK (status IN ('active', 'generating', 'failed', 'archived')),
    display_count INTEGER DEFAULT 0,
    version INTEGER DEFAULT 1,
    generated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE,
    generation_metadata JSONB DEFAULT '{}',
    -- Metadata: { sourceDocCount, marketDataSource, llmModel, generationDurationMs, promptVersion, error }
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for widget_usps table
CREATE INDEX IF NOT EXISTS idx_widget_usps_widget_id ON widget_usps(widget_id);
CREATE INDEX IF NOT EXISTS idx_widget_usps_status ON widget_usps(status);
CREATE INDEX IF NOT EXISTS idx_widget_usps_widget_status ON widget_usps(widget_id, status);
CREATE INDEX IF NOT EXISTS idx_widget_usps_expires_at ON widget_usps(expires_at) WHERE expires_at IS NOT NULL;

-- Index on widgets for USP-enabled filtering
CREATE INDEX IF NOT EXISTS idx_widgets_usp_enabled ON widgets(usp_enabled) WHERE usp_enabled = TRUE;

-- ============================================================================
-- GUARDRAILS: TOKEN EFFICIENCY AND OFF-TOPIC FILTERING
-- Feature: Pre-classify queries to prevent off-topic requests from consuming LLM tokens
-- ============================================================================

-- Add guardrail configuration columns to widgets table
ALTER TABLE widgets
ADD COLUMN IF NOT EXISTS guardrail_mode VARCHAR(20) DEFAULT 'balanced'
    CHECK (guardrail_mode IN ('strict', 'balanced', 'permissive', 'disabled'));

ALTER TABLE widgets
ADD COLUMN IF NOT EXISTS guardrail_config JSONB DEFAULT '{
    "relevanceThreshold": 0.70,
    "customRejectionMessage": null,
    "blockedPatterns": [],
    "allowedTopics": [],
    "enablePostLLMValidation": false
}'::jsonb;

-- Create guardrail_events table for telemetry
-- Tracks all guardrail classification decisions for analytics and debugging
CREATE TABLE IF NOT EXISTS guardrail_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    session_id VARCHAR(255),
    query_text TEXT NOT NULL,
    classification_result JSONB NOT NULL,
    rejection_reason VARCHAR(50),
    relevance_scores JSONB,
    tokens_saved INTEGER DEFAULT 0,
    processing_time_ms INTEGER,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for guardrail_events table
CREATE INDEX IF NOT EXISTS idx_guardrail_events_widget_id ON guardrail_events(widget_id);
CREATE INDEX IF NOT EXISTS idx_guardrail_events_created_at ON guardrail_events(created_at);
CREATE INDEX IF NOT EXISTS idx_guardrail_events_rejection_reason ON guardrail_events(rejection_reason);
CREATE INDEX IF NOT EXISTS idx_guardrail_events_widget_created ON guardrail_events(widget_id, created_at);

-- Index on widgets for guardrail mode filtering
CREATE INDEX IF NOT EXISTS idx_widgets_guardrail_mode ON widgets(guardrail_mode);

-- Create a view for guardrail analytics aggregation
CREATE OR REPLACE VIEW guardrail_analytics AS
SELECT
    widget_id,
    DATE_TRUNC('day', created_at) as date,
    COUNT(*) as total_queries,
    COUNT(*) FILTER (WHERE rejection_reason IS NOT NULL) as rejected_queries,
    COUNT(*) FILTER (WHERE rejection_reason = 'off_topic') as off_topic_rejections,
    COUNT(*) FILTER (WHERE rejection_reason = 'injection') as injection_attempts,
    COUNT(*) FILTER (WHERE rejection_reason = 'low_relevance') as low_relevance_rejections,
    COUNT(*) FILTER (WHERE rejection_reason = 'no_documents') as no_document_rejections,
    COALESCE(SUM(tokens_saved), 0) as total_tokens_saved,
    ROUND(AVG(processing_time_ms)::numeric, 2) as avg_processing_time_ms
FROM guardrail_events
GROUP BY widget_id, DATE_TRUNC('day', created_at);

-- Documentation comments
COMMENT ON TABLE guardrail_events IS 'Telemetry table for tracking guardrail decisions and token savings';
COMMENT ON COLUMN widgets.guardrail_mode IS 'Guardrail strictness: strict, balanced, permissive, or disabled';
COMMENT ON COLUMN widgets.guardrail_config IS 'JSON configuration for guardrail behavior including thresholds and patterns';

-- ==========================================
-- Home View Configuration for Widgets
-- Migration: 003_add_home_view_config.sql
-- ==========================================

-- Add home_view_config column to widgets table
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS home_view_config JSONB DEFAULT NULL;

-- Add comment for documentation
COMMENT ON COLUMN widgets.home_view_config IS 'Home view configuration for help center landing page. Schema: {enabled: boolean, greeting: string, logoUrl?: string, showStartChat: boolean, ticketCategories: Array<{id, label, icon, enabled}>, bookmarks: Array<{id, label, icon, url}>}';

-- Create an index for querying widgets with home view enabled
CREATE INDEX IF NOT EXISTS idx_widgets_home_view_enabled
  ON widgets ((home_view_config->>'enabled'))
  WHERE home_view_config IS NOT NULL;

-- ============================================================================
-- EVAL SCENARIO TABLES
-- Feature: RAG evaluation system for testing response quality
-- Migration: 004_create_eval_tables.sql
-- ============================================================================

-- Eval suites table: groups evaluation scenarios per widget
CREATE TABLE IF NOT EXISTS eval_suites (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    judge_prompt TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Prevent duplicate suite names per widget
    CONSTRAINT eval_suites_widget_name_unique UNIQUE (widget_id, name)
);

-- Indexes for eval_suites
CREATE INDEX IF NOT EXISTS idx_eval_suites_widget_id ON eval_suites(widget_id);

-- Eval scenarios table: individual question/expected-answer pairs with scoring config
CREATE TABLE IF NOT EXISTS eval_scenarios (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    suite_id UUID NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    expected_answers JSONB NOT NULL DEFAULT '[]',
    scoring_strategy JSONB NOT NULL DEFAULT '["keyword"]',
    pass_threshold NUMERIC(3,2) DEFAULT 0.70 CHECK (pass_threshold >= 0 AND pass_threshold <= 1),
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for eval_scenarios
CREATE INDEX IF NOT EXISTS idx_eval_scenarios_suite_id ON eval_scenarios(suite_id);

-- Documentation comments
COMMENT ON TABLE eval_suites IS 'Groups evaluation scenarios per widget for RAG quality testing';
COMMENT ON TABLE eval_scenarios IS 'Individual question/expected-answer pairs with scoring configuration for RAG evaluation';
COMMENT ON COLUMN eval_scenarios.expected_answers IS 'JSON array of acceptable answer strings';
COMMENT ON COLUMN eval_scenarios.scoring_strategy IS 'JSON array of scoring strategies to apply: keyword, semantic, llm-judge. Example: ["keyword", "llm-judge"]';
COMMENT ON COLUMN eval_scenarios.pass_threshold IS 'Minimum score (0.00-1.00) for a scenario to pass; defaults to 0.70';
COMMENT ON COLUMN eval_scenarios.metadata IS 'Extensible JSON field for tags, forkedFrom, source tracking, etc.';

-- ============================================================================
-- EVAL RUN TABLES
-- Feature: Track evaluation run execution and per-scenario results
-- Migration: 006_create_eval_run_tables.sql
-- ============================================================================

-- Eval runs table: tracks evaluation run lifecycle and aggregate results
CREATE TABLE IF NOT EXISTS eval_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
    suite_ids JSONB NOT NULL DEFAULT '[]',
    total_scenarios INTEGER DEFAULT 0,
    passed_count INTEGER DEFAULT 0,
    failed_count INTEGER DEFAULT 0,
    error_count INTEGER DEFAULT 0,
    average_score NUMERIC(5,4),
    started_at TIMESTAMP WITH TIME ZONE,
    completed_at TIMESTAMP WITH TIME ZONE,
    duration_ms INTEGER,
    error_message TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for eval_runs
CREATE INDEX IF NOT EXISTS idx_eval_runs_widget_id ON eval_runs(widget_id);
CREATE INDEX IF NOT EXISTS idx_eval_runs_user_id ON eval_runs(user_id);
CREATE INDEX IF NOT EXISTS idx_eval_runs_status ON eval_runs(status);
CREATE INDEX IF NOT EXISTS idx_eval_runs_created_at ON eval_runs(created_at DESC);

-- Eval run results table: per-scenario outcome with scoring details
CREATE TABLE IF NOT EXISTS eval_run_results (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    run_id UUID NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
    scenario_id VARCHAR(255) NOT NULL,
    suite_id VARCHAR(255),
    question TEXT NOT NULL,
    expected_answers JSONB NOT NULL DEFAULT '[]',
    actual_response TEXT,
    score NUMERIC(5,4),
    passed BOOLEAN,
    scoring_strategy JSONB NOT NULL DEFAULT '[]',
    strategy_results JSONB DEFAULT '[]',
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'completed', 'error', 'skipped')),
    error_message TEXT,
    duration_ms INTEGER,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for eval_run_results
CREATE INDEX IF NOT EXISTS idx_eval_run_results_run_id ON eval_run_results(run_id);
CREATE INDEX IF NOT EXISTS idx_eval_run_results_status ON eval_run_results(status);

-- Documentation comments
COMMENT ON TABLE eval_runs IS 'Tracks evaluation run lifecycle and aggregate results per widget';
COMMENT ON TABLE eval_run_results IS 'Per-scenario evaluation results with scoring details and response snapshots';
COMMENT ON COLUMN eval_runs.suite_ids IS 'JSON array of suite UUIDs included in this run';
COMMENT ON COLUMN eval_runs.average_score IS 'Average composite score across all completed scenarios; NULL until run completes';
COMMENT ON COLUMN eval_run_results.scenario_id IS 'UUID for DB scenarios, composite string for file-based scenarios';
COMMENT ON COLUMN eval_run_results.expected_answers IS 'Snapshot of expected answers at execution time';
COMMENT ON COLUMN eval_run_results.scoring_strategy IS 'JSON array of scoring strategies used for this scenario';
COMMENT ON COLUMN eval_run_results.strategy_results IS 'Array of StrategyResult objects from the scoring pipeline';

-- ============================================================================
-- Programmatic API keys for the /v1 programmatic access layer (migration 012)
-- ============================================================================

-- Programmatic API keys: owned by a user (the tenant), scoped to channels + actions.
-- Full key format: llm_live_<key_id>_<secret>. Only the secret's SHA-256 hash is
-- stored; key_id is public and indexed for deterministic O(1) lookup.
CREATE TABLE IF NOT EXISTS programmatic_api_keys (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL DEFAULT 'default',
    key_id VARCHAR(32) NOT NULL UNIQUE,
    secret_hash VARCHAR(64) NOT NULL,
    key_prefix VARCHAR(64) NOT NULL,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['query', 'read'],
    all_channels BOOLEAN NOT NULL DEFAULT FALSE,
    token_budget_period INTEGER CHECK (token_budget_period IS NULL OR token_budget_period > 0),
    rate_limit_per_minute INTEGER NOT NULL DEFAULT 60 CHECK (rate_limit_per_minute > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at TIMESTAMP WITH TIME ZONE,
    last_used_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_programmatic_api_keys_user_id ON programmatic_api_keys(user_id);

-- Channel allowlist join table (least-privilege; all_channels=TRUE opts into all owner channels)
CREATE TABLE IF NOT EXISTS api_key_channels (
    api_key_id UUID NOT NULL REFERENCES programmatic_api_keys(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (api_key_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_api_key_channels_channel_id ON api_key_channels(channel_id);

-- Key lifecycle + usage audit trail (G6)
CREATE TABLE IF NOT EXISTS programmatic_api_key_audit (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    api_key_id UUID NOT NULL REFERENCES programmatic_api_keys(id) ON DELETE CASCADE,
    action VARCHAR(20) NOT NULL CHECK (action IN ('issue', 'rotate', 'revoke', 'use')),
    ip INET,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_programmatic_api_key_audit_key
    ON programmatic_api_key_audit(api_key_id, created_at DESC);

-- Per-key cost attribution on the token engine (B5).
-- Added via ALTER because token_transactions is created earlier in this file.
ALTER TABLE token_transactions
    ADD COLUMN IF NOT EXISTS api_key_id UUID REFERENCES programmatic_api_keys(id) ON DELETE SET NULL;

-- Partial index: period-budget checks aggregate consumption per key by time window
CREATE INDEX IF NOT EXISTS idx_token_transactions_api_key
    ON token_transactions(api_key_id, created_at DESC)
    WHERE api_key_id IS NOT NULL;

COMMENT ON TABLE programmatic_api_keys IS
    'Channel-scoped programmatic API keys for /v1 (B4). Separate concept from the widget-locked api_keys table.';
COMMENT ON COLUMN programmatic_api_keys.key_id IS
    'Public key identifier embedded in llm_live_<key_id>_<secret>; indexed for deterministic lookup (no O(n) hash scan).';
COMMENT ON COLUMN programmatic_api_keys.secret_hash IS
    'SHA-256 hex digest of the secret half of the key. The plaintext secret is shown once at issuance and never stored.';
COMMENT ON COLUMN programmatic_api_keys.token_budget_period IS
    'Per-key spend cap for the current billing period, in native platform tokens (B5). NULL = no per-key cap (wallet still applies).';
COMMENT ON COLUMN token_transactions.api_key_id IS
    'Programmatic key that incurred this transaction, for per-key metering (B5). NULL for non-programmatic consumption.';

-- ============================================================================
-- Materialized channel knowledge-context identity (migration 013, KC-2)
-- ============================================================================
--
-- Added via ALTER because `channels` is created earlier in this file. These are the
-- SAME idempotent statements as section (1) of
-- database/migrations/013_channel_context_identity.sql — keep the two in sync.
--
-- The migration's BACKFILL UPDATEs are DELIBERATELY NOT COPIED HERE, and that is not
-- an omission to "fix": a fresh database has no channel/widget/chat_session rows to
-- backfill or repair. New rows get their identity populated at insert time by the
-- write paths (the resolver, Plan 02).

ALTER TABLE channels ADD COLUMN IF NOT EXISTS context_id VARCHAR(255);
ALTER TABLE channels ADD COLUMN IF NOT EXISTS qdrant_collection_name VARCHAR(255);

COMMENT ON COLUMN channels.context_id IS
    'Materialized knowledge-context identity (D-05). Stores the RAW folder slug (or the raw channel id for a folderless channel) — NOT a normalized value, because the cross-service wire contract carries the raw contextId and chat-copilot normalizes it itself. Authoritative once written: the resolver reads it before recomputing.';
COMMENT ON COLUMN channels.qdrant_collection_name IS
    'Materialized Qdrant collection name for this channel: cc-{normalized user_id}-{normalized context_id}-default. Derived from the STORED context_id (stored-wins, D-05) so it always names the collection for the identity the row actually holds.';

-- ============================================================================
-- knowledge_contexts — the (user_id, context_id) pair as an entity (migration 014, KC-3)
-- ============================================================================
--
-- One row per knowledge namespace = one Qdrant collection = one chat-copilot persona key.
-- Decision record: docs/adr/ADR-0001-knowledge-context-entity.md (D-06).
--
-- These are the SAME idempotent statements as section (1) of
-- database/migrations/014_knowledge_contexts.sql — keep the two in sync.
--
-- The migration's BACKFILL (its section (2)) is DELIBERATELY NOT COPIED HERE, and that
-- is not an omission to "fix": a fresh database has no channel or widget rows to backfill.
-- New rows get their context row created-or-attached at insert time, inside the same
-- transaction as the entity insert (the resolver's creation paths, Plan 02).
--
-- The FK columns are added via ALTER because `channels` and `widgets` are created earlier
-- in this file, and knowledge_contexts must exist before they can reference it.

CREATE TABLE IF NOT EXISTS knowledge_contexts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    context_id VARCHAR(255) NOT NULL,
    display_name VARCHAR(255),
    origin VARCHAR(20) NOT NULL DEFAULT 'channel'
        CHECK (origin IN ('channel', 'widget', 'demo', 'document', 'collection')),  -- 'collection': migration 015
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- UNIQUE ON THE PAIR: context_id is unique only WITHIN a user (two users can each
    -- own a folder slugged 'claude' — they do, in production). A UNIQUE(context_id)
    -- would be wrong and would fail on real data.
    CONSTRAINT knowledge_contexts_user_context_unique UNIQUE (user_id, context_id)
);

-- ON DELETE SET NULL, never CASCADE: removing a registry row must not delete a channel
-- or a widget. The resolver's fallback chain re-derives and re-attaches (KC-17).
ALTER TABLE channels ADD COLUMN IF NOT EXISTS knowledge_context_id UUID
    REFERENCES knowledge_contexts(id) ON DELETE SET NULL;
ALTER TABLE widgets  ADD COLUMN IF NOT EXISTS knowledge_context_id UUID
    REFERENCES knowledge_contexts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_knowledge_contexts_user_id
    ON knowledge_contexts(user_id);
CREATE INDEX IF NOT EXISTS idx_channels_knowledge_context_id
    ON channels(knowledge_context_id);
CREATE INDEX IF NOT EXISTS idx_widgets_knowledge_context_id
    ON widgets(knowledge_context_id);

COMMENT ON TABLE knowledge_contexts IS
    'One row per knowledge namespace: the (user_id, context_id) pair that names a Qdrant collection (cc-{normalized user_id}-{normalized context_id}-{type}) and keys the chat-copilot persona. The D-01 cross-service wire unit, given an owner (D-06, ADR-0001).';
COMMENT ON COLUMN knowledge_contexts.context_id IS
    'The RAW context identifier — folder slug, channel id, or widget slug/id — NOT normalized. Same value as channels.context_id (KC-2): the wire contract carries the raw id and chat-copilot normalizes it itself. Unique per user, never globally.';
COMMENT ON COLUMN knowledge_contexts.display_name IS
    'Human label for UI surfaces (KC-4). Cosmetic only — never an input to routing or naming.';
COMMENT ON COLUMN knowledge_contexts.origin IS
    'PROVENANCE ONLY — how this row came to exist. NEVER a routing input and never branched on outside logging/drift detection. A standalone widget may legitimately attach to an origin=''channel'' row when its slug collides with a channel context_id of the same user; keying authority on origin would orphan that widget''s vectors. Routing authority is the (user_id, context_id) pair, and nothing else.';
COMMENT ON COLUMN channels.knowledge_context_id IS
    'FK to this channel''s knowledge namespace. Nullable during rollout (the resolver keeps a fallback chain, KC-17). ON DELETE SET NULL — losing the registry row must never delete the channel.';
COMMENT ON COLUMN widgets.knowledge_context_id IS
    'FK to this widget''s knowledge namespace. A CHANNEL-BOUND widget points at its CHANNEL''s row, never one of its own (KC-15) — which is what demotes widget.channel_id from resolution (KC-18). Nullable during rollout. ON DELETE SET NULL.';

-- ============================================================================
-- Collections + ingest jobs for the Transcription API (migrations 015 + 016, T1)
-- ============================================================================
--
-- These are the SAME idempotent statements as database/migrations/015_collections_ingest_jobs.sql
-- and 016_token_transactions_ingest.sql — keep them in sync. The two widened CHECKs
-- (knowledge_contexts.origin += 'collection', token_transactions.transaction_type += 'ingest')
-- are edited inline in their CREATE TABLEs above; the migrations drop and re-add them under
-- the same auto-generated names.
--
-- Added via ALTER because channels, videos and token_transactions are created earlier in
-- this file, and ingest_jobs must exist before videos/token_transactions can reference it.

-- channels.kind is a façade discriminator, NEVER a naming input.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'channel'
    CONSTRAINT channels_kind_check CHECK (kind IN ('channel', 'collection'));

CREATE INDEX IF NOT EXISTS idx_channels_user_kind ON channels(user_id, kind);

COMMENT ON COLUMN channels.kind IS
    'Façade discriminator: ''channel'' = a monitored YouTube channel, ''collection'' = a user-assembled set of sources created through the /v1 Transcription API. NEVER a naming input — the Qdrant collection name comes only from the knowledge-context resolver.';

-- channel_id is the COLLECTION. x402_payment_id has no FK until T3.
CREATE TABLE IF NOT EXISTS ingest_jobs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL
        CHECK (status IN ('expanding', 'queued', 'processing', 'completed', 'partial', 'failed')),
    quality VARCHAR(10) NOT NULL DEFAULT 'standard'
        CHECK (quality IN ('standard', 'whisper')),
    language VARCHAR(16),
    videos_requested INTEGER NOT NULL DEFAULT 0,
    videos_accepted INTEGER NOT NULL DEFAULT 0,
    videos_rejected INTEGER NOT NULL DEFAULT 0,
    videos_completed INTEGER NOT NULL DEFAULT 0,
    videos_failed INTEGER NOT NULL DEFAULT 0,
    billed_minutes INTEGER NOT NULL DEFAULT 0,
    price_usd_micros BIGINT NOT NULL DEFAULT 0,
    credited_usd_micros BIGINT NOT NULL DEFAULT 0,
    api_key_id UUID REFERENCES programmatic_api_keys(id) ON DELETE SET NULL,
    x402_payment_id UUID,
    quote_id VARCHAR(64),
    idempotency_key VARCHAR(255),
    rejected JSONB NOT NULL DEFAULT '[]',
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_ingest_jobs_user_id ON ingest_jobs(user_id);
CREATE INDEX IF NOT EXISTS idx_ingest_jobs_channel_id ON ingest_jobs(channel_id);
CREATE INDEX IF NOT EXISTS idx_ingest_jobs_status ON ingest_jobs(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ingest_jobs_user_idempotency
    ON ingest_jobs(user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

COMMENT ON TABLE ingest_jobs IS
    'One row per Transcription API ingest request (T1). channel_id is the target collection. Money columns are integer USD micros.';
COMMENT ON COLUMN ingest_jobs.rejected IS
    'JSON array of {videoId, reason} for videos refused at expansion time (private, live, upcoming, too_long, not_found).';

-- videos: provenance and transcript columns, all nullable. transcript_cache_id has no FK until T2.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS transcript_cache_id UUID;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS ingest_job_id UUID
    REFERENCES ingest_jobs(id) ON DELETE SET NULL;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS source_youtube_channel_id VARCHAR(64);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS source_youtube_channel_title VARCHAR(255);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS language VARCHAR(16);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS transcript_source VARCHAR(16)
    CONSTRAINT videos_transcript_source_check CHECK (transcript_source IN ('captions', 'whisper'));

CREATE INDEX IF NOT EXISTS idx_videos_ingest_job_id ON videos(ingest_job_id);

COMMENT ON COLUMN videos.transcript_cache_id IS
    'Transcript cache entry this video''s text came from. No FK until T2 creates transcript_cache.';
COMMENT ON COLUMN videos.source_youtube_channel_id IS
    'The YouTube channel that published this video. In a collection this differs per video; for a monitored channel it is the channel itself.';

-- token_transactions.ingest_job_id (migration 016).
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS ingest_job_id UUID
    REFERENCES ingest_jobs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_token_transactions_ingest_job_id
    ON token_transactions(ingest_job_id)
    WHERE ingest_job_id IS NOT NULL;

COMMENT ON COLUMN token_transactions.ingest_job_id IS
    'Ingest job this transaction debits or refunds (transaction_type ''ingest'' / ''refund''). NULL for every other transaction.';

-- ============================================================================
-- Transcript cache for the Transcription API (migration 017, T2)
-- ============================================================================
--
-- These are the SAME idempotent statements as database/migrations/017_transcript_cache.sql
-- — keep them in sync. Keyed by the requested tier (quality), not the produced source
-- (ruling R5); source is NULL until the transcript completes. The dangling-id UPDATE is a
-- no-op on a fresh database and is kept so the two stay identical.

CREATE TABLE IF NOT EXISTS transcript_cache (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    youtube_id VARCHAR(32) NOT NULL,
    quality VARCHAR(16) NOT NULL
        CONSTRAINT transcript_cache_quality_check CHECK (quality IN ('standard', 'whisper')),
    language VARCHAR(16) NOT NULL,
    track_language VARCHAR(16),
    source VARCHAR(16)
        CONSTRAINT transcript_cache_source_check CHECK (source IS NULL OR source IN ('captions', 'whisper')),
    status VARCHAR(16) NOT NULL DEFAULT 'processing'
        CONSTRAINT transcript_cache_status_check CHECK (status IN ('processing', 'completed', 'failed')),
    gcs_path TEXT,
    duration_seconds INTEGER,
    title VARCHAR(512),
    channel_title VARCHAR(255),
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT transcript_cache_unique_key UNIQUE (youtube_id, quality, language)
);

CREATE INDEX IF NOT EXISTS idx_transcript_cache_status ON transcript_cache(status);

COMMENT ON TABLE transcript_cache IS
    'Shared transcript per public YouTube video, keyed by (youtube_id, quality, language) = the requested tier and requested language. source and track_language = what was actually produced, set at completion. gcs_path is the canonical copy.';

UPDATE videos SET transcript_cache_id = NULL
WHERE transcript_cache_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM transcript_cache c WHERE c.id = videos.transcript_cache_id);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_videos_transcript_cache') THEN
        ALTER TABLE videos ADD CONSTRAINT fk_videos_transcript_cache
            FOREIGN KEY (transcript_cache_id) REFERENCES transcript_cache(id) ON DELETE SET NULL;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_videos_transcript_cache_id ON videos(transcript_cache_id);

COMMENT ON COLUMN videos.transcript_cache_id IS
    'Transcript cache entry this video''s text came from (FK added in 017, ON DELETE SET NULL).';

-- ============================================================================
-- x402 rail schema and collection tokens (migration 018, T3)
-- ============================================================================
--
-- These are the SAME idempotent statements as database/migrations/018_x402.sql — keep
-- them in sync. The widened CHECK (token_transactions.transaction_type += 'x402_credit')
-- is edited inline in its CREATE TABLE above; the migration drops and re-adds it under the
-- same auto-generated name. The dangling-id UPDATE is a no-op on a fresh database and is
-- kept so the two stay identical.

ALTER TABLE users ADD COLUMN IF NOT EXISTS user_kind VARCHAR(16) NOT NULL DEFAULT 'person'
    CONSTRAINT users_user_kind_check CHECK (user_kind IN ('person', 'x402_payer'));

CREATE INDEX IF NOT EXISTS idx_users_user_kind ON users(user_kind);

COMMENT ON COLUMN users.user_kind IS
    '''person'' = a signed-up user; ''x402_payer'' = the shadow user of a wallet that paid through the x402 rail (auth0_id x402|<network>:<address>, no trial).';

ALTER TABLE channels ADD COLUMN IF NOT EXISTS last_accessed_at TIMESTAMP WITH TIME ZONE;

CREATE INDEX IF NOT EXISTS idx_channels_kind_last_accessed ON channels(kind, last_accessed_at);

COMMENT ON COLUMN channels.last_accessed_at IS
    'Last read by collection token or paid query (T3). NULL = never. The x402 retention sweep only considers collections owned by x402_payer users.';

CREATE TABLE IF NOT EXISTS x402_payments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    payer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    network VARCHAR(32) NOT NULL,
    payer_address VARCHAR(42) NOT NULL,
    asset VARCHAR(42) NOT NULL,
    amount_atomic NUMERIC(38,0) NOT NULL,
    pay_to VARCHAR(42) NOT NULL,
    resource TEXT NOT NULL,
    quote_id VARCHAR(64),
    ingest_job_id UUID REFERENCES ingest_jobs(id) ON DELETE SET NULL,
    scheme VARCHAR(16) NOT NULL DEFAULT 'exact',
    status VARCHAR(16) NOT NULL
        CONSTRAINT x402_payments_status_check CHECK (status IN ('verified', 'settled', 'failed', 'credited', 'unknown')),
    tx_hash VARCHAR(66) UNIQUE,
    nonce VARCHAR(66) NOT NULL,
    raw_requirements JSONB NOT NULL,
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    settled_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT x402_payments_nonce_unique UNIQUE (network, nonce)
);

CREATE INDEX IF NOT EXISTS idx_x402_payments_payer ON x402_payments(payer_user_id, created_at);

COMMENT ON TABLE x402_payments IS
    'One row per x402 payment (T3). UNIQUE (network, nonce) is the idempotency key; status verified|settled|failed|credited|unknown (unknown = settle outcome not confirmed, reconciled by hand). amount_atomic is in the asset''s smallest unit (USDC: 6 decimals).';

UPDATE ingest_jobs SET x402_payment_id = NULL
WHERE x402_payment_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM x402_payments p WHERE p.id = ingest_jobs.x402_payment_id);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ingest_jobs_x402_payment') THEN
        ALTER TABLE ingest_jobs ADD CONSTRAINT fk_ingest_jobs_x402_payment
            FOREIGN KEY (x402_payment_id) REFERENCES x402_payments(id) ON DELETE SET NULL;
    END IF;
END $$;

COMMENT ON COLUMN ingest_jobs.x402_payment_id IS
    'x402 payment that funded this job (FK added in 018, ON DELETE SET NULL). NULL for API-key jobs.';

CREATE TABLE IF NOT EXISTS collection_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    collection_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP WITH TIME ZONE,
    revoked_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_collection_tokens_collection ON collection_tokens(collection_id);

COMMENT ON TABLE collection_tokens IS
    'Shareable read tokens (ct_...) for one collection (T3). Only sha256(token) as hex is stored; the plaintext is returned once at mint. Revoked when revoked_at is set.';

ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS x402_payment_id UUID
    REFERENCES x402_payments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_token_transactions_x402_payment_id
    ON token_transactions(x402_payment_id)
    WHERE x402_payment_id IS NOT NULL;

COMMENT ON COLUMN token_transactions.x402_payment_id IS
    'x402 payment this transaction credits (transaction_type ''x402_credit''). NULL for every other transaction.';

-- ============================================================================
-- Public collections and their query events (migration 019, TC1)
-- ============================================================================
--
-- These are the SAME idempotent statements as database/migrations/019_public_collections.sql
-- - keep them in sync.

ALTER TABLE channels ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private'
    CONSTRAINT channels_visibility_check CHECK (visibility IN ('private', 'public'));

COMMENT ON COLUMN channels.visibility IS
    '''private'' = owner-only (default); ''public'' = any caller may query the collection (POST /v1/collections/{id}/query only, TC1). Not channel_type.';

CREATE TABLE IF NOT EXISTS collection_query_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    collection_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    caller_kind TEXT NOT NULL
        CONSTRAINT collection_query_events_caller_kind_check CHECK (caller_kind IN ('key', 'payer', 'anon')),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    api_key_id UUID REFERENCES programmatic_api_keys(id) ON DELETE SET NULL,
    payer_address TEXT,
    ip_hash TEXT,
    outcome TEXT NOT NULL
        CONSTRAINT collection_query_events_outcome_check CHECK (outcome IN ('free', 'paid', 'uncharged', 'failed')),
    fee_usd_micros BIGINT NOT NULL DEFAULT 0,
    x402_payment_id UUID REFERENCES x402_payments(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_collection_query_events_collection ON collection_query_events(collection_id, created_at);
CREATE INDEX IF NOT EXISTS idx_collection_query_events_user ON collection_query_events(user_id);
CREATE INDEX IF NOT EXISTS idx_collection_query_events_ip_hash ON collection_query_events(ip_hash);

COMMENT ON TABLE collection_query_events IS
    'One row per public-collection query outcome (TC1): caller (key | payer | anon), free or paid, the fee. Private collections write nothing. ip_hash = sha256 hex of the client IP (pseudonymous).';

-- ============================================================================
-- One prepaid wallet in USD micros (migration 020, Issue #34 P1)
-- ============================================================================
--
-- These are the SAME idempotent statements as database/migrations/020_wallet_usd_micros.sql
-- (schema and backfill) - keep them in sync. On a fresh database the backfill converts the
-- seeded demo account like any existing user (it is excluded from the $5 top-up).

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

ALTER TABLE users ADD COLUMN IF NOT EXISTS balance_usd_micros BIGINT NOT NULL DEFAULT 0
    CONSTRAINT users_balance_usd_micros_check CHECK (balance_usd_micros >= 0);

COMMENT ON COLUMN users.balance_usd_micros IS
    'The prepaid wallet in USD micros (1 USD = 1,000,000), Issue #34. token_balance and trial_tokens_remaining are no longer read.';

ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS amount_usd_micros BIGINT;
ALTER TABLE token_transactions ALTER COLUMN tokens DROP NOT NULL;
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS widget_id UUID
    REFERENCES widgets(id) ON DELETE SET NULL;
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS stripe_checkout_session_id VARCHAR(255);
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(255);

ALTER TABLE token_transactions DROP CONSTRAINT IF EXISTS token_transactions_transaction_type_check;
ALTER TABLE token_transactions ADD CONSTRAINT token_transactions_transaction_type_check
    CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment',
                                'adjustment_shortfall', 'subscription_grant', 'subscription_renewal',
                                'ingest', 'x402_credit',
                                'signup_credit', 'topup', 'chat_fee', 'widget_fee', 'balance_conversion'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_token_transactions_stripe_checkout_session
    ON token_transactions(stripe_checkout_session_id)
    WHERE stripe_checkout_session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_token_transactions_idempotency_key
    ON token_transactions(transaction_type, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_token_transactions_widget
    ON token_transactions(widget_id, created_at)
    WHERE widget_id IS NOT NULL;

COMMENT ON COLUMN token_transactions.amount_usd_micros IS
    'Signed amount in USD micros: credits positive, debits negative (Issue #34). Rows before 020 are backfilled as tokens * 316.';
COMMENT ON COLUMN token_transactions.idempotency_key IS
    'One row per (transaction_type, key), e.g. a chat_fee per chat-copilot message id (Issue #34 R5). NULL when the row needs none.';

ALTER TABLE programmatic_api_keys ADD COLUMN IF NOT EXISTS budget_usd_micros_period BIGINT
    CONSTRAINT programmatic_api_keys_budget_usd_micros_period_check
        CHECK (budget_usd_micros_period IS NULL OR budget_usd_micros_period > 0);

COMMENT ON COLUMN programmatic_api_keys.budget_usd_micros_period IS
    'Per-key spend cap for the billing period in USD micros; NULL = no key-level cap (Issue #34). Replaces token_budget_period.';

ALTER TABLE widgets ADD COLUMN IF NOT EXISTS daily_cap_usd_micros BIGINT
    CONSTRAINT widgets_daily_cap_usd_micros_check
        CHECK (daily_cap_usd_micros IS NULL OR daily_cap_usd_micros > 0);

COMMENT ON COLUMN widgets.daily_cap_usd_micros IS
    'Daily (UTC) spend cap for this widget''s visitor chats in USD micros; NULL = the default (Issue #34 P3).';

-- ---------------------------------------------------------------------------
-- Backfill (fills NULLs only; reruns change nothing)
-- ---------------------------------------------------------------------------

UPDATE token_transactions
   SET amount_usd_micros = tokens::bigint * 316
 WHERE amount_usd_micros IS NULL
   AND tokens IS NOT NULL;

UPDATE programmatic_api_keys
   SET budget_usd_micros_period = token_budget_period::bigint * 316
 WHERE budget_usd_micros_period IS NULL
   AND token_budget_period IS NOT NULL;

WITH todo AS (
    SELECT u.id,
           (u.token_balance::bigint + u.trial_tokens_remaining::bigint)       AS tokens,
           (u.token_balance::bigint + u.trial_tokens_remaining::bigint) * 316 AS converted,
           (u.user_kind <> 'x402_payer'
            AND u.id <> '00000000-0000-0000-0000-000000000001')               AS eligible
      FROM users u
     WHERE NOT EXISTS (
               SELECT 1 FROM token_transactions t
                WHERE t.user_id = u.id
                  AND t.transaction_type IN ('balance_conversion', 'signup_credit'))
),
plan AS (
    SELECT id, tokens, converted,
           CASE WHEN eligible AND converted < 5000000 THEN 5000000 - converted ELSE 0 END AS top_up
      FROM todo
),
conversion_rows AS (
    INSERT INTO token_transactions (user_id, transaction_type, tokens, amount_usd_micros, description)
    -- R6: the row records the conversion, not money. The converted rows are already in the
    -- ledger at tokens * 316, so the amount is 0; tokens keeps the count and the description
    -- the value (floored to the cent, as balances are shown).
    SELECT id, 'balance_conversion', tokens, 0,
           'Balance of ' || tokens || ' tokens converted to $'
             || to_char((converted / 10000) / 100.0, 'FM999999999990.00') || ' (Issue #34)'
      FROM plan
    RETURNING user_id
),
credit_rows AS (
    INSERT INTO token_transactions (user_id, transaction_type, tokens, amount_usd_micros, description)
    SELECT id, 'signup_credit', NULL, top_up, 'Starting balance topped up to $5.00 (Issue #34)'
      FROM plan
     WHERE top_up > 0
    RETURNING user_id
)
UPDATE users u
   SET balance_usd_micros = p.converted + p.top_up,
       subscription_status = CASE
           WHEN p.converted + p.top_up > 0 AND u.subscription_status = 'payment_required' THEN 'none'
           ELSE u.subscription_status
       END
  FROM plan p
 WHERE u.id = p.id;

-- ============================================================================
-- Talk metadata for the Conference Talks collection (migration 021, TC2)
-- ============================================================================
--
-- These are the SAME idempotent statements as database/migrations/021_talk_metadata.sql
-- - keep them in sync.

CREATE TABLE IF NOT EXISTS talk_metadata (
    video_id UUID PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    collection_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    conference TEXT NOT NULL,
    conference_slug TEXT NOT NULL,
    year SMALLINT NOT NULL,
    speakers TEXT[] NOT NULL DEFAULT '{}',
    event_label TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_talk_metadata_collection_conference_year
    ON talk_metadata(collection_id, conference_slug, year);
CREATE INDEX IF NOT EXISTS idx_talk_metadata_speakers ON talk_metadata USING GIN (speakers);

COMMENT ON TABLE talk_metadata IS
    'Conference-talk facts for a video in a talks collection (TC2): conference, year, speakers. Loaded from the reviewed docs/talks CSV by dist/scripts/talks-metadata.js; re-derivable.';

-- ============================================================================
-- Query event source and allowance refusals (migration 022, #51)
-- ============================================================================
-- These are the SAME idempotent statements as database/migrations/022_query_events_source.sql
-- (do not edit one without the other).

ALTER TABLE collection_query_events ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'v1';

ALTER TABLE collection_query_events DROP CONSTRAINT IF EXISTS collection_query_events_source_check;
ALTER TABLE collection_query_events ADD CONSTRAINT collection_query_events_source_check
    CHECK (source IN ('v1', 'web'));

ALTER TABLE collection_query_events DROP CONSTRAINT IF EXISTS collection_query_events_outcome_check;
ALTER TABLE collection_query_events ADD CONSTRAINT collection_query_events_outcome_check
    CHECK (outcome IN ('free', 'paid', 'uncharged', 'failed', 'refused'));

CREATE INDEX IF NOT EXISTS idx_collection_query_events_source ON collection_query_events(source, created_at);

COMMENT ON COLUMN collection_query_events.source IS
    '''v1'' = the /v1 API or MCP (default); ''web'' = the public search page (#51).';

-- ============================================================================
-- Widget evals: per-dimension results, faithfulness and trials (migration 023, EVAL_FIX_1)
-- ============================================================================
-- These are the SAME idempotent statements as database/migrations/023_eval_fix_1.sql
-- (do not edit one without the other).

ALTER TABLE eval_run_results ADD COLUMN IF NOT EXISTS sources JSONB DEFAULT '[]';
ALTER TABLE eval_run_results ADD COLUMN IF NOT EXISTS trial SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE eval_runs ADD COLUMN IF NOT EXISTS trials SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE eval_runs DROP CONSTRAINT IF EXISTS eval_runs_trials_check;
ALTER TABLE eval_runs ADD CONSTRAINT eval_runs_trials_check CHECK (trials BETWEEN 1 AND 5);

ALTER TABLE eval_suites ADD COLUMN IF NOT EXISTS min_pass_rate NUMERIC(3,2) NOT NULL DEFAULT 1.00;
ALTER TABLE eval_suites DROP CONSTRAINT IF EXISTS eval_suites_min_pass_rate_check;
ALTER TABLE eval_suites ADD CONSTRAINT eval_suites_min_pass_rate_check
    CHECK (min_pass_rate >= 0 AND min_pass_rate <= 1);

COMMENT ON COLUMN eval_run_results.sources IS
    'The passages the widget retrieved for this answer (queryResult.sources), uncut; stored on every run so judge verdicts can be audited (EVAL_FIX_1 R5).';
COMMENT ON COLUMN eval_run_results.trial IS
    'Which trial of the scenario this row is, 1..N; a run stores one row per scenario per trial (EVAL_FIX_1 R6).';
COMMENT ON COLUMN eval_runs.trials IS
    'How many times each scenario runs, 1..5; run counts are per scenario (EVAL_FIX_1 R6).';
COMMENT ON COLUMN eval_suites.min_pass_rate IS
    'Share of a scenario''s trials that must pass for the scenario to pass, 0.00..1.00; 1.00 = every trial (EVAL_FIX_1 R6).';
COMMENT ON COLUMN eval_scenarios.scoring_strategy IS
    'JSON array of scoring strategies to apply: keyword, semantic, llm-judge, faithfulness. Example: ["keyword", "llm-judge"]. A scenario passes only if every strategy passes (EVAL_FIX_1 R2).';
COMMENT ON COLUMN eval_runs.average_score IS
    'Mean over scenarios of the mean of their trials'' strategy scores; a display figure, not the verdict. NULL until run completes';

-- ============================================================================
-- Fresh columns on talk_metadata (migration 025, TALKS_INGEST_AGENT P1)
-- ============================================================================
-- These are the SAME idempotent statements as database/migrations/025_talk_metadata_fresh.sql
-- - keep them in sync.

ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS published_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS view_count BIGINT;
ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS views_refreshed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS source_playlist_id TEXT;

CREATE INDEX IF NOT EXISTS idx_talk_metadata_collection_published
    ON talk_metadata(collection_id, published_at DESC);

COMMENT ON COLUMN talk_metadata.published_at IS
    'When the talk was published on YouTube (the CSV''s published_at); NULL if unknown (025, TALKS_INGEST_AGENT P1).';
COMMENT ON COLUMN talk_metadata.view_count IS
    'YouTube view count at views_refreshed_at, or at curation when that is NULL (the CSV''s views) (025).';
COMMENT ON COLUMN talk_metadata.views_refreshed_at IS
    'When view_count was last read from YouTube by a refresh; NULL while it is the curation-time figure (025).';
COMMENT ON COLUMN talk_metadata.source_playlist_id IS
    'The YouTube playlist the talk was discovered in, when discovery found it through one (025).';
