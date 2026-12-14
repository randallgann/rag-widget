import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import { EvalRunResultAttributes, EvalRunResultStatus, EvalSource } from '../../types/eval';

interface EvalRunResultCreationAttributes extends Optional<EvalRunResultAttributes,
  'id' | 'suiteId' | 'actualResponse' | 'score' | 'passed' | 'status'
  | 'errorMessage' | 'durationMs' | 'createdAt' | 'sources' | 'trial'
> {}

class EvalRunResult extends Model<EvalRunResultAttributes, EvalRunResultCreationAttributes> implements EvalRunResultAttributes {
  public id!: string;
  public runId!: string;
  public scenarioId!: string;
  public suiteId!: string | null;
  public question!: string;
  public expectedAnswers!: string[];
  public actualResponse!: string | null;
  public score!: number | null;
  public passed!: boolean | null;
  public scoringStrategy!: string[];
  public strategyResults!: Record<string, any>[];
  public sources!: EvalSource[];
  public trial!: number;
  public status!: EvalRunResultStatus;
  public errorMessage!: string | null;
  public durationMs!: number | null;
  public createdAt!: Date;

  // Define associations
  static associate(models: any) {
    EvalRunResult.belongsTo(models.EvalRun, {
      foreignKey: 'runId',
      as: 'run'
    });
  }
}

EvalRunResult.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    runId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'eval_runs',
        key: 'id'
      },
      field: 'run_id'
    },
    scenarioId: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: 'scenario_id'
    },
    suiteId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: 'suite_id'
    },
    question: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    expectedAnswers: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
      field: 'expected_answers'
    },
    actualResponse: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'actual_response'
    },
    score: {
      type: DataTypes.DECIMAL(5, 4),
      allowNull: true,
    },
    passed: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    scoringStrategy: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
      field: 'scoring_strategy'
    },
    strategyResults: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: [],
      field: 'strategy_results'
    },
    // EVAL_FIX_1 R5: the passages retrieved for this answer, uncut, on every run.
    sources: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: [],
    },
    // EVAL_FIX_1 R6: which trial of the scenario this row is, 1..N.
    trial: {
      type: DataTypes.SMALLINT,
      allowNull: false,
      defaultValue: 1,
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'pending',
      validate: {
        isIn: [['pending', 'running', 'completed', 'error', 'skipped']],
      },
    },
    errorMessage: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'error_message'
    },
    durationMs: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'duration_ms'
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
    modelName: 'EvalRunResult',
    tableName: 'eval_run_results',
    timestamps: true,
    underscored: true,
    updatedAt: false,
  }
);

export default EvalRunResult;
