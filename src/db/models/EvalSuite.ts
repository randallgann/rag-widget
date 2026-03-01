import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../../config/db';
import { EvalSuiteAttributes } from '../../types/eval';

interface EvalSuiteCreationAttributes extends Optional<EvalSuiteAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'description' | 'judgePrompt'
> {}

class EvalSuite extends Model<EvalSuiteAttributes, EvalSuiteCreationAttributes> implements EvalSuiteAttributes {
  public id!: string;
  public widgetId!: string;
  public name!: string;
  public description!: string | null;
  public judgePrompt!: string | null;
  public createdAt!: Date;
  public updatedAt!: Date;

  // Define associations
  static associate(models: any) {
    EvalSuite.belongsTo(models.Widget, {
      foreignKey: 'widgetId',
      as: 'widget'
    });

    EvalSuite.hasMany(models.EvalScenario, {
      foreignKey: 'suiteId',
      as: 'scenarios'
    });
  }
}

EvalSuite.init(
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
    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    judgePrompt: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'judge_prompt',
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
    modelName: 'EvalSuite',
    tableName: 'eval_suites',
    timestamps: true,
    underscored: true,
  }
);

export default EvalSuite;
