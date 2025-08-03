import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

interface SubscriptionPlanAttributes {
  id: string;
  name: string;
  priceCents: number;
  tokensIncluded: number;
  stripePriceId: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface SubscriptionPlanCreationAttributes extends Optional<SubscriptionPlanAttributes, 'id' | 'createdAt' | 'updatedAt' | 'stripePriceId' | 'isActive'> {}

class SubscriptionPlan extends Model<SubscriptionPlanAttributes, SubscriptionPlanCreationAttributes> implements SubscriptionPlanAttributes {
  public id!: string;
  public name!: string;
  public priceCents!: number;
  public tokensIncluded!: number;
  public stripePriceId!: string | null;
  public isActive!: boolean;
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
    stripePriceId: {
      type: DataTypes.STRING,
      allowNull: true,
      field: 'stripe_price_id'
    },
    isActive: {
      type: DataTypes.BOOLEAN,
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
    modelName: 'SubscriptionPlan',
    tableName: 'subscription_plans',
    timestamps: true,
    underscored: true,
  }
);

export default SubscriptionPlan;