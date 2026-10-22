import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export type TransactionType = 'purchase' | 'consumption' | 'refund' | 'trial_grant' | 'adjustment' | 'adjustment_shortfall' | 'subscription_grant' | 'subscription_renewal' | 'ingest' | 'x402_credit'
  // Migration 020 (Issue #34)
  | 'signup_credit' | 'topup' | 'chat_fee' | 'widget_fee' | 'balance_conversion';

interface TokenTransactionAttributes {
  id: string;
  userId: string;
  transactionType: TransactionType;
  /** Legacy token count; NULL on rows written after migration 020. */
  tokens: number | null;
  /** Signed USD micros: credits positive, debits negative (migration 020). */
  amountUsdMicros: number | null;
  description: string | null;
  chatSessionId: string | null;
  stripeChargeId: string | null;
  modelId: string | null;
  actualTokensUsed: number | null;
  multiplierApplied: number | null;
  apiKeyId: string | null;
  ingestJobId: string | null;
  x402PaymentId: string | null;
  widgetId: string | null;
  stripeCheckoutSessionId: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
}

interface TokenTransactionCreationAttributes extends Optional<TokenTransactionAttributes, 'id' | 'createdAt' | 'description' | 'chatSessionId' | 'stripeChargeId' | 'modelId' | 'actualTokensUsed' | 'multiplierApplied' | 'apiKeyId' | 'ingestJobId' | 'x402PaymentId' | 'tokens' | 'amountUsdMicros' | 'widgetId' | 'stripeCheckoutSessionId' | 'idempotencyKey'> {}

class TokenTransaction extends Model<TokenTransactionAttributes, TokenTransactionCreationAttributes> implements TokenTransactionAttributes {
  public id!: string;
  public userId!: string;
  public transactionType!: TransactionType;
  public tokens!: number | null;
  public amountUsdMicros!: number | null;
  public description!: string | null;
  public chatSessionId!: string | null;
  public stripeChargeId!: string | null;
  public modelId!: string | null;
  public actualTokensUsed!: number | null;
  public multiplierApplied!: number | null;
  public apiKeyId!: string | null;
  public ingestJobId!: string | null;
  public x402PaymentId!: string | null;
  public widgetId!: string | null;
  public stripeCheckoutSessionId!: string | null;
  public idempotencyKey!: string | null;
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
      type: DataTypes.ENUM('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment', 'adjustment_shortfall', 'subscription_grant', 'subscription_renewal', 'ingest', 'x402_credit', 'signup_credit', 'topup', 'chat_fee', 'widget_fee', 'balance_conversion'),
      allowNull: false,
      field: 'transaction_type'
    },
    tokens: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // Migration 020: BIGINT comes back from pg as a string; read it as a number.
    amountUsdMicros: {
      type: DataTypes.BIGINT,
      allowNull: true,
      field: 'amount_usd_micros',
      get(this: TokenTransaction): number | null {
        const value = this.getDataValue('amountUsdMicros');
        return value === null || value === undefined ? null : Number(value);
      }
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
    // Migration 016: the ingest job an 'ingest' debit (or its refund) belongs to.
    ingestJobId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'ingest_job_id',
      references: {
        model: 'ingest_jobs',
        key: 'id'
      }
    },
    // Migration 018: the x402 payment an 'x402_credit' belongs to.
    x402PaymentId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'x402_payment_id',
      references: {
        model: 'x402_payments',
        key: 'id'
      }
    },
    // Migration 020: the widget a widget_fee is for (P3), the Checkout session a topup credits
    // (P2), and the per-answer key that makes a chat_fee idempotent (R5).
    widgetId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'widget_id'
    },
    stripeCheckoutSessionId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'stripe_checkout_session_id'
    },
    idempotencyKey: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'idempotency_key'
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