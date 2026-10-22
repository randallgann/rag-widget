import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export type ProgrammaticApiKeyScope = 'query' | 'read' | 'write';

export interface ProgrammaticApiKeyAttributes {
  id: string;
  userId: string;
  name: string;
  keyId: string;
  secretHash: string;
  keyPrefix: string;
  scopes: ProgrammaticApiKeyScope[];
  allChannels: boolean;
  /** Per-key spend cap for the billing period in USD micros; null = no cap (migration 020). */
  budgetUsdMicrosPeriod: number | null;
  rateLimitPerMinute: number;
  isActive: boolean;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ProgrammaticApiKeyCreationAttributes extends Optional<ProgrammaticApiKeyAttributes,
  'id' | 'name' | 'scopes' | 'allChannels' | 'budgetUsdMicrosPeriod' | 'rateLimitPerMinute' |
  'isActive' | 'expiresAt' | 'lastUsedAt' | 'createdAt' | 'updatedAt'
> {}

class ProgrammaticApiKey extends Model<ProgrammaticApiKeyAttributes, ProgrammaticApiKeyCreationAttributes>
  implements ProgrammaticApiKeyAttributes {
  public id!: string;
  public userId!: string;
  public name!: string;
  public keyId!: string;
  public secretHash!: string;
  public keyPrefix!: string;
  public scopes!: ProgrammaticApiKeyScope[];
  public allChannels!: boolean;
  public budgetUsdMicrosPeriod!: number | null;
  public rateLimitPerMinute!: number;
  public isActive!: boolean;
  public expiresAt!: Date | null;
  public lastUsedAt!: Date | null;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    ProgrammaticApiKey.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
    ProgrammaticApiKey.belongsToMany(models.Channel, {
      through: models.ApiKeyChannel,
      foreignKey: 'apiKeyId',
      otherKey: 'channelId',
      as: 'channels'
    });
    ProgrammaticApiKey.hasMany(models.ProgrammaticApiKeyAudit, {
      foreignKey: 'apiKeyId',
      as: 'auditEntries'
    });
  }
}

ProgrammaticApiKey.init(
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
    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
      defaultValue: 'default',
    },
    keyId: {
      type: DataTypes.STRING(32),
      allowNull: false,
      unique: true,
      field: 'key_id'
    },
    secretHash: {
      type: DataTypes.STRING(64),
      allowNull: false,
      field: 'secret_hash'
    },
    keyPrefix: {
      type: DataTypes.STRING(64),
      allowNull: false,
      field: 'key_prefix'
    },
    scopes: {
      type: DataTypes.ARRAY(DataTypes.TEXT),
      allowNull: false,
      defaultValue: ['query', 'read'],
    },
    allChannels: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'all_channels'
    },
    // Migration 020: replaces token_budget_period (still in the table, no longer read).
    // BIGINT comes back from pg as a string; read it as a number.
    budgetUsdMicrosPeriod: {
      type: DataTypes.BIGINT,
      allowNull: true,
      field: 'budget_usd_micros_period',
      get(this: ProgrammaticApiKey): number | null {
        const value = this.getDataValue('budgetUsdMicrosPeriod');
        return value === null || value === undefined ? null : Number(value);
      }
    },
    rateLimitPerMinute: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 60,
      field: 'rate_limit_per_minute'
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
      field: 'is_active'
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'expires_at'
    },
    lastUsedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_used_at'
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
    modelName: 'ProgrammaticApiKey',
    tableName: 'programmatic_api_keys',
    timestamps: true,
    underscored: true,
  }
);

export default ProgrammaticApiKey;
