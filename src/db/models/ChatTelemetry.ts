import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export interface ChatTelemetryAttributes {
  id: number;
  userId: string | null;
  channelId: string | null;  // Optional for widget-centric telemetry
  widgetId: string | null;   // Optional for channel-based telemetry
  messageId: string;
  rttMs: number;
  ttftMs: number | null;
  modelName: string;
  region: string | null;
  isError: boolean;
  isPartial: boolean;
  errorMessage: string | null;
  createdAt: Date;
}

interface ChatTelemetryCreationAttributes extends Optional<ChatTelemetryAttributes,
  'id' | 'userId' | 'channelId' | 'widgetId' | 'ttftMs' | 'region' | 'isError' | 'isPartial' | 'errorMessage' | 'createdAt'
> {}

class ChatTelemetry extends Model<ChatTelemetryAttributes, ChatTelemetryCreationAttributes> implements ChatTelemetryAttributes {
  public id!: number;
  public userId!: string | null;
  public channelId!: string | null;
  public widgetId!: string | null;
  public messageId!: string;
  public rttMs!: number;
  public ttftMs!: number | null;
  public modelName!: string;
  public region!: string | null;
  public isError!: boolean;
  public isPartial!: boolean;
  public errorMessage!: string | null;
  public createdAt!: Date;

  // Define associations
  static associate(models: any) {
    ChatTelemetry.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
    ChatTelemetry.belongsTo(models.Channel, {
      foreignKey: 'channelId',
      as: 'channel'
    });
    ChatTelemetry.belongsTo(models.Widget, {
      foreignKey: 'widgetId',
      as: 'widget'
    });
  }
}

ChatTelemetry.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'users',
        key: 'id'
      },
      field: 'user_id'
    },
    channelId: {
      type: DataTypes.UUID,
      allowNull: true,  // Optional for widget-centric telemetry
      references: {
        model: 'channels',
        key: 'id'
      },
      field: 'channel_id'
    },
    widgetId: {
      type: DataTypes.UUID,
      allowNull: true,  // Optional for channel-based telemetry
      references: {
        model: 'widgets',
        key: 'id'
      },
      field: 'widget_id'
    },
    messageId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'message_id'
    },
    rttMs: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: 'rtt_ms'
    },
    ttftMs: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'ttft_ms'
    },
    modelName: {
      type: DataTypes.STRING(100),
      allowNull: false,
      field: 'model_name'
    },
    region: {
      type: DataTypes.STRING(50),
      allowNull: true,
    },
    isError: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'is_error'
    },
    isPartial: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'is_partial'
    },
    errorMessage: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'error_message'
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
    modelName: 'ChatTelemetry',
    tableName: 'chat_telemetry',
    timestamps: false, // We only have created_at, no updated_at
    underscored: true,
  }
);

export default ChatTelemetry;
