import { Model, DataTypes, Optional, ModelStatic } from 'sequelize';
import sequelize from '../../config/db';

/**
 * TranscriptCache (migration 017, T2 — Transcription API).
 *
 * One shared transcript per public YouTube video and REQUESTED tier: the key is
 * (youtubeId, quality, language) (ruling R5): the REQUESTED tier and REQUESTED language,
 * fixed at claim time (ruling R7). `source` and `trackLanguage` are what the worker
 * actually produced ('captions' | 'whisper'; the caption track's language, e.g. 'en-us'
 * for an 'en' request), unknown until completion, so they are null while processing. `gcsPath` is the canonical copy
 * (transcript-cache/<ytId>/<quality>-<lang>.json), never the worker's per-message path.
 *
 * `quality`, `source` and `status` are VARCHAR + CHECK in the migration, NOT Postgres
 * enums — DataTypes.ENUM here would make Sequelize emit a CREATE TYPE on sync and diverge
 * from the real column (same rule as IngestJob). The unions are enforced in TS.
 */

export type TranscriptCacheQuality = 'standard' | 'whisper';
export type TranscriptCacheSource = 'captions' | 'whisper';
export type TranscriptCacheStatus = 'processing' | 'completed' | 'failed';

export interface TranscriptCacheAttributes {
  id: string;
  youtubeId: string;
  quality: TranscriptCacheQuality;
  language: string;
  trackLanguage: string | null;
  source: TranscriptCacheSource | null;
  status: TranscriptCacheStatus;
  gcsPath: string | null;
  durationSeconds: number | null;
  title: string | null;
  channelTitle: string | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

interface TranscriptCacheCreationAttributes
  extends Optional<
    TranscriptCacheAttributes,
    | 'id' | 'trackLanguage' | 'source' | 'status' | 'gcsPath' | 'durationSeconds' | 'title' | 'channelTitle' | 'error'
    | 'createdAt' | 'updatedAt' | 'completedAt'
  > {}

class TranscriptCache
  extends Model<TranscriptCacheAttributes, TranscriptCacheCreationAttributes>
  implements TranscriptCacheAttributes
{
  public id!: string;
  public youtubeId!: string;
  public quality!: TranscriptCacheQuality;
  public language!: string;
  public trackLanguage!: string | null;
  public source!: TranscriptCacheSource | null;
  public status!: TranscriptCacheStatus;
  public gcsPath!: string | null;
  public durationSeconds!: number | null;
  public title!: string | null;
  public channelTitle!: string | null;
  public error!: string | null;
  public createdAt!: Date;
  public updatedAt!: Date;
  public completedAt!: Date | null;

  static associate(models: Record<string, ModelStatic<Model>>) {
    TranscriptCache.hasMany(models.Video, {
      foreignKey: 'transcriptCacheId',
      as: 'videos'
    });
  }
}

TranscriptCache.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    youtubeId: {
      type: DataTypes.STRING(32),
      allowNull: false,
      field: 'youtube_id'
    },
    quality: {
      type: DataTypes.STRING(16),
      allowNull: false,
      field: 'quality'
    },
    language: {
      type: DataTypes.STRING(16),
      allowNull: false,
      field: 'language'
    },
    trackLanguage: {
      type: DataTypes.STRING(16),
      allowNull: true,
      field: 'track_language'
    },
    source: {
      type: DataTypes.STRING(16),
      allowNull: true,
      field: 'source'
    },
    status: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: 'processing',
      field: 'status'
    },
    gcsPath: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'gcs_path'
    },
    durationSeconds: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'duration_seconds'
    },
    title: {
      type: DataTypes.STRING(512),
      allowNull: true,
      field: 'title'
    },
    channelTitle: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'channel_title'
    },
    error: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'error'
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
    completedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'completed_at'
    },
  },
  {
    sequelize,
    modelName: 'TranscriptCache',
    tableName: 'transcript_cache',
    timestamps: true,
    underscored: true,
  }
);

export default TranscriptCache;
