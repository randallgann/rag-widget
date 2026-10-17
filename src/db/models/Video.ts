import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import Channel from './Channel';

import { ChannelAttributes } from './Channel';

export interface VideoAttributes {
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
  publishedAt?: Date;
  privacyStatus?: 'public' | 'unlisted' | 'private' | null;
  selectedForProcessing?: boolean;
  processingProgress?: number;
  processingError?: string | null;
  processingStage?: string | null;
  processingLastUpdated?: Date | null;
  status: 'active' | 'inactive' | 'pending';
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  folderId?: string | null;
  tags?: string[];
  // Transcription API provenance (migration 015, T1). All nullable.
  /** FK to transcript_cache since migration 017 (ON DELETE SET NULL). */
  transcriptCacheId?: string | null;
  ingestJobId?: string | null;
  sourceYoutubeChannelId?: string | null;
  sourceYoutubeChannelTitle?: string | null;
  language?: string | null;
  transcriptSource?: 'captions' | 'whisper' | null;
  createdAt: Date;
  updatedAt: Date;
  // Optional virtual association properties
  channel?: ChannelAttributes;
}

// These are all the attributes that can be null/undefined when creating a new instance
export interface VideoCreationAttributes extends Optional<VideoAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'title' | 'description' | 'thumbnailUrl' |
  'duration' | 'durationSeconds' | 'viewCount' | 'likeCount' | 'publishedAt' | 'privacyStatus' |
  'selectedForProcessing' | 'processingProgress' | 'processingError' | 'processingStage' |
  'processingLastUpdated' | 'folderId' | 'tags' | 'transcriptCacheId' | 'ingestJobId' |
  'sourceYoutubeChannelId' | 'sourceYoutubeChannelTitle' | 'language' | 'transcriptSource'> {}

class Video extends Model<VideoAttributes, VideoCreationAttributes> implements VideoAttributes {
  public id!: string;
  public youtubeId!: string;
  public title!: string;
  public description!: string;
  public channelId!: string;
  public thumbnailUrl!: string;
  public duration!: string;
  public durationSeconds!: number;
  public viewCount!: number;
  public likeCount!: number;
  public publishedAt!: Date;
  public privacyStatus!: 'public' | 'unlisted' | 'private' | null;
  public selectedForProcessing!: boolean;
  public processingProgress!: number;
  public processingError!: string | null;
  public processingStage!: string;
  public processingLastUpdated!: Date;
  public status!: 'active' | 'inactive' | 'pending';
  public processingStatus!: 'pending' | 'processing' | 'completed' | 'failed';
  public folderId!: string | null;
  public tags!: string[];
  public transcriptCacheId!: string | null;
  public ingestJobId!: string | null;
  public sourceYoutubeChannelId!: string | null;
  public sourceYoutubeChannelTitle!: string | null;
  public language!: string | null;
  public transcriptSource!: 'captions' | 'whisper' | null;
  public createdAt!: Date;
  public updatedAt!: Date;
  
  // Virtual association properties
  public readonly channel?: Channel;

  // Define associations
  static associate(models: any) {
    Video.belongsTo(models.Channel, { 
      foreignKey: 'channelId',
      as: 'channel'
    });
    Video.belongsTo(models.Folder, { 
      foreignKey: 'folderId',
      as: 'folder'
    });
    Video.hasMany(models.Transcript, { 
      foreignKey: 'videoId',
      as: 'transcripts'
    });
    Video.belongsTo(models.IngestJob, {
      foreignKey: 'ingestJobId',
      as: 'ingestJob'
    });
    Video.belongsTo(models.TranscriptCache, {
      foreignKey: 'transcriptCacheId',
      as: 'transcriptCache'
    });
  }
}

Video.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    youtubeId: {
      type: DataTypes.STRING,
      allowNull: false,
      field: 'youtube_id'
    },
    title: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    channelId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'channels',
        key: 'id'
      },
      field: 'channel_id'
    },
    thumbnailUrl: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'thumbnail_url'
    },
    duration: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    durationSeconds: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'duration_seconds'
    },
    viewCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'view_count'
    },
    likeCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'like_count'
    },
    publishedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'published_at'
    },
    privacyStatus: {
      type: DataTypes.ENUM('public', 'unlisted', 'private'),
      allowNull: true,
      field: 'privacy_status'
    },
    selectedForProcessing: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
      field: 'selected_for_processing'
    },
    processingProgress: {
      type: DataTypes.FLOAT,
      defaultValue: 0,
      field: 'processing_progress'
    },
    processingError: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'processing_error'
    },
    processingStage: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'processing_stage'
    },
    processingLastUpdated: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'processing_last_updated'
    },
    status: {
      type: DataTypes.ENUM('active', 'inactive', 'pending'),
      defaultValue: 'active',
    },
    processingStatus: {
      type: DataTypes.ENUM('pending', 'processing', 'completed', 'failed'),
      defaultValue: 'pending',
      field: 'processing_status'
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
    tags: {
      type: DataTypes.ARRAY(DataTypes.TEXT),
      defaultValue: [],
    },
    transcriptCacheId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'transcript_cache',
        key: 'id'
      },
      field: 'transcript_cache_id'
    },
    ingestJobId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'ingest_jobs',
        key: 'id'
      },
      field: 'ingest_job_id'
    },
    sourceYoutubeChannelId: {
      type: DataTypes.STRING(64),
      allowNull: true,
      field: 'source_youtube_channel_id'
    },
    sourceYoutubeChannelTitle: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'source_youtube_channel_title'
    },
    language: {
      type: DataTypes.STRING(16),
      allowNull: true,
      field: 'language'
    },
    // VARCHAR(16) + CHECK in migration 015, not a Postgres enum.
    transcriptSource: {
      type: DataTypes.STRING(16),
      allowNull: true,
      field: 'transcript_source'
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
    modelName: 'Video',
    tableName: 'videos',
    timestamps: true,
    underscored: true, // This tells Sequelize to use snake_case for all fields
    indexes: [
      // MUST be first — Sequelize 6 uses the first unique composite as the bulkCreate conflict target (MULTI-02)
      {
        unique: true,
        name: 'videos_channel_youtube_unique',
        fields: ['channel_id', 'youtube_id']
      },
      // Composite index for pagination queries (channel + published date)
      {
        name: 'idx_videos_channel_published',
        fields: ['channel_id', 'published_at']
      },
      // Composite index for stats aggregation (channel + processing status)
      {
        name: 'idx_videos_channel_status',
        fields: ['channel_id', 'processing_status']
      },
      // Index for search functionality (channel + title)
      {
        name: 'idx_videos_channel_title',
        fields: ['channel_id', 'title']
      }
    ]
  }
);

export default Video;