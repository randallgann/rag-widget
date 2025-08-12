import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

interface PaymentIntentAttributes {
  id: string;
  userId: string;
  stripePaymentIntentId: string;
  amountCents: number;
  tokensToCredit: number;
  status: string;
  metadata: object;
  createdAt: Date;
  completedAt: Date | null;
}

interface PaymentIntentCreationAttributes extends Optional<PaymentIntentAttributes, 'id' | 'createdAt' | 'completedAt' | 'metadata' | 'status'> {}

class PaymentIntent extends Model<PaymentIntentAttributes, PaymentIntentCreationAttributes> implements PaymentIntentAttributes {
  public id!: string;
  public userId!: string;
  public stripePaymentIntentId!: string;
  public amountCents!: number;
  public tokensToCredit!: number;
  public status!: string;
  public metadata!: object;
  public createdAt!: Date;
  public completedAt!: Date | null;

  // Define associations
  static associate(models: any) {
    PaymentIntent.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
  }
}

PaymentIntent.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'user_id',
      references: {
        model: 'users',
        key: 'id'
      }
    },
    stripePaymentIntentId: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
      field: 'stripe_payment_intent_id'
    },
    amountCents: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: 'amount_cents'
    },
    tokensToCredit: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: 'tokens_to_credit'
    },
    status: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'created'
    },
    metadata: {
      type: DataTypes.JSONB,
      defaultValue: {}
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at'
    },
    completedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'completed_at'
    },
  },
  {
    sequelize,
    modelName: 'PaymentIntent',
    tableName: 'payment_intents',
    timestamps: false, // Managing timestamps manually
    underscored: true,
  }
);

export default PaymentIntent;