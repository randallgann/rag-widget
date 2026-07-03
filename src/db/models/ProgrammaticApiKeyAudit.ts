import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export type ProgrammaticApiKeyAuditAction = 'issue' | 'rotate' | 'revoke' | 'use';

export interface ProgrammaticApiKeyAuditAttributes {
  id: string;
  apiKeyId: string;
  action: ProgrammaticApiKeyAuditAction;
  ip: string | null;
  createdAt: Date;
}

interface ProgrammaticApiKeyAuditCreationAttributes extends Optional<ProgrammaticApiKeyAuditAttributes,
  'id' | 'ip' | 'createdAt'
> {}

class ProgrammaticApiKeyAudit extends Model<ProgrammaticApiKeyAuditAttributes, ProgrammaticApiKeyAuditCreationAttributes>
  implements ProgrammaticApiKeyAuditAttributes {
  public id!: string;
  public apiKeyId!: string;
  public action!: ProgrammaticApiKeyAuditAction;
  public ip!: string | null;
  public createdAt!: Date;

  // Define associations
  static associate(models: any) {
    ProgrammaticApiKeyAudit.belongsTo(models.ProgrammaticApiKey, {
      foreignKey: 'apiKeyId',
      as: 'apiKey'
    });
  }
}

ProgrammaticApiKeyAudit.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    apiKeyId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'api_key_id',
      references: {
        model: 'programmatic_api_keys',
        key: 'id'
      }
    },
    action: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },
    ip: {
      type: DataTypes.INET,
      allowNull: true,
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
    modelName: 'ProgrammaticApiKeyAudit',
    tableName: 'programmatic_api_key_audit',
    timestamps: false, // Only using createdAt
    underscored: true,
  }
);

export default ProgrammaticApiKeyAudit;
