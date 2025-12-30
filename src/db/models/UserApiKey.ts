import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export type AIProvider = 'openai' | 'google' | 'anthropic' | 'xai';
export type ValidationStatus = 'valid' | 'invalid' | 'pending' | 'expired';

export interface UserApiKeyAttributes {
  id: string;
  userId: string;
  provider: AIProvider;
  encryptedKey: string;
  keyName: string;
  isActive: boolean;
  lastValidatedAt: Date | null;
  validationStatus: ValidationStatus;
  createdAt: Date;
  updatedAt: Date;
}

interface UserApiKeyCreationAttributes extends Optional<UserApiKeyAttributes,
  'id' | 'keyName' | 'isActive' | 'lastValidatedAt' | 'validationStatus' | 'createdAt' | 'updatedAt'> {}

class UserApiKey extends Model<UserApiKeyAttributes, UserApiKeyCreationAttributes>
  implements UserApiKeyAttributes {
  public id!: string;
  public userId!: string;
  public provider!: AIProvider;
  public encryptedKey!: string;
  public keyName!: string;
  public isActive!: boolean;
  public lastValidatedAt!: Date | null;
  public validationStatus!: ValidationStatus;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  static associate(models: any): void {
    if (models.User) {
      UserApiKey.belongsTo(models.User, {
        foreignKey: 'userId',
        as: 'user'
      });
    }
  }
}

UserApiKey.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id',
      },
      onDelete: 'CASCADE',
      field: 'user_id',
    },
    provider: {
      type: DataTypes.STRING(50),
      allowNull: false,
      validate: {
        isIn: [['openai', 'google', 'anthropic', 'xai']],
      },
    },
    encryptedKey: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'encrypted_key',
    },
    keyName: {
      type: DataTypes.STRING(100),
      defaultValue: 'default',
      field: 'key_name',
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
      field: 'is_active',
    },
    lastValidatedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_validated_at',
    },
    validationStatus: {
      type: DataTypes.STRING(20),
      defaultValue: 'pending',
      validate: {
        isIn: [['valid', 'invalid', 'pending', 'expired']],
      },
      field: 'validation_status',
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at',
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'updated_at',
    },
  },
  {
    sequelize,
    modelName: 'UserApiKey',
    tableName: 'user_api_keys',
    timestamps: true,
    underscored: true,
    indexes: [
      {
        fields: ['user_id', 'provider', 'is_active'],
        name: 'idx_user_api_keys_user_provider',
      },
      {
        fields: ['validation_status', 'last_validated_at'],
        name: 'idx_user_api_keys_validation',
      },
    ],
  }
);

export default UserApiKey;
