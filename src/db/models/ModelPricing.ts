import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

// Cost tier enum matching database
export type CostTier = 'low' | 'medium' | 'high';

interface ModelPricingAttributes {
  id: string;
  modelId: string;
  displayName: string | null;
  costTier: CostTier;
  tokenMultiplier: number;
  effectiveDate: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface ModelPricingCreationAttributes extends Optional<ModelPricingAttributes, 'id' | 'createdAt' | 'updatedAt' | 'displayName' | 'effectiveDate' | 'isActive'> {}

class ModelPricing extends Model<ModelPricingAttributes, ModelPricingCreationAttributes> implements ModelPricingAttributes {
  public id!: string;
  public modelId!: string;
  public displayName!: string | null;
  public costTier!: CostTier;
  public tokenMultiplier!: number;
  public effectiveDate!: Date;
  public isActive!: boolean;
  public createdAt!: Date;
  public updatedAt!: Date;
}

ModelPricing.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    modelId: {
      type: DataTypes.STRING(100),
      allowNull: false,
      unique: true,
      field: 'model_id'
    },
    displayName: {
      type: DataTypes.STRING(200),
      allowNull: true,
      field: 'display_name'
    },
    costTier: {
      type: DataTypes.ENUM('low', 'medium', 'high'),
      allowNull: false,
      defaultValue: 'medium',
      field: 'cost_tier'
    },
    tokenMultiplier: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
      field: 'token_multiplier',
      validate: {
        min: 1
      }
    },
    effectiveDate: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'effective_date'
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
      field: 'is_active'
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
    modelName: 'ModelPricing',
    tableName: 'model_pricing',
    timestamps: true,
    underscored: true,
  }
);

export default ModelPricing;
