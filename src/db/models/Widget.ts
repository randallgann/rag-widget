import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import { WidgetKernelStatus, WidgetQdrantStatus, HomeViewConfig } from '../../types/contentSource';
import { GuardrailMode, GuardrailConfig, DEFAULT_GUARDRAIL_CONFIG } from '../../services/guardrails/types';

export interface WidgetBranding {
  primaryColor?: string;
  logo?: string;
  position?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
}

export interface WidgetConfig {
  greeting?: string;
  systemPrompt?: string;
  placeholder?: string;
  theme?: 'light' | 'dark' | 'auto';
}

export interface WidgetAttributes {
  id: string;
  name: string;
  userId: string | null;              // New: Widget can be owned directly by user
  /**
   * The channel this widget skins, or null for a standalone widget.
   *
   * 🔴 `channel_id` is NOT context-resolution-load-bearing (KC-18 / Phase 24) — AND IT IS NOT
   * DEAD. It was demoted from ONE job, not retired. Do not delete this column.
   *
   * WHICH knowledge context a widget gets now comes from `knowledgeContextId`; for a
   * channel-bound widget that FK points at the CHANNEL's context row, so the channel-delegation
   * happens at CREATION/BACKFILL time, not at read time. `resolveForWidget` never reads
   * `channelId` on the FK fast path.
   *
   * WHAT `channel_id` STILL MEANS — four live roles:
   *
   *   1. COLLECTION-NAME AUTHORITY. `collectionNameForWidget` reads it to decide whether the
   *      CHANNEL's computed name wins (channel-bound) or the widget's STORED name wins
   *      (standalone). That partition CANNOT be keyed on the context row's `origin`, because one
   *      row can be SHARED by a channel and a standalone widget — a widget slug colliding with a
   *      channel's `context_id` attaches to that channel's `origin='channel'` row (migration 014
   *      backfills exactly this). A standalone widget's stored name is the ONLY record of where
   *      its vectors physically live; keying on `origin` would discard it and orphan its content.
   *   2. UI LINKAGE. "This widget skins that channel" — the `/widgets?channel=` filter,
   *      `ChatSession.channelId`, and the dashboard's widget→channel `include`s.
   *   3. PERSONA BORROWING in `src/services/v1/v1QueryService.ts`, where a channel's widget is
   *      looked up by `channelId` to reuse its system prompt for programmatic `/v1` answers.
   *   4. The resolver's LEGACY HEAL PATH for a widget with no FK yet (a row the 014 backfill
   *      could not reach) — that read is backfill-at-read-time, not resolution.
   */
  channelId: string | null;
  /**
   * FK to this widget's knowledge_contexts row (KC-16, migration 014).
   *
   * A CHANNEL-BOUND widget points at its CHANNEL's row, never one of its own (KC-15) — which
   * is what demotes `channelId` from context RESOLUTION (KC-18): the resolver reads this FK
   * first and never needs to ask "do I have a channel?" to know WHICH context it is in.
   *
   * `channelId` is NOT dead, and KC-18 does not remove it: it still keys the NAME-AUTHORITY
   * partition in `collectionNameForWidget` (channel-bound => the channel's computed name wins;
   * standalone => the STORED name wins — the adopted-demo shield). Those are different
   * questions. Nullable during rollout; ON DELETE SET NULL.
   */
  knowledgeContextId: string | null;
  slug: string | null;                // New: URL-safe identifier for Qdrant collection naming
  description: string | null;         // New: Widget description
  config: WidgetConfig;
  branding: WidgetBranding;
  showPoweredBy: boolean;
  status: 'active' | 'inactive' | 'pending';

  // Kernel management (moved from Channel)
  kernelStatus: WidgetKernelStatus;
  kernelError: string | null;
  kernelCreatedAt: Date | null;
  kernelLastUpdated: Date | null;

  // Qdrant collection management (moved from Channel)
  qdrantCollectionStatus: WidgetQdrantStatus;
  qdrantCollectionError: string | null;
  qdrantCollectionName: string | null;
  qdrantCollectionCreatedAt: Date | null;
  qdrantCollectionLastUpdated: Date | null;

  // USP (Unique Selling Point) feature
  uspEnabled: boolean;
  businessSector: string | null;

  // Guardrail configuration for token efficiency
  guardrailMode: GuardrailMode;
  guardrailConfig: GuardrailConfig;

  // Home View configuration (help center landing page)
  homeViewConfig: HomeViewConfig | null;

  // Demo flow fields (migration 010)
  isDemo: boolean;
  expiresAt: Date | null;

  /** Issue #34 D6/Q4: what this widget may spend of its owner's balance per UTC day; NULL = the $1.00 default. */
  dailyCapUsdMicros: number | null;

  retryCount: number;
  createdAt: Date;
  updatedAt: Date;
}

// These are all the attributes that can be null/undefined when creating a new instance
interface WidgetCreationAttributes extends Optional<WidgetAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'config' | 'branding' | 'showPoweredBy' |
  'channelId' | 'userId' | 'slug' | 'description' | 'knowledgeContextId' |
  'kernelStatus' | 'kernelError' | 'kernelCreatedAt' | 'kernelLastUpdated' |
  'qdrantCollectionStatus' | 'qdrantCollectionError' | 'qdrantCollectionName' |
  'qdrantCollectionCreatedAt' | 'qdrantCollectionLastUpdated' | 'retryCount' |
  'uspEnabled' | 'businessSector' | 'guardrailMode' | 'guardrailConfig' | 'homeViewConfig' |
  'isDemo' | 'expiresAt' | 'dailyCapUsdMicros'
> {}

class Widget extends Model<WidgetAttributes, WidgetCreationAttributes> implements WidgetAttributes {
  public id!: string;
  public name!: string;
  public userId!: string | null;
  public channelId!: string | null;
  public knowledgeContextId!: string | null;
  public slug!: string | null;
  public description!: string | null;
  public config!: WidgetConfig;
  public branding!: WidgetBranding;
  public showPoweredBy!: boolean;
  public status!: 'active' | 'inactive' | 'pending';

  // Kernel management
  public kernelStatus!: WidgetKernelStatus;
  public kernelError!: string | null;
  public kernelCreatedAt!: Date | null;
  public kernelLastUpdated!: Date | null;

  // Qdrant collection management
  public qdrantCollectionStatus!: WidgetQdrantStatus;
  public qdrantCollectionError!: string | null;
  public qdrantCollectionName!: string | null;
  public qdrantCollectionCreatedAt!: Date | null;
  public qdrantCollectionLastUpdated!: Date | null;

  // USP (Unique Selling Point) feature
  public uspEnabled!: boolean;
  public businessSector!: string | null;

  // Guardrail configuration for token efficiency
  public guardrailMode!: GuardrailMode;
  public guardrailConfig!: GuardrailConfig;

  // Home View configuration (help center landing page)
  public homeViewConfig!: HomeViewConfig | null;

  // Demo flow fields (migration 010)
  public isDemo!: boolean;
  public expiresAt!: Date | null;

  public dailyCapUsdMicros!: number | null;

  public retryCount!: number;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    // NOT legacy. `channelId` is demoted from CONTEXT RESOLUTION only (KC-18); it still keys
    // collection-name authority, UI linkage and the /v1 persona borrow. See WidgetAttributes.
    Widget.belongsTo(models.Channel, {
      foreignKey: 'channelId',
      as: 'channel'
    });

    // New association - Widget owned directly by User
    Widget.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });

    Widget.hasMany(models.ApiKey, {
      foreignKey: 'widgetId',
      as: 'apiKeys'
    });

    // Unified content sources
    Widget.hasMany(models.ContentSource, {
      foreignKey: 'widgetId',
      as: 'contentSources'
    });

    // Chat sessions for widget-centric chats
    Widget.hasMany(models.ChatSession, {
      foreignKey: 'widgetId',
      as: 'chatSessions'
    });

    // USPs (Unique Selling Points)
    Widget.hasMany(models.WidgetUsp, {
      foreignKey: 'widgetId',
      as: 'usps'
    });

    // Guardrail events for analytics
    Widget.hasMany(models.GuardrailEvent, {
      foreignKey: 'widgetId',
      as: 'guardrailEvents'
    });

    // KC-16: the widget's knowledge-namespace registry row. For a channel-bound widget this
    // is the CHANNEL's row (KC-15) — it is shared, not private.
    Widget.belongsTo(models.KnowledgeContext, {
      foreignKey: 'knowledgeContextId',
      as: 'knowledgeContext'
    });
  }
}

Widget.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: true,  // Can be null for legacy widgets (derived from channel)
      references: {
        model: 'users',
        key: 'id'
      },
      field: 'user_id'
    },
    channelId: {
      type: DataTypes.UUID,
      // Nullable: a standalone widget has no channel. NOT a legacy column — it still keys
      // collection-name authority (KC-18). See the WidgetAttributes comment before removing it.
      allowNull: true,
      references: {
        model: 'channels',
        key: 'id'
      },
      field: 'channel_id'
    },
    // KC-16 / migration 014. The resolver's FK fast path (KC-17).
    knowledgeContextId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'knowledge_contexts',
        key: 'id'
      },
      field: 'knowledge_context_id'
    },
    slug: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    config: {
      type: DataTypes.JSONB,
      defaultValue: {},
    },
    branding: {
      type: DataTypes.JSONB,
      defaultValue: {
        primaryColor: '#3B82F6',
        position: 'bottom-right'
      },
    },
    showPoweredBy: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
      field: 'show_powered_by'
    },
    status: {
      type: DataTypes.ENUM('active', 'inactive', 'pending'),
      defaultValue: 'active',
    },
    // Kernel management fields
    kernelStatus: {
      type: DataTypes.ENUM('pending', 'creating', 'created', 'failed'),
      defaultValue: 'pending',
      field: 'kernel_status'
    },
    kernelError: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'kernel_error'
    },
    kernelCreatedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'kernel_created_at'
    },
    kernelLastUpdated: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'kernel_last_updated'
    },
    // Qdrant collection management fields
    qdrantCollectionStatus: {
      type: DataTypes.ENUM('pending', 'creating', 'created', 'failed'),
      defaultValue: 'pending',
      field: 'qdrant_collection_status'
    },
    qdrantCollectionError: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'qdrant_collection_error'
    },
    qdrantCollectionName: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'qdrant_collection_name'
    },
    qdrantCollectionCreatedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'qdrant_collection_created_at'
    },
    qdrantCollectionLastUpdated: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'qdrant_collection_last_updated'
    },
    // USP (Unique Selling Point) feature
    uspEnabled: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
      field: 'usp_enabled'
    },
    businessSector: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'business_sector'
    },
    // Guardrail configuration for token efficiency
    guardrailMode: {
      type: DataTypes.ENUM('strict', 'balanced', 'permissive', 'disabled'),
      defaultValue: 'balanced',
      field: 'guardrail_mode'
    },
    guardrailConfig: {
      type: DataTypes.JSONB,
      defaultValue: DEFAULT_GUARDRAIL_CONFIG,
      field: 'guardrail_config'
    },
    // Home View configuration (help center landing page)
    homeViewConfig: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: null,
      field: 'home_view_config'
    },
    // Demo flow fields (migration 010)
    isDemo: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
      field: 'is_demo'
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'expires_at'
    },
    // Issue #34 (migration 020): NULL = the default cap ($1.00/day)
    dailyCapUsdMicros: {
      type: DataTypes.BIGINT,
      allowNull: true,
      field: 'daily_cap_usd_micros',
      get(this: Widget): number | null {
        const raw = this.getDataValue('dailyCapUsdMicros');
        return raw === null || raw === undefined ? null : Number(raw);
      }
    },
    retryCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'retry_count'
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at'
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'updated_at'
    },
  },
  {
    sequelize,
    modelName: 'Widget',
    tableName: 'widgets',
    timestamps: true,
    underscored: true, // This tells Sequelize to use snake_case for all fields
  }
);

export default Widget;
