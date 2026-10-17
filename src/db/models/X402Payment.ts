import { Model, DataTypes, Optional, ModelStatic } from 'sequelize';
import sequelize from '../../config/db';

/**
 * X402Payment (migration 018, T3 — x402 rail).
 *
 * One row per x402 payment. (network, nonce) is UNIQUE and is the idempotency key: a
 * replayed signature finds its row. `status` is VARCHAR + CHECK in the migration, NOT a
 * Postgres enum (same rule as IngestJob):
 *   verified  the facilitator verified the signature; nothing has moved yet
 *   settled   the facilitator settled it on chain (tx_hash set)
 *   credited  the settled amount was credited to the payer's shadow wallet
 *   failed    verify or settle refused; nothing moved
 *   unknown   settle outcome not confirmed (ruling R8); reconciled by hand
 *
 * `amountAtomic` is the asset's smallest unit (USDC: 6 decimals). NUMERIC comes back from
 * pg as a string, so it is typed as one; never do float arithmetic on it.
 */

export type X402PaymentStatus = 'verified' | 'settled' | 'failed' | 'credited' | 'unknown';

export interface X402PaymentAttributes {
  id: string;
  payerUserId: string;
  network: string;
  payerAddress: string;
  asset: string;
  amountAtomic: string;
  payTo: string;
  resource: string;
  quoteId: string | null;
  ingestJobId: string | null;
  scheme: string;
  status: X402PaymentStatus;
  txHash: string | null;
  nonce: string;
  rawRequirements: Record<string, unknown>;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  settledAt: Date | null;
}

interface X402PaymentCreationAttributes
  extends Optional<
    X402PaymentAttributes,
    'id' | 'quoteId' | 'ingestJobId' | 'scheme' | 'txHash' | 'error' | 'createdAt' | 'updatedAt' | 'settledAt'
  > {}

class X402Payment
  extends Model<X402PaymentAttributes, X402PaymentCreationAttributes>
  implements X402PaymentAttributes
{
  public id!: string;
  public payerUserId!: string;
  public network!: string;
  public payerAddress!: string;
  public asset!: string;
  public amountAtomic!: string;
  public payTo!: string;
  public resource!: string;
  public quoteId!: string | null;
  public ingestJobId!: string | null;
  public scheme!: string;
  public status!: X402PaymentStatus;
  public txHash!: string | null;
  public nonce!: string;
  public rawRequirements!: Record<string, unknown>;
  public error!: string | null;
  public createdAt!: Date;
  public updatedAt!: Date;
  public settledAt!: Date | null;

  static associate(models: Record<string, ModelStatic<Model>>) {
    X402Payment.belongsTo(models.User, {
      foreignKey: 'payerUserId',
      as: 'payer'
    });
    X402Payment.belongsTo(models.IngestJob, {
      foreignKey: 'ingestJobId',
      as: 'ingestJob'
    });
  }
}

X402Payment.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    payerUserId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'payer_user_id'
    },
    network: {
      type: DataTypes.STRING(32),
      allowNull: false,
      field: 'network'
    },
    payerAddress: {
      type: DataTypes.STRING(42),
      allowNull: false,
      field: 'payer_address'
    },
    asset: {
      type: DataTypes.STRING(42),
      allowNull: false,
      field: 'asset'
    },
    amountAtomic: {
      type: DataTypes.DECIMAL(38, 0),
      allowNull: false,
      field: 'amount_atomic'
    },
    payTo: {
      type: DataTypes.STRING(42),
      allowNull: false,
      field: 'pay_to'
    },
    resource: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'resource'
    },
    quoteId: {
      type: DataTypes.STRING(64),
      allowNull: true,
      field: 'quote_id'
    },
    ingestJobId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'ingest_job_id'
    },
    scheme: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: 'exact',
      field: 'scheme'
    },
    status: {
      type: DataTypes.STRING(16),
      allowNull: false,
      field: 'status'
    },
    txHash: {
      type: DataTypes.STRING(66),
      allowNull: true,
      field: 'tx_hash'
    },
    nonce: {
      type: DataTypes.STRING(66),
      allowNull: false,
      field: 'nonce'
    },
    rawRequirements: {
      type: DataTypes.JSONB,
      allowNull: false,
      field: 'raw_requirements'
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
    settledAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'settled_at'
    },
  },
  {
    sequelize,
    modelName: 'X402Payment',
    tableName: 'x402_payments',
    timestamps: true,
    underscored: true,
  }
);

export default X402Payment;
