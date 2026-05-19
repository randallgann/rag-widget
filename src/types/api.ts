// API response and request types

export interface ApiResponse<T> {
  status: 'success' | 'error';
  data?: T;
  error?: {
    message: string;
    code?: string;
  };
}

export interface UserProfileResponse {
  user: {
    id: string;
    email: string;
    name: string;
    role: 'admin' | 'user';
    lastLogin: string | null;
    preferences: any;
    picture: string | null;
    isActive: boolean;
    createdAt: string;
    // Product surface tier (FLAG-02 / FLAG-03)
    productSurface?: 'creator' | 'studio';
    // Token & Billing fields
    stripeCustomerId: string | null;
    tokenBalance: number;
    subscriptionStatus: string;
    trialTokensRemaining: number;
    trialExpiresAt: string | null;
    // Product surface tier
    productSurface?: 'creator' | 'studio';
  };
}

export interface VideoStats {
  total: number;
  processed: number;
  processing: number;
  pending: number;
  failed: number;
}

export interface ChannelResponse {
  id: string;
  name: string;
  description: string;
  userId: string;
  config: {
    youtubeChannelId: string;
    thumbnailUrl: string;
    subscriberCount: string;
    viewCount: string;
    videoCount: number;
    totalProcessed: number;
    processingStatus: 'idle' | 'processing' | 'completed' | 'failed';
    [key: string]: any;
  };
  status: 'active' | 'inactive' | 'pending' | 'processing';
  folderId?: string | null;
  folder?: {
    id: string;
    name: string;
    slug: string;
  } | null;
  videoStats?: VideoStats;
  createdAt: string;
  updatedAt: string;
}

export interface WidgetResponse {
  id: string;
  name: string;
  channelId: string;
  config: any;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface VideoProcessingStatus {
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  processingProgress: number;
  processingStage?: string | null;
  processingError?: string | null;
  processingLastUpdated?: string;
  estimatedTimeRemaining?: number;
}

export interface VideoResponse {
  id: string;
  youtubeId: string;
  title: string;
  description?: string;
  channelId: string;
  thumbnailUrl?: string;
  duration?: string;
  durationSeconds?: number;
  viewCount?: number;
  likeCount?: number;
  publishedAt?: string;
  status: 'active' | 'inactive' | 'pending' | 'processing';
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  selectedForProcessing?: boolean;
  processingProgress?: number;
  processingError?: string | null;
  processingStage?: string;
  processingLastUpdated?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardStatsResponse {
  channelCount: number;
  widgetCount: number;
  videoCount: number;
  totalQueries: number;
}

// LLM Model Types
export interface AvailableModel {
  id: string;
  provider: string;
  modelId: string;
  displayName: string;
  description: string;
  maxContextTokens: number;
  maxOutputTokens: number;
  supportsVision: boolean;
  costTier: 'low' | 'medium' | 'high';
  requiresEndpoint: boolean;
  requiresUserApiKey?: boolean;  // True if model requires user's own API key (BYOK)
}

export interface SelectedModelResponse {
  contextId: string;
  selectedModelId: string | null;
  model: AvailableModel | null;
  isDefault: boolean;
}

export interface UpdateSelectedModelRequest {
  contextId?: string;
  modelId: string;
}

export interface UpdateSelectedModelResponse {
  success: boolean;
  selectedModelId: string;
  completionOptions: {
    provider: string;
    modelId: string;
    endpoint: string;
    temperature: number;
    maxTokens: number;
  };
  contextId: string;
}

// Login History Types
export interface LoginHistoryEntry {
  id: string;
  action: 'login' | 'logout' | 'password_change' | 'profile_update';
  timestamp: string;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, any>;
}

export interface LoginHistoryResponse {
  activities: LoginHistoryEntry[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}