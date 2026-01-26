import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import {
  ClassificationResult,
  DocumentMatch,
  RejectionReason
} from '../../services/guardrails/types';

/**
 * Attributes for the GuardrailEvent model
 */
export interface GuardrailEventAttributes {
  id: string;
  widgetId: string;
  sessionId: string | null;
  queryText: string;
  classificationResult: ClassificationResult;
  rejectionReason: RejectionReason | null;
  relevanceScores: DocumentMatch[] | null;
  tokensSaved: number;
  processingTimeMs: number | null;
  createdAt: Date;
}

/**
 * Attributes that can be null/undefined when creating a new instance
 */
interface GuardrailEventCreationAttributes extends Optional<GuardrailEventAttributes,
  'id' | 'createdAt' | 'sessionId' | 'rejectionReason' | 'relevanceScores' | 'processingTimeMs'
> {}

/**
 * GuardrailEvent model for tracking guardrail decisions and token savings
 */
class GuardrailEvent extends Model<GuardrailEventAttributes, GuardrailEventCreationAttributes>
  implements GuardrailEventAttributes {
  public id!: string;
  public widgetId!: string;
  public sessionId!: string | null;
  public queryText!: string;
  public classificationResult!: ClassificationResult;
  public rejectionReason!: RejectionReason | null;
  public relevanceScores!: DocumentMatch[] | null;
  public tokensSaved!: number;
  public processingTimeMs!: number | null;
  public createdAt!: Date;

  /**
   * Define associations
   */
  static associate(models: any) {
    GuardrailEvent.belongsTo(models.Widget, {
      foreignKey: 'widgetId',
      as: 'widget'
    });
  }
}

GuardrailEvent.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    widgetId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'widgets',
        key: 'id'
      },
      field: 'widget_id'
    },
    sessionId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'session_id'
    },
    queryText: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: 'query_text'
    },
    classificationResult: {
      type: DataTypes.JSONB,
      allowNull: false,
      field: 'classification_result'
    },
    rejectionReason: {
      type: DataTypes.STRING(50),
      allowNull: true,
      field: 'rejection_reason'
    },
    relevanceScores: {
      type: DataTypes.JSONB,
      allowNull: true,
      field: 'relevance_scores'
    },
    tokensSaved: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: 'tokens_saved'
    },
    processingTimeMs: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'processing_time_ms'
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'created_at'
    }
  },
  {
    sequelize,
    modelName: 'GuardrailEvent',
    tableName: 'guardrail_events',
    timestamps: false, // We only have createdAt, no updatedAt
    underscored: true
  }
);

export default GuardrailEvent;
