import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import User from './User';

export interface FolderAttributes {
  id: string;
  userId: string;
  name: string;
  parentId?: string | null;
  contentType: 'youtube' | 'upload' | 'mixed';
  createdAt: Date;
  updatedAt: Date;
}

export interface FolderCreationAttributes extends Optional<FolderAttributes, 
  'id' | 'createdAt' | 'updatedAt' | 'parentId' | 'contentType'> {}

class Folder extends Model<FolderAttributes, FolderCreationAttributes> implements FolderAttributes {
  public id!: string;
  public userId!: string;
  public name!: string;
  public parentId!: string | null;
  public contentType!: 'youtube' | 'upload' | 'mixed';
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    Folder.belongsTo(models.User, { 
      foreignKey: 'userId',
      as: 'user'
    });
    Folder.belongsTo(models.Folder, { 
      foreignKey: 'parentId',
      as: 'parent'
    });
    Folder.hasMany(models.Folder, { 
      foreignKey: 'parentId',
      as: 'children'
    });
    Folder.hasMany(models.Video, { 
      foreignKey: 'folderId',
      as: 'videos'
    });
    Folder.hasMany(models.Upload, { 
      foreignKey: 'folderId',
      as: 'uploads'
    });
  }
}

Folder.init(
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
    name: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    parentId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'folders',
        key: 'id'
      },
      field: 'parent_id'
    },
    contentType: {
      type: DataTypes.ENUM('youtube', 'upload', 'mixed'),
      defaultValue: 'mixed',
      field: 'content_type'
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
    modelName: 'Folder',
    tableName: 'folders',
    timestamps: true,
    underscored: true,
  }
);

export default Folder;