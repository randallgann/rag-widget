import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import crypto from 'crypto';
import bcrypt from 'bcrypt';

const BCRYPT_SALT_ROUNDS = 12;

export interface ApiKeyAttributes {
  id: string;
  widgetId: string;
  userId: string;
  keyHash: string;
  keyPrefix: string;
  name: string;
  allowedDomains: string[];
  rateLimitPerMinute: number;
  tokenLimitDaily: number;
  isActive: boolean;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ApiKeyCreationAttributes extends Optional<ApiKeyAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'allowedDomains' | 'rateLimitPerMinute' |
  'tokenLimitDaily' | 'isActive' | 'lastUsedAt' | 'expiresAt'
> {}

class ApiKey extends Model<ApiKeyAttributes, ApiKeyCreationAttributes> implements ApiKeyAttributes {
  public id!: string;
  public widgetId!: string;
  public userId!: string;
  public keyHash!: string;
  public keyPrefix!: string;
  public name!: string;
  public allowedDomains!: string[];
  public rateLimitPerMinute!: number;
  public tokenLimitDaily!: number;
  public isActive!: boolean;
  public lastUsedAt!: Date | null;
  public expiresAt!: Date | null;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    ApiKey.belongsTo(models.Widget, {
      foreignKey: 'widgetId',
      as: 'widget'
    });
    ApiKey.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
  }

  /**
   * Generate a new API key with prefix
   * Returns: { key: string, keyHash: string, keyPrefix: string }
   * The full key is only returned once and should be shown to the user
   */
  static async generateKey(): Promise<{ key: string; keyHash: string; keyPrefix: string }> {
    // Generate 32 random bytes (256 bits) for the key
    const randomBytes = crypto.randomBytes(32);
    const keyBase = randomBytes.toString('base64url');

    // Create the full key with prefix for identification
    const key = `rw_live_${keyBase}`;

    // Create a prefix that can be shown in the UI (first 8 chars after prefix)
    const keyPrefix = `rw_live_${keyBase.substring(0, 8)}...`;

    // Hash the full key for storage
    const keyHash = await bcrypt.hash(key, BCRYPT_SALT_ROUNDS);

    return { key, keyHash, keyPrefix };
  }

  /**
   * Verify a plaintext key against a stored hash
   */
  static async verifyKey(plainKey: string, keyHash: string): Promise<boolean> {
    return bcrypt.compare(plainKey, keyHash);
  }

  /**
   * Update the lastUsedAt timestamp
   */
  async recordUsage(): Promise<void> {
    this.lastUsedAt = new Date();
    await this.save();
  }

  /**
   * Check if the API key is valid (active, not expired)
   */
  isValid(): boolean {
    if (!this.isActive) {
      return false;
    }

    if (this.expiresAt && new Date() > this.expiresAt) {
      return false;
    }

    return true;
  }

  /**
   * Check if a domain is allowed for this API key
   * Supports wildcard domains like *.example.com
   */
  isDomainAllowed(domain: string): boolean {
    if (!this.allowedDomains || this.allowedDomains.length === 0) {
      // No domain restrictions - allow all
      return true;
    }

    const normalizedDomain = domain.toLowerCase();

    for (const allowedDomain of this.allowedDomains) {
      const normalizedAllowed = allowedDomain.toLowerCase();

      // Exact match
      if (normalizedDomain === normalizedAllowed) {
        return true;
      }

      // Wildcard match (*.example.com matches sub.example.com)
      if (normalizedAllowed.startsWith('*.')) {
        const baseDomain = normalizedAllowed.slice(2); // Remove "*."
        if (normalizedDomain.endsWith(baseDomain) &&
            normalizedDomain.length > baseDomain.length) {
          return true;
        }
      }
    }

    return false;
  }
}

ApiKey.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    widgetId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'widgets',
        key: 'id'
      },
      field: 'widget_id'
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id'
      },
      field: 'user_id'
    },
    keyHash: {
      type: DataTypes.STRING(500),
      allowNull: false,
      field: 'key_hash'
    },
    keyPrefix: {
      type: DataTypes.STRING(50),
      allowNull: false,
      field: 'key_prefix'
    },
    name: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    allowedDomains: {
      type: DataTypes.ARRAY(DataTypes.TEXT),
      defaultValue: [],
      field: 'allowed_domains'
    },
    rateLimitPerMinute: {
      type: DataTypes.INTEGER,
      defaultValue: 100,
      field: 'rate_limit_per_minute'
    },
    tokenLimitDaily: {
      type: DataTypes.INTEGER,
      defaultValue: 10000,
      field: 'token_limit_daily'
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
      field: 'is_active'
    },
    lastUsedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_used_at'
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'expires_at'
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
    modelName: 'ApiKey',
    tableName: 'api_keys',
    timestamps: true,
    underscored: true,
  }
);

export default ApiKey;
