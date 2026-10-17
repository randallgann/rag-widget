import { Model, DataTypes, Optional, ModelStatic } from 'sequelize';
import sequelize from '../../config/db';

/**
 * IngestJob (migration 015, T1 — Transcription API).
 *
 * One row per ingest request (POST /v1/transcribe or /v1/collections/{id}/sources).
 * `channelId` is the target COLLECTION: a channels row with kind = 'collection'.
 * Money columns are integer USD micros (`*UsdMicros`); BIGINT comes back from pg as a
 * string, so read them with Number() before arithmetic.
 *
 * `status` and `quality` are VARCHAR + CHECK in the migration, NOT Postgres enums —
 * DataTypes.ENUM here would make Sequelize emit a CREATE TYPE on sync and diverge from
 * the real column (same rule as KnowledgeContext.origin). The unions are enforced in TS.
 */

export type IngestJobStatus = 'expanding' | 'queued' | 'processing' | 'completed' | 'partial' | 'failed';
export type IngestQuality = 'standard' | 'whisper';

export interface IngestRejection {
  videoId: string;
  reason: string;
}

export interface IngestJobAttributes {
  id: string;
  userId: string;
  channelId: string;
  status: IngestJobStatus;
  quality: IngestQuality;
  language: string | null;
  videosRequested: number;
  videosAccepted: number;
  videosRejected: number;
  videosCompleted: number;
  videosFailed: number;
  billedMinutes: number;
  priceUsdMicros: number;
  creditedUsdMicros: number;
  apiKeyId: string | null;
  /** x402_payments.id (FK added in 018); null for API-key jobs. */
  x402PaymentId: string | null;
  quoteId: string | null;
  idempotencyKey: string | null;
  rejected: IngestRejection[];
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

interface IngestJobCreationAttributes
  extends Optional<
    IngestJobAttributes,
    | 'id' | 'quality' | 'language'
    | 'videosRequested' | 'videosAccepted' | 'videosRejected' | 'videosCompleted' | 'videosFailed'
    | 'billedMinutes' | 'priceUsdMicros' | 'creditedUsdMicros'
    | 'apiKeyId' | 'x402PaymentId' | 'quoteId' | 'idempotencyKey' | 'rejected' | 'error'
    | 'createdAt' | 'updatedAt' | 'completedAt'
  > {}

class IngestJob
  extends Model<IngestJobAttributes, IngestJobCreationAttributes>
  implements IngestJobAttributes
{
  public id!: string;
  public userId!: string;
  public channelId!: string;
  public status!: IngestJobStatus;
  public quality!: IngestQuality;
  public language!: string | null;
  public videosRequested!: number;
  public videosAccepted!: number;
  public videosRejected!: number;
  public videosCompleted!: number;
  public videosFailed!: number;
  public billedMinutes!: number;
  public priceUsdMicros!: number;
  public creditedUsdMicros!: number;
  public apiKeyId!: string | null;
  public x402PaymentId!: string | null;
  public quoteId!: string | null;
  public idempotencyKey!: string | null;
  public rejected!: IngestRejection[];
  public error!: string | null;
  public createdAt!: Date;
  public updatedAt!: Date;
  public completedAt!: Date | null;

  static associate(models: Record<string, ModelStatic<Model>>) {
    IngestJob.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
    IngestJob.belongsTo(models.Channel, {
      foreignKey: 'channelId',
      as: 'collection'
    });
    IngestJob.belongsTo(models.ProgrammaticApiKey, {
      foreignKey: 'apiKeyId',
      as: 'apiKey'
    });
    IngestJob.hasMany(models.Video, {
      foreignKey: 'ingestJobId',
      as: 'videos'
    });
    IngestJob.belongsTo(models.X402Payment, {
      foreignKey: 'x402PaymentId',
      as: 'x402Payment'
    });
  }
}

IngestJob.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      field: 'user_id'
    },
    channelId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'channels', key: 'id' },
      field: 'channel_id'
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      field: 'status'
    },
    quality: {
      type: DataTypes.STRING(10),
      allowNull: false,
      defaultValue: 'standard',
      field: 'quality'
    },
    language: {
      type: DataTypes.STRING(16),
      allowNull: true,
      field: 'language'
    },
    videosRequested: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'videos_requested'
    },
    videosAccepted: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'videos_accepted'
    },
    videosRejected: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'videos_rejected'
    },
    videosCompleted: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'videos_completed'
    },
    videosFailed: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'videos_failed'
    },
    billedMinutes: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'billed_minutes'
    },
    priceUsdMicros: {
      type: DataTypes.BIGINT,
      allowNull: false,
      defaultValue: 0,
      field: 'price_usd_micros'
    },
    creditedUsdMicros: {
      type: DataTypes.BIGINT,
      allowNull: false,
      defaultValue: 0,
      field: 'credited_usd_micros'
    },
    apiKeyId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'programmatic_api_keys', key: 'id' },
      field: 'api_key_id'
    },
    x402PaymentId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'x402_payment_id'
    },
    quoteId: {
      type: DataTypes.STRING(64),
      allowNull: true,
      field: 'quote_id'
    },
    idempotencyKey: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'idempotency_key'
    },
    rejected: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
      field: 'rejected'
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
    modelName: 'IngestJob',
    tableName: 'ingest_jobs',
    timestamps: true,
    underscored: true,
  }
);

export default IngestJob;
