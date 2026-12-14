import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import { EvalRunAttributes, EvalRunStatus } from '../../types/eval';

interface EvalRunCreationAttributes extends Optional<EvalRunAttributes,
  'id' | 'status' | 'totalScenarios' | 'passedCount' | 'failedCount' | 'errorCount'
  | 'averageScore' | 'startedAt' | 'completedAt' | 'durationMs' | 'errorMessage'
  | 'createdAt' | 'updatedAt' | 'trials'
> {}

class EvalRun extends Model<EvalRunAttributes, EvalRunCreationAttributes> implements EvalRunAttributes {
  public id!: string;
  public widgetId!: string;
  public userId!: string;
  public status!: EvalRunStatus;
  public suiteIds!: string[];
  public trials!: number;
  public totalScenarios!: number;
  public passedCount!: number;
  public failedCount!: number;
  public errorCount!: number;
  public averageScore!: number | null;
  public startedAt!: Date | null;
  public completedAt!: Date | null;
  public durationMs!: number | null;
  public errorMessage!: string | null;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    EvalRun.hasMany(models.EvalRunResult, {
      foreignKey: 'runId',
      as: 'results'
    });
  }
}

EvalRun.init(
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
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id'
      },
      field: 'user_id'
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'pending',
      validate: {
        isIn: [['pending', 'running', 'completed', 'failed', 'cancelled']],
      },
    },
    suiteIds: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
      field: 'suite_ids'
    },
    // EVAL_FIX_1 R6: how many times each scenario runs, 1..5.
    trials: {
      type: DataTypes.SMALLINT,
      allowNull: false,
      defaultValue: 1,
    },
    totalScenarios: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: 0,
      field: 'total_scenarios'
    },
    passedCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: 0,
      field: 'passed_count'
    },
    failedCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: 0,
      field: 'failed_count'
    },
    errorCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: 0,
      field: 'error_count'
    },
    averageScore: {
      type: DataTypes.DECIMAL(5, 4),
      allowNull: true,
      field: 'average_score'
    },
    startedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'started_at'
    },
    completedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'completed_at'
    },
    durationMs: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'duration_ms'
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
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'updated_at'
    },
  },
  {
    sequelize,
    modelName: 'EvalRun',
    tableName: 'eval_runs',
    timestamps: true,
    underscored: true,
  }
);

export default EvalRun;
