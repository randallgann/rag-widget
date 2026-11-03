import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

/**
 * CollectionQueryEvent (migration 019, TC1).
 *
 * One row per public-collection query that reaches the query service: who asked (a key's
 * account, an x402 payer, or an anonymous keyless caller), whether it was free or paid,
 * and the fee. Private collections write nothing. ipHash is the sha256 hex of the client
 * IP: pseudonymous, not anonymous. v1 code imports this model lazily (await import).
 *
 * Migration 022 (#51): `source` ('v1' default | 'web', the public search page) and the 'refused'
 * outcome (a web search refused for the visitor's allowance). The /v1 writers never name `source`
 * (recordPublicQueryEvent leaves it out of the insert), so they work with or without 022.
 */

export type CollectionQueryCallerKind = 'key' | 'payer' | 'anon';
export type CollectionQueryOutcome = 'free' | 'paid' | 'uncharged' | 'failed' | 'refused';
export type CollectionQuerySource = 'v1' | 'web';

export interface CollectionQueryEventAttributes {
  id: string;
  collectionId: string;
  callerKind: CollectionQueryCallerKind;
  userId: string | null;
  apiKeyId: string | null;
  payerAddress: string | null;
  ipHash: string | null;
  outcome: CollectionQueryOutcome;
  feeUsdMicros: number;
  x402PaymentId: string | null;
  source: CollectionQuerySource;
  createdAt: Date;
}

interface CollectionQueryEventCreationAttributes
  extends Optional<CollectionQueryEventAttributes,
    'id' | 'createdAt' | 'userId' | 'apiKeyId' | 'payerAddress' | 'ipHash' | 'feeUsdMicros' | 'x402PaymentId' | 'source'> {}

class CollectionQueryEvent
  extends Model<CollectionQueryEventAttributes, CollectionQueryEventCreationAttributes>
  implements CollectionQueryEventAttributes
{
  public id!: string;
  public collectionId!: string;
  public callerKind!: CollectionQueryCallerKind;
  public userId!: string | null;
  public apiKeyId!: string | null;
  public payerAddress!: string | null;
  public ipHash!: string | null;
  public outcome!: CollectionQueryOutcome;
  public feeUsdMicros!: number;
  public x402PaymentId!: string | null;
  public source!: CollectionQuerySource;
  public createdAt!: Date;
}

CollectionQueryEvent.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    collectionId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'collection_id'
    },
    callerKind: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'caller_kind'
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'user_id'
    },
    apiKeyId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'api_key_id'
    },
    payerAddress: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'payer_address'
    },
    ipHash: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'ip_hash'
    },
    outcome: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'outcome'
    },
    feeUsdMicros: {
      // BIGINT comes back from pg as a string; the app only writes it.
      type: DataTypes.BIGINT,
      allowNull: false,
      defaultValue: 0,
      field: 'fee_usd_micros'
    },
    x402PaymentId: {
      type: DataTypes.UUID,
      allowNull: true,
      field: 'x402_payment_id'
    },
    source: {
      // Migration 022; the database default is 'v1'. No model default, so an insert that leaves it
      // out (every /v1 writer) does not name the column at all.
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'source'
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
    modelName: 'CollectionQueryEvent',
    tableName: 'collection_query_events',
    timestamps: false, // created_at is set by the default; there is no updated_at
    underscored: true,
  }
);

export default CollectionQueryEvent;
