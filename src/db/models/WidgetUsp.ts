import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export type UspStatus = 'active' | 'generating' | 'failed' | 'archived';

export interface UspGenerationMetadata {
  sourceDocCount?: number;
  marketDataSource?: string;
  llmModel?: string;
  generationDurationMs?: number;
  promptVersion?: string;
  error?: string;
}

export interface WidgetUspAttributes {
  id: string;
  widgetId: string;
  uspText: string;
  status: UspStatus;
  displayCount: number;
  version: number;
  generatedAt: Date;
  expiresAt: Date | null;
  generationMetadata: UspGenerationMetadata;
  createdAt: Date;
  updatedAt: Date;
}

// Attributes that can be null/undefined when creating a new instance
interface WidgetUspCreationAttributes extends Optional<WidgetUspAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'status' | 'displayCount' | 'version' |
  'generatedAt' | 'expiresAt' | 'generationMetadata'
> {}

class WidgetUsp extends Model<WidgetUspAttributes, WidgetUspCreationAttributes> implements WidgetUspAttributes {
  public id!: string;
  public widgetId!: string;
  public uspText!: string;
  public status!: UspStatus;
  public displayCount!: number;
  public version!: number;
  public generatedAt!: Date;
  public expiresAt!: Date | null;
  public generationMetadata!: UspGenerationMetadata;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    WidgetUsp.belongsTo(models.Widget, {
      foreignKey: 'widgetId',
      as: 'widget'
    });
  }
}

WidgetUsp.init(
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
    uspText: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'usp_text'
    },
    status: {
      type: DataTypes.STRING(20),
      defaultValue: 'active',
      validate: {
        isIn: [['active', 'generating', 'failed', 'archived']]
      },
    },
    displayCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'display_count'
    },
    version: {
      type: DataTypes.INTEGER,
      defaultValue: 1,
    },
    generatedAt: {
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
      field: 'generated_at'
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'expires_at'
    },
    generationMetadata: {
      type: DataTypes.JSONB,
      defaultValue: {},
      field: 'generation_metadata'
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
    modelName: 'WidgetUsp',
    tableName: 'widget_usps',
    timestamps: true,
    underscored: true,
  }
);

export default WidgetUsp;
