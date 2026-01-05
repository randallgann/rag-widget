import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import User from './User';
import Widget from './Widget';

export interface UrlSourceAttributes {
  id: string;
  widgetId: string;
  userId: string;
  url: string;
  normalizedUrl: string;
  title?: string | null;
  description?: string | null;
  // Processing
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  processingProgress: number;
  processingStage?: string | null;
  processingError?: string | null;
  processingStartedAt?: Date | null;
  processingCompletedAt?: Date | null;
  processingLastUpdated?: Date | null;
  // Crawl metadata
  contentHash?: string | null;
  pageCount: number;
  chunkCount: number;
  characterCount: number;
  lastCrawledAt?: Date | null;
  crawlDepth: number;
  // Timestamps
  createdAt: Date;
  updatedAt: Date;
}

export interface UrlSourceCreationAttributes extends Optional<UrlSourceAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'title' | 'description' |
  'processingStatus' | 'processingProgress' | 'processingStage' |
  'processingError' | 'processingStartedAt' | 'processingCompletedAt' |
  'processingLastUpdated' | 'contentHash' | 'pageCount' | 'chunkCount' |
  'characterCount' | 'lastCrawledAt' | 'crawlDepth'
> {}

class UrlSource extends Model<UrlSourceAttributes, UrlSourceCreationAttributes> implements UrlSourceAttributes {
  public id!: string;
  public widgetId!: string;
  public userId!: string;
  public url!: string;
  public normalizedUrl!: string;
  public title!: string | null;
  public description!: string | null;
  public processingStatus!: 'pending' | 'processing' | 'completed' | 'failed';
  public processingProgress!: number;
  public processingStage!: string | null;
  public processingError!: string | null;
  public processingStartedAt!: Date | null;
  public processingCompletedAt!: Date | null;
  public processingLastUpdated!: Date | null;
  public contentHash!: string | null;
  public pageCount!: number;
  public chunkCount!: number;
  public characterCount!: number;
  public lastCrawledAt!: Date | null;
  public crawlDepth!: number;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Virtual association properties
  public readonly user?: User;
  public readonly widget?: Widget;

  // Define associations
  static associate(models: any) {
    UrlSource.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
    UrlSource.belongsTo(models.Widget, {
      foreignKey: 'widgetId',
      as: 'widget'
    });
  }
}

UrlSource.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    widgetId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'widgets',
        key: 'id'
      },
      field: 'widget_id'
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
    url: {
      type: DataTypes.STRING(2048),
      allowNull: false,
    },
    normalizedUrl: {
      type: DataTypes.STRING(2048),
      allowNull: false,
      field: 'normalized_url'
    },
    title: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    processingStatus: {
      type: DataTypes.ENUM('pending', 'processing', 'completed', 'failed'),
      defaultValue: 'pending',
      field: 'processing_status'
    },
    processingProgress: {
      type: DataTypes.FLOAT,
      defaultValue: 0,
      field: 'processing_progress'
    },
    processingStage: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'processing_stage'
    },
    processingError: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'processing_error'
    },
    processingStartedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'processing_started_at'
    },
    processingCompletedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'processing_completed_at'
    },
    processingLastUpdated: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'processing_last_updated'
    },
    contentHash: {
      type: DataTypes.STRING(64),
      allowNull: true,
      field: 'content_hash'
    },
    pageCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'page_count'
    },
    chunkCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'chunk_count'
    },
    characterCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'character_count'
    },
    lastCrawledAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_crawled_at'
    },
    crawlDepth: {
      type: DataTypes.INTEGER,
      defaultValue: 1,
      field: 'crawl_depth'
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
    modelName: 'UrlSource',
    tableName: 'url_sources',
    timestamps: true,
    underscored: true,
  }
);

export default UrlSource;
