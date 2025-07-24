import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import ChatSession from './ChatSession';

export interface ChatMessageAttributes {
  id: string;
  chatSessionId: string;
  externalMessageId: string | null;
  authorRole: 'user' | 'assistant' | 'system' | 'tool' | 'function';
  content: string;
  prompt: string | null;
  timestamp: Date;
  tokenUsage: object | null;
  citations: object | null;
  metadata: object;
  createdAt: Date;
  updatedAt: Date;
}

// These are all the attributes that can be null/undefined when creating a new instance
interface ChatMessageCreationAttributes extends Optional<ChatMessageAttributes, 
  'id' | 'createdAt' | 'updatedAt' | 'externalMessageId' | 'prompt' | 
  'tokenUsage' | 'citations' | 'metadata' | 'timestamp'
> {}

class ChatMessage extends Model<ChatMessageAttributes, ChatMessageCreationAttributes> implements ChatMessageAttributes {
  public id!: string;
  public chatSessionId!: string;
  public externalMessageId!: string | null;
  public authorRole!: 'user' | 'assistant' | 'system' | 'tool' | 'function';
  public content!: string;
  public prompt!: string | null;
  public timestamp!: Date;
  public tokenUsage!: object | null;
  public citations!: object | null;
  public metadata!: object;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    ChatMessage.belongsTo(models.ChatSession, { 
      foreignKey: 'chatSessionId',
      as: 'chatSession'
    });
  }
}

ChatMessage.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    chatSessionId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'chat_sessions',
        key: 'id'
      },
      field: 'chat_session_id'
    },
    externalMessageId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'external_message_id'
    },
    authorRole: {
      type: DataTypes.STRING(50),
      allowNull: false,
      validate: {
        isIn: [['user', 'assistant', 'system', 'tool', 'function']]
      },
      field: 'author_role'
    },
    content: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    prompt: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    timestamp: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    tokenUsage: {
      type: DataTypes.JSONB,
      allowNull: true,
      field: 'token_usage'
    },
    citations: {
      type: DataTypes.JSONB,
      allowNull: true,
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
    modelName: 'ChatMessage',
    tableName: 'chat_messages',
    timestamps: true,
    underscored: true, // This tells Sequelize to use snake_case for all fields
  }
);

export default ChatMessage;