import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

type TransactionType = 'purchase' | 'consumption' | 'refund' | 'trial_grant' | 'adjustment' | 'adjustment_shortfall' | 'subscription_grant' | 'subscription_renewal';

interface TokenTransactionAttributes {
  id: string;
  userId: string;
  transactionType: TransactionType;
  tokens: number;
  description: string | null;
  chatSessionId: string | null;
  stripeChargeId: string | null;
  modelId: string | null;
  actualTokensUsed: number | null;
  multiplierApplied: number | null;
  apiKeyId: string | null;
  createdAt: Date;
}

interface TokenTransactionCreationAttributes extends Optional<TokenTransactionAttributes, 'id' | 'createdAt' | 'description' | 'chatSessionId' | 'stripeChargeId' | 'modelId' | 'actualTokensUsed' | 'multiplierApplied' | 'apiKeyId'> {}

class TokenTransaction extends Model<TokenTransactionAttributes, TokenTransactionCreationAttributes> implements TokenTransactionAttributes {
  public id!: string;
  public userId!: string;
  public transactionType!: TransactionType;
  public tokens!: number;
  public description!: string | null;
  public chatSessionId!: string | null;
  public stripeChargeId!: string | null;
  public modelId!: string | null;
  public actualTokensUsed!: number | null;
  public multiplierApplied!: number | null;
  public apiKeyId!: string | null;
  public createdAt!: Date;

  // Define associations
  static associate(models: any) {
    TokenTransaction.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
    TokenTransaction.belongsTo(models.ChatSession, {
      foreignKey: 'chatSessionId',
      as: 'chatSession'
    });
  }
}

TokenTransaction.init(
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
    transactionType: {
      type: DataTypes.ENUM('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment', 'adjustment_shortfall', 'subscription_grant', 'subscription_renewal'),
      allowNull: false,
      field: 'transaction_type'
    },
    tokens: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    chatSessionId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'chat_session_id',
      references: {
        model: 'chat_sessions',
        key: 'id'
      }
    },
    stripeChargeId: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true,
      field: 'stripe_charge_id'
    },
    modelId: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'model_id'
    },
    actualTokensUsed: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'actual_tokens_used'
    },
    multiplierApplied: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'multiplier_applied'
    },
    apiKeyId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'api_key_id',
      references: {
        model: 'programmatic_api_keys',
        key: 'id'
      }
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at'
    },
  },
  {
    sequelize,
    modelName: 'TokenTransaction',
    tableName: 'token_transactions',
    timestamps: false, // Only using createdAt
    underscored: true,
  }
);

export default TokenTransaction;