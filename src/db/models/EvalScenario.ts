import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import { EvalScenarioAttributes, ScoringStrategy } from '../../types/eval';

interface EvalScenarioCreationAttributes extends Optional<EvalScenarioAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'passThreshold' | 'metadata'
> {}

class EvalScenario extends Model<EvalScenarioAttributes, EvalScenarioCreationAttributes> implements EvalScenarioAttributes {
  public id!: string;
  public suiteId!: string;
  public question!: string;
  public expectedAnswers!: string[];
  public scoringStrategy!: ScoringStrategy[];
  public passThreshold!: number;
  public metadata!: Record<string, any>;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    EvalScenario.belongsTo(models.EvalSuite, {
      foreignKey: 'suiteId',
      as: 'suite'
    });
  }
}

EvalScenario.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    suiteId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'eval_suites',
        key: 'id'
      },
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
    scoringStrategy: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: ['keyword'],
      field: 'scoring_strategy'
    },
    passThreshold: {
      type: DataTypes.DECIMAL(3, 2),
      allowNull: false,
      defaultValue: 0.70,
      field: 'pass_threshold'
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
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
    modelName: 'EvalScenario',
    tableName: 'eval_scenarios',
    timestamps: true,
    underscored: true,
  }
);

export default EvalScenario;
