import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import Video from './Video';
import Upload from './Upload';

export interface TranscriptAttributes {
  id: string;
  // Source references (one will be NULL)
  videoId?: string | null;
  uploadId?: string | null;
  sourceType: 'youtube' | 'upload';
  // Transcript content
  fullText: string;
  segments?: any; // JSONB - timestamped segments
  // Processing info
  modelUsed?: string;
  confidenceScore?: number;
  languageDetected?: string;
  // Vector embeddings
  embeddingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  // Timestamps
  createdAt: Date;
  updatedAt: Date;
}

export interface TranscriptCreationAttributes extends Optional<TranscriptAttributes, 
  'id' | 'createdAt' | 'updatedAt' | 'videoId' | 'uploadId' | 'segments' | 
  'modelUsed' | 'confidenceScore' | 'languageDetected' | 'embeddingStatus'> {}

class Transcript extends Model<TranscriptAttributes, TranscriptCreationAttributes> implements TranscriptAttributes {
  public id!: string;
  public videoId!: string | null;
  public uploadId!: string | null;
  public sourceType!: 'youtube' | 'upload';
  public fullText!: string;
  public segments!: any;
  public modelUsed!: string;
  public confidenceScore!: number;
  public languageDetected!: string;
  public embeddingStatus!: 'pending' | 'processing' | 'completed' | 'failed';
  public createdAt!: Date;
  public updatedAt!: Date;

  // Virtual association properties
  public readonly video?: Video;
  public readonly upload?: Upload;

  // Define associations
  static associate(models: any) {
    Transcript.belongsTo(models.Video, { 
      foreignKey: 'videoId',
      as: 'video'
    });
    Transcript.belongsTo(models.Upload, { 
      foreignKey: 'uploadId',
      as: 'upload'
    });
  }
}

Transcript.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    videoId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'videos',
        key: 'id'
      },
      field: 'video_id'
    },
    uploadId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'uploads',
        key: 'id'
      },
      field: 'upload_id'
    },
    sourceType: {
      type: DataTypes.STRING(50),
      defaultValue: 'youtube',
      validate: {
        isIn: [['youtube', 'upload']]
      },
      field: 'source_type'
    },
    fullText: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'full_text'
    },
    segments: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    modelUsed: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'model_used'
    },
    confidenceScore: {
      type: DataTypes.FLOAT,
      allowNull: true,
      field: 'confidence_score'
    },
    languageDetected: {
      type: DataTypes.STRING(10),
      allowNull: true,
      field: 'language_detected'
    },
    embeddingStatus: {
      type: DataTypes.STRING(50),
      defaultValue: 'pending',
      validate: {
        isIn: [['pending', 'processing', 'completed', 'failed']]
      },
      field: 'embedding_status'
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
    modelName: 'Transcript',
    tableName: 'transcripts',
    timestamps: true,
    underscored: true,
    validate: {
      checkSingleSource() {
        if ((this.videoId && this.uploadId) || (!this.videoId && !this.uploadId)) {
          throw new Error('Transcript must have exactly one source (either videoId or uploadId)');
        }
        if (this.videoId && this.sourceType !== 'youtube') {
          throw new Error('Source type must be "youtube" when videoId is set');
        }
        if (this.uploadId && this.sourceType !== 'upload') {
          throw new Error('Source type must be "upload" when uploadId is set');
        }
      }
    }
  }
);

export default Transcript;