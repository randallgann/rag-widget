import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import User from './User';
import Folder from './Folder';

export interface UploadAttributes {
  id: string;
  userId: string;
  // File information
  originalFilename: string;
  fileSize: number;
  mimeType?: string;
  format: string;
  durationSeconds?: number;
  // User metadata
  title: string;
  description?: string;
  language?: string;
  // Processing
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  processingProgress: number;
  processingStage?: string;
  processingError?: string | null;
  processingStartedAt?: Date | null;
  processingCompletedAt?: Date | null;
  processingLastUpdated?: Date | null;
  // Storage paths
  filePath?: string;
  audioPath?: string;
  transcriptPath?: string;
  // Organization
  folderId?: string | null;
  tags?: string[];
  // Status and timestamps
  status: 'active' | 'inactive' | 'pending';
  createdAt: Date;
  updatedAt: Date;
}

export interface UploadCreationAttributes extends Optional<UploadAttributes, 
  'id' | 'createdAt' | 'updatedAt' | 'mimeType' | 'durationSeconds' | 'description' | 
  'language' | 'processingStatus' | 'processingProgress' | 'processingStage' | 
  'processingError' | 'processingStartedAt' | 'processingCompletedAt' | 
  'processingLastUpdated' | 'filePath' | 'audioPath' | 'transcriptPath' | 
  'folderId' | 'tags' | 'status'> {}

class Upload extends Model<UploadAttributes, UploadCreationAttributes> implements UploadAttributes {
  public id!: string;
  public userId!: string;
  public originalFilename!: string;
  public fileSize!: number;
  public mimeType!: string;
  public format!: string;
  public durationSeconds!: number;
  public title!: string;
  public description!: string;
  public language!: string;
  public processingStatus!: 'pending' | 'processing' | 'completed' | 'failed';
  public processingProgress!: number;
  public processingStage!: string;
  public processingError!: string | null;
  public processingStartedAt!: Date | null;
  public processingCompletedAt!: Date | null;
  public processingLastUpdated!: Date | null;
  public filePath!: string;
  public audioPath!: string;
  public transcriptPath!: string;
  public folderId!: string | null;
  public tags!: string[];
  public status!: 'active' | 'inactive' | 'pending';
  public createdAt!: Date;
  public updatedAt!: Date;

  // Virtual association properties
  public readonly user?: User;
  public readonly folder?: Folder;

  // Define associations
  static associate(models: any) {
    Upload.belongsTo(models.User, { 
      foreignKey: 'userId',
      as: 'user'
    });
    Upload.belongsTo(models.Folder, { 
      foreignKey: 'folderId',
      as: 'folder'
    });
    Upload.hasMany(models.Transcript, { 
      foreignKey: 'uploadId',
      as: 'transcripts'
    });
  }
}

Upload.init(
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
    originalFilename: {
      type: DataTypes.STRING(500),
      allowNull: false,
      field: 'original_filename'
    },
    fileSize: {
      type: DataTypes.BIGINT,
      allowNull: false,
      field: 'file_size'
    },
    mimeType: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'mime_type'
    },
    format: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    durationSeconds: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'duration_seconds'
    },
    title: {
      type: DataTypes.STRING(500),
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    language: {
      type: DataTypes.STRING(10),
      allowNull: true,
    },
    processingStatus: {
      type: DataTypes.ENUM('pending', 'processing', 'completed', 'failed'),
      defaultValue: 'pending',
      field: 'processing_status'
    },
    processingProgress: {
      type: DataTypes.FLOAT,
      defaultValue: 0,
      field: 'processing_progress'
    },
    processingStage: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'processing_stage'
    },
    processingError: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'processing_error'
    },
    processingStartedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'processing_started_at'
    },
    processingCompletedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'processing_completed_at'
    },
    processingLastUpdated: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'processing_last_updated'
    },
    filePath: {
      type: DataTypes.STRING(1000),
      allowNull: true,
      field: 'file_path'
    },
    audioPath: {
      type: DataTypes.STRING(1000),
      allowNull: true,
      field: 'audio_path'
    },
    transcriptPath: {
      type: DataTypes.STRING(1000),
      allowNull: true,
      field: 'transcript_path'
    },
    folderId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'folders',
        key: 'id'
      },
      field: 'folder_id'
    },
    tags: {
      type: DataTypes.ARRAY(DataTypes.TEXT),
      defaultValue: [],
    },
    status: {
      type: DataTypes.ENUM('active', 'inactive', 'pending'),
      defaultValue: 'active',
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
    modelName: 'Upload',
    tableName: 'uploads',
    timestamps: true,
    underscored: true,
  }
);

export default Upload;