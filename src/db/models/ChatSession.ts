import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import User from './User';
import Channel from './Channel';

export interface ChatSessionAttributes {
  id: string;
  userId: string;
  channelId: string;
  externalSessionId: string | null;
  title: string;
  systemDescription: string | null;
  memoryBalance: number;
  enabledPlugins: string[];
  contextId: string | null;
  isActive: boolean;
  lastMessageAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// These are all the attributes that can be null/undefined when creating a new instance
interface ChatSessionCreationAttributes extends Optional<ChatSessionAttributes, 
  'id' | 'createdAt' | 'updatedAt' | 'externalSessionId' | 'systemDescription' | 
  'memoryBalance' | 'enabledPlugins' | 'contextId' | 'isActive' | 'lastMessageAt'
> {}

class ChatSession extends Model<ChatSessionAttributes, ChatSessionCreationAttributes> implements ChatSessionAttributes {
  public id!: string;
  public userId!: string;
  public channelId!: string;
  public externalSessionId!: string | null;
  public title!: string;
  public systemDescription!: string | null;
  public memoryBalance!: number;
  public enabledPlugins!: string[];
  public contextId!: string | null;
  public isActive!: boolean;
  public lastMessageAt!: Date | null;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    ChatSession.belongsTo(models.User, { 
      foreignKey: 'userId',
      as: 'user'
    });
    ChatSession.belongsTo(models.Channel, { 
      foreignKey: 'channelId',
      as: 'channel'
    });
    ChatSession.hasMany(models.ChatMessage, {
      foreignKey: 'chatSessionId',
      as: 'messages'
    });
  }
}

ChatSession.init(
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
        key: 'id'
      },
      field: 'user_id'
    },
    channelId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'channels',
        key: 'id'
      },
      field: 'channel_id'
    },
    externalSessionId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'external_session_id'
    },
    title: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    systemDescription: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'system_description'
    },
    memoryBalance: {
      type: DataTypes.DECIMAL(5, 2),
      defaultValue: 0.5,
      field: 'memory_balance'
    },
    enabledPlugins: {
      type: DataTypes.JSONB,
      defaultValue: ['YouTubePlugin'],
      field: 'enabled_plugins',
      get() {
        const value = this.getDataValue('enabledPlugins');
        return Array.isArray(value) ? value : ['YouTubePlugin'];
      },
      set(value: string[]) {
        this.setDataValue('enabledPlugins', value);
      }
    },
    contextId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'context_id'
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
      field: 'is_active'
    },
    lastMessageAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'last_message_at'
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
    modelName: 'ChatSession',
    tableName: 'chat_sessions',
    timestamps: true,
    underscored: true, // This tells Sequelize to use snake_case for all fields
  }
);

export default ChatSession;