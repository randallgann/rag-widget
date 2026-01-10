import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import {
  ContentSourceType,
  ContentProcessingStatus,
  ContentMetadata,
} from '../../types/contentSource';

export interface ContentSourceAttributes {
  id: string;
  widgetId: string;
  userId: string;
  sourceType: ContentSourceType;
  title: string;
  description: string | null;
  processingStatus: ContentProcessingStatus;
  processingProgress: number;
  processingStage: string | null;
  processingError: string | null;
  processingStartedAt: Date | null;
  processingCompletedAt: Date | null;
  processingLastUpdated: Date | null;
  vectorCount: number;
  lastProcessedAt: Date | null;
  metadata: ContentMetadata;
  status: 'active' | 'inactive' | 'pending';
  createdAt: Date;
  updatedAt: Date;
}

// Attributes that can be null/undefined when creating a new instance
interface ContentSourceCreationAttributes extends Optional<ContentSourceAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'description' | 'processingStatus' |
  'processingProgress' | 'processingStage' | 'processingError' |
  'processingStartedAt' | 'processingCompletedAt' | 'processingLastUpdated' |
  'vectorCount' | 'lastProcessedAt' | 'status'
> {}

class ContentSource extends Model<ContentSourceAttributes, ContentSourceCreationAttributes> implements ContentSourceAttributes {
  public id!: string;
  public widgetId!: string;
  public userId!: string;
  public sourceType!: ContentSourceType;
  public title!: string;
  public description!: string | null;
  public processingStatus!: ContentProcessingStatus;
  public processingProgress!: number;
  public processingStage!: string | null;
  public processingError!: string | null;
  public processingStartedAt!: Date | null;
  public processingCompletedAt!: Date | null;
  public processingLastUpdated!: Date | null;
  public vectorCount!: number;
  public lastProcessedAt!: Date | null;
  public metadata!: ContentMetadata;
  public status!: 'active' | 'inactive' | 'pending';
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    ContentSource.belongsTo(models.Widget, {
      foreignKey: 'widgetId',
      as: 'widget'
    });
    ContentSource.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
  }
}

ContentSource.init(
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
    sourceType: {
      type: DataTypes.ENUM('youtube', 'upload', 'url'),
      allowNull: false,
      field: 'source_type'
    },
    title: {
      type: DataTypes.STRING(500),
      allowNull: false,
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
      validate: {
        min: 0,
        max: 100
      },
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
    vectorCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'vector_count'
    },
    lastProcessedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_processed_at'
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: false,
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
  },
  {
    sequelize,
    modelName: 'ContentSource',
    tableName: 'content_sources',
    timestamps: true,
    underscored: true,
  }
);

export default ContentSource;
