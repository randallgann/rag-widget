import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export interface ChannelAttributes {
  id: string;
  name: string;
  description: string;
  userId: string;
  folderId: string | null;
  /**
   * The MATERIALIZED knowledge-context identity (D-05). Authoritative once written:
   * the resolver reads this before recomputing from (folder.slug || channel.id), so a
   * later folder change cannot silently re-point the channel at a different collection.
   *
   * Holds the RAW slug — NOT a normalized one. The cross-service wire contract carries
   * the raw contextId (chat-copilot rebuilds the collection name itself), so normalizing
   * this value would desynchronize it from every payload the TS path sends.
   */
  contextId: string | null;
  /** Materialized `cc-{userId}-{contextId}-default`, derived from the stored contextId. */
  qdrantCollectionName: string | null;
  /**
   * FK to this channel's knowledge_contexts row (KC-16, migration 014) — the registry entry
   * for the (userId, contextId) pair above. The resolver reads this FIRST (KC-17): it is the
   * fast path that resolves a channel's context with ZERO folder queries.
   *
   * Nullable during rollout — the resolver keeps its fallback chain (FK -> stored contextId ->
   * computation) and heals the row forward. ON DELETE SET NULL: losing the registry row must
   * never delete the channel.
   */
  knowledgeContextId: string | null;
  /**
   * Façade discriminator (migration 015, T1): 'channel' = a monitored YouTube channel,
   * 'collection' = a user-assembled set of sources from the Transcription API.
   * NEVER a naming input — the collection name comes only from the knowledge-context resolver.
   */
  kind: 'channel' | 'collection';
  /** Migration 018 (T3): last read by collection token or paid query; null = never. */
  lastAccessedAt: Date | null;
  /**
   * Migration 019 (TC1): 'public' lets any caller QUERY the collection (POST
   * /v1/collections/{id}/query only; every read stays owner-only). Not channelType.
   */
  visibility: 'private' | 'public';
  channelType: 'public' | 'owned';
  config: object;
  status: 'active' | 'inactive' | 'pending';
  kernelStatus: 'pending' | 'creating' | 'created' | 'failed';
  kernelError: string | null;
  kernelCreatedAt: Date | null;
  kernelLastUpdated: Date | null;
  qdrantCollectionStatus: 'pending' | 'creating' | 'created' | 'failed';
  qdrantCollectionError: string | null;
  qdrantCollectionCreatedAt: Date | null;
  qdrantCollectionLastUpdated: Date | null;
  retryCount: number;
  lastVideoRefresh: Date | null;
  isRefreshing: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// These are all the attributes that can be null/undefined when creating a new instance
interface ChannelCreationAttributes extends Optional<ChannelAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'description' | 'config' | 'folderId' | 'channelType' |
  'contextId' | 'qdrantCollectionName' | 'knowledgeContextId' | 'kind' | 'lastAccessedAt' | 'visibility' |
  'kernelStatus' | 'kernelError' | 'kernelCreatedAt' | 'kernelLastUpdated' |
  'qdrantCollectionStatus' | 'qdrantCollectionError' | 'qdrantCollectionCreatedAt' | 'qdrantCollectionLastUpdated' |
  'retryCount' | 'lastVideoRefresh' | 'isRefreshing'
> {}

class Channel extends Model<ChannelAttributes, ChannelCreationAttributes> implements ChannelAttributes {
  public id!: string;
  public name!: string;
  public description!: string;
  public userId!: string;
  public folderId!: string | null;
  public contextId!: string | null;
  public qdrantCollectionName!: string | null;
  public knowledgeContextId!: string | null;
  public kind!: 'channel' | 'collection';
  public lastAccessedAt!: Date | null;
  public visibility!: 'private' | 'public';
  public channelType!: 'public' | 'owned';
  public config!: object;
  public status!: 'active' | 'inactive' | 'pending';
  public kernelStatus!: 'pending' | 'creating' | 'created' | 'failed';
  public kernelError!: string | null;
  public kernelCreatedAt!: Date | null;
  public kernelLastUpdated!: Date | null;
  public qdrantCollectionStatus!: 'pending' | 'creating' | 'created' | 'failed';
  public qdrantCollectionError!: string | null;
  public qdrantCollectionCreatedAt!: Date | null;
  public qdrantCollectionLastUpdated!: Date | null;
  public retryCount!: number;
  public lastVideoRefresh!: Date | null;
  public isRefreshing!: boolean;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    Channel.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
    Channel.belongsTo(models.Folder, {
      foreignKey: 'folderId',
      as: 'folder'
    });
    Channel.hasMany(models.Widget, {
      foreignKey: 'channelId',
      as: 'widgets'
    });
    Channel.hasMany(models.Video, {
      foreignKey: 'channelId',
      as: 'videos'
    });
    Channel.hasMany(models.ChatSession, {
      foreignKey: 'channelId',
      as: 'chatSessions'
    });
    // KC-16: the channel's knowledge-namespace registry row.
    Channel.belongsTo(models.KnowledgeContext, {
      foreignKey: 'knowledgeContextId',
      as: 'knowledgeContext'
    });
  }
}

Channel.init(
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
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id'
      },
      field: 'user_id'
    },
    folderId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'folders',
        key: 'id'
      },
      field: 'folder_id'
    },
    // Materialized knowledge-context identity (migration 013 / D-05).
    // RAW slug — never normalized here; only collection-NAME segments get normalized.
    contextId: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'context_id'
    },
    qdrantCollectionName: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'qdrant_collection_name'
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
    // Migration 015. VARCHAR(20) + CHECK, not a Postgres enum — see KnowledgeContext.origin.
    kind: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'channel',
      field: 'kind'
    },
    lastAccessedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_accessed_at'
    },
    // Migration 019. TEXT + CHECK, not a Postgres enum.
    visibility: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: 'private',
      field: 'visibility'
    },
    channelType: {
      type: DataTypes.ENUM('public', 'owned'),
      allowNull: false,
      defaultValue: 'public',
      field: 'channel_type'
    },
    config: {
      type: DataTypes.JSONB,
      defaultValue: {},
    },
    status: {
      type: DataTypes.ENUM('active', 'inactive', 'pending'),
      defaultValue: 'active',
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
    retryCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'retry_count'
    },
    lastVideoRefresh: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_video_refresh'
    },
    isRefreshing: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'is_refreshing'
    },
  },
  {
    sequelize,
    modelName: 'Channel',
    tableName: 'channels',
    timestamps: true,
    underscored: true, // This tells Sequelize to use snake_case for all fields
  }
);

export default Channel;