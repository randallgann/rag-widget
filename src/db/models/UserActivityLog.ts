import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../../config/db';

// Activity action types
export type ActivityAction = 'login' | 'logout' | 'password_change' | 'profile_update';

export interface IUserActivityLog {
  id?: string;
  userId: string;
  action: ActivityAction;
  timestamp: Date;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, any>;
  createdAt?: Date;
}

interface UserActivityLogCreationAttributes extends Optional<IUserActivityLog, 'id' | 'createdAt' | 'ipAddress' | 'userAgent' | 'metadata'> {}

export class UserActivityLog extends Model<IUserActivityLog, UserActivityLogCreationAttributes> implements IUserActivityLog {
  public id!: string;
  public userId!: string;
  public action!: ActivityAction;
  public timestamp!: Date;
  public ipAddress!: string | null;
  public userAgent!: string | null;
  public metadata!: Record<string, any>;

  // Timestamps
  public readonly createdAt!: Date;
}

UserActivityLog.init({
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
    },
    onDelete: 'CASCADE'
  },
  action: {
    type: DataTypes.STRING(50),
    allowNull: false,
  },
  timestamp: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
  ipAddress: {
    type: DataTypes.STRING(45), // IPv6 max length
    allowNull: true,
    field: 'ip_address'
  },
  userAgent: {
    type: DataTypes.TEXT,
    allowNull: true,
    field: 'user_agent'
  },
  metadata: {
    type: DataTypes.JSONB,
    defaultValue: {},
  },
  createdAt: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
    field: 'created_at'
  }
}, {
  sequelize,
  modelName: 'UserActivityLog',
  tableName: 'user_activity_logs',
  timestamps: false, // We only use createdAt, no updatedAt
  underscored: true,
  indexes: [
    {
      fields: ['user_id'],
    },
    {
      fields: ['timestamp'],
    },
    {
      fields: ['user_id', 'action'],
    }
  ]
});

export default UserActivityLog;
