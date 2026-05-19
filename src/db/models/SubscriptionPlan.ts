import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

interface SubscriptionPlanAttributes {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  tokensIncluded: number;
  widgetsIncluded: number;
  stripePriceId: string | null;
  features: string[];
  isActive: boolean;
  sortOrder: number;
  productSurface: 'creator' | 'studio' | null;
  createdAt: Date;
  updatedAt: Date;
}

interface SubscriptionPlanCreationAttributes extends Optional<SubscriptionPlanAttributes, 'id' | 'createdAt' | 'updatedAt' | 'stripePriceId' | 'isActive' | 'description' | 'features' | 'sortOrder' | 'widgetsIncluded' | 'productSurface'> {}

class SubscriptionPlan extends Model<SubscriptionPlanAttributes, SubscriptionPlanCreationAttributes> implements SubscriptionPlanAttributes {
  public id!: string;
  public name!: string;
  public description!: string | null;
  public priceCents!: number;
  public tokensIncluded!: number;
  public widgetsIncluded!: number;
  public stripePriceId!: string | null;
  public features!: string[];
  public isActive!: boolean;
  public sortOrder!: number;
  public productSurface!: 'creator' | 'studio' | null;
  public createdAt!: Date;
  public updatedAt!: Date;
}

SubscriptionPlan.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    priceCents: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: 'price_cents'
    },
    tokensIncluded: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: 'tokens_included'
    },
    widgetsIncluded: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 3,
      field: 'widgets_included'
    },
    stripePriceId: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'stripe_price_id'
    },
    features: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
      field: 'is_active'
    },
    sortOrder: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'sort_order'
    },
    productSurface: {
      type: DataTypes.ENUM('creator', 'studio'),
      allowNull: true,
      defaultValue: null,
      field: 'product_surface'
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
    modelName: 'SubscriptionPlan',
    tableName: 'subscription_plans',
    timestamps: true,
    underscored: true,
  }
);

export default SubscriptionPlan;