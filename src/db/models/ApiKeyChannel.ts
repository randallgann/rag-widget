import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';

export interface ApiKeyChannelAttributes {
  apiKeyId: string;
  channelId: string;
  createdAt: Date;
}

interface ApiKeyChannelCreationAttributes extends Optional<ApiKeyChannelAttributes, 'createdAt'> {}

class ApiKeyChannel extends Model<ApiKeyChannelAttributes, ApiKeyChannelCreationAttributes>
  implements ApiKeyChannelAttributes {
  public apiKeyId!: string;
  public channelId!: string;
  public createdAt!: Date;

  // Define associations
  static associate(models: any) {
    ApiKeyChannel.belongsTo(models.ProgrammaticApiKey, {
      foreignKey: 'apiKeyId',
      as: 'apiKey'
    });
    ApiKeyChannel.belongsTo(models.Channel, {
      foreignKey: 'channelId',
      as: 'channel'
    });
  }
}

ApiKeyChannel.init(
  {
    apiKeyId: {
      type: DataTypes.UUID,
      allowNull: false,
      primaryKey: true,
      field: 'api_key_id',
      references: {
        model: 'programmatic_api_keys',
        key: 'id'
      }
    },
    channelId: {
      type: DataTypes.UUID,
      allowNull: false,
      primaryKey: true,
      field: 'channel_id',
      references: {
        model: 'channels',
        key: 'id'
      }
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
    modelName: 'ApiKeyChannel',
    tableName: 'api_key_channels',
    timestamps: false, // Only using createdAt
    underscored: true,
  }
);

export default ApiKeyChannel;
