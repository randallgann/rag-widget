import { Model, DataTypes, Optional, ModelStatic } from 'sequelize';
import sequelize from '../../config/db';

/**
 * CollectionToken (migration 018, T3).
 *
 * A shareable read token (ct_...) for exactly one collection. Only sha256(token) as hex
 * is stored; the plaintext is returned once, at mint (collectionTokenService). Several
 * tokens may be live for one collection; a token is dead once `revokedAt` is set. The
 * rows cascade with their collection.
 */

export interface CollectionTokenAttributes {
  id: string;
  collectionId: string;
  tokenHash: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

interface CollectionTokenCreationAttributes
  extends Optional<CollectionTokenAttributes, 'id' | 'createdAt' | 'lastUsedAt' | 'revokedAt'> {}

class CollectionToken
  extends Model<CollectionTokenAttributes, CollectionTokenCreationAttributes>
  implements CollectionTokenAttributes
{
  public id!: string;
  public collectionId!: string;
  public tokenHash!: string;
  public createdAt!: Date;
  public lastUsedAt!: Date | null;
  public revokedAt!: Date | null;

  static associate(models: Record<string, ModelStatic<Model>>) {
    CollectionToken.belongsTo(models.Channel, {
      foreignKey: 'collectionId',
      as: 'collection'
    });
  }
}

CollectionToken.init(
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
    tokenHash: {
      type: DataTypes.CHAR(64),
      allowNull: false,
      unique: true,
      field: 'token_hash'
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at'
    },
    lastUsedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_used_at'
    },
    revokedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'revoked_at'
    },
  },
  {
    sequelize,
    modelName: 'CollectionToken',
    tableName: 'collection_tokens',
    timestamps: false, // created_at is set by the default; there is no updated_at
    underscored: true,
  }
);

export default CollectionToken;
