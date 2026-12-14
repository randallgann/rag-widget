import Joi from 'joi';
import { Request, Response, NextFunction } from 'express';

/**
 * Reusable Joi validation middleware.
 * Validates req.body against the provided schema with abortEarly: false
 * so ALL validation errors are returned at once (field-level errors).
 */
export function validate(schema: Joi.ObjectSchema) {
  return (req: Request, res: Response, next: NextFunction) => {
    const { error } = schema.validate(req.body, { abortEarly: false });
    if (error) {
      const fieldErrors = error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message,
      }));
      res.status(400).json({
        status: 'error',
        message: 'Validation failed',
        errors: fieldErrors,
      });
      return;
    }
    next();
  };
}

// ---------------------------------------------------------------------------
// Eval-specific Joi schemas
// ---------------------------------------------------------------------------

const scoringStrategyValues = ['keyword', 'semantic', 'llm-judge', 'faithfulness'] as const;
const STRATEGY_LIST = 'keyword, semantic, llm-judge, faithfulness';

/** Placeholders a custom judge prompt must contain (EVAL_FIX_1 R7). */
export const JUDGE_PROMPT_PLACEHOLDERS = ['{question}', '{expectedAnswer}', '{response}'] as const;

/** A non-empty judgePrompt must contain every placeholder; the message names the missing ones. */
const judgePromptField = Joi.string().max(4000).optional().allow(null, '')
  .custom((value: string, helpers) => {
    if (!value) return value;
    const missing = JUDGE_PROMPT_PLACEHOLDERS.filter(p => !value.includes(p));
    if (missing.length > 0) {
      // Passed as context: Joi would read a literal {question} in the message as a template reference.
      return helpers.message(
        { custom: 'Judge prompt is missing placeholder(s): {#missing}' },
        { missing: missing.join(', ') }
      );
    }
    return value;
  });

const FAITHFULNESS_ONLY_MESSAGE =
  'At least one expected answer is required, unless faithfulness is the only scoring strategy';

/**
 * Expected answers may be empty only when the scoring strategy is exactly faithfulness (EVAL_FIX_1 R7):
 * faithfulness grades against the retrieved passages, the other three need an expected answer.
 */
function expectedAnswersRule(body: Record<string, unknown>, helpers: Joi.CustomHelpers) {
  const answers = body.expectedAnswers;
  if (Array.isArray(answers) && answers.length === 0) {
    const strategies = Array.isArray(body.scoringStrategy) ? body.scoringStrategy : [body.scoringStrategy];
    const faithfulnessOnly = strategies.length === 1 && strategies[0] === 'faithfulness';
    if (!faithfulnessOnly) {
      return helpers.message({ custom: FAITHFULNESS_ONLY_MESSAGE });
    }
  }
  return body;
}

/**
 * Schema for creating a new eval scenario via API.
 */
export const createScenarioSchema = Joi.object({
  suiteId: Joi.string().uuid().optional(),
  question: Joi.string().min(10).max(2000).required()
    .messages({
      'string.max': 'Question must be at most 2000 characters',
      'string.min': 'Question must be at least 10 characters',
    }),
  expectedAnswers: Joi.array()
    .items(Joi.string().min(1).max(5000))
    .required(),
  scoringStrategy: Joi.array()
    .items(Joi.string().valid(...scoringStrategyValues))
    .min(1)
    .required()
    .messages({
      'array.min': 'At least one scoring strategy is required',
      'any.required': 'At least one scoring strategy is required',
      'any.only': `Scoring strategy must be one of: ${STRATEGY_LIST}`,
    }),
  passThreshold: Joi.number().min(0).max(1).optional(),
  metadata: Joi.object().optional(),
}).custom(expectedAnswersRule);

/**
 * Schema for updating an existing eval scenario.
 * All fields optional, but at least one must be provided.
 */
export const updateScenarioSchema = Joi.object({
  question: Joi.string().min(10).max(2000).optional()
    .messages({
      'string.max': 'Question must be at most 2000 characters',
      'string.min': 'Question must be at least 10 characters',
    }),
  // Empty only with scoringStrategy ['faithfulness'] in the same request (expectedAnswersRule).
  expectedAnswers: Joi.array()
    .items(Joi.string().min(1).max(5000))
    .optional(),
  scoringStrategy: Joi.array()
    .items(Joi.string().valid(...scoringStrategyValues))
    .min(1)
    .optional()
    .messages({
      'array.min': 'At least one scoring strategy is required',
      'any.only': `Scoring strategy must be one of: ${STRATEGY_LIST}`,
    }),
  passThreshold: Joi.number().min(0).max(1).optional(),
  metadata: Joi.object().optional(),
}).min(1).custom(expectedAnswersRule);

/**
 * Schema for creating a new eval suite.
 */
export const createSuiteSchema = Joi.object({
  name: Joi.string().min(1).max(100).required(),
  description: Joi.string().max(500).optional().allow(null, ''),
  judgePrompt: judgePromptField,
  minPassRate: Joi.number().min(0).max(1).optional(),
});

/**
 * Schema for updating an existing eval suite.
 * All fields optional, but at least one must be provided.
 */
export const updateSuiteSchema = Joi.object({
  name: Joi.string().min(1).max(100).optional(),
  description: Joi.string().max(500).optional().allow(null, ''),
  judgePrompt: judgePromptField,
  minPassRate: Joi.number().min(0).max(1).optional(),
}).min(1);

/**
 * Schema for validating a single scenario from a JSON file at runtime.
 * Used by the file-based scenario loader (Plan 02).
 */
export const fileScenarioSchema = Joi.object({
  question: Joi.string().required(),
  // Empty only when faithfulness is the only strategy (expectedAnswersRule).
  expectedAnswers: Joi.array().items(Joi.string()).required(),
  scoringStrategy: Joi.alternatives().try(
    Joi.string().valid(...scoringStrategyValues),
    Joi.array().items(Joi.string().valid(...scoringStrategyValues)).min(1)
  ).required()
    .messages({
      'alternatives.types': `Scoring strategy must be a valid strategy string or array of strategies (${STRATEGY_LIST})`,
    }),
  passThreshold: Joi.number().min(0).max(1).optional(),
  suite: Joi.string().optional(),
}).custom(expectedAnswersRule);

/**
 * Schema for validating an entire scenarios JSON file (wraps multiple scenarios for a widget).
 */
export const fileSchema = Joi.object({
  widgetId: Joi.string().uuid().required(),
  scenarios: Joi.array().items(fileScenarioSchema).min(1).required(),
});

/**
 * Schema for triggering an eval run.
 * suiteIds is required (user selects which suites to run).
 */
export const triggerRunSchema = Joi.object({
  suiteIds: Joi.array()
    .items(Joi.string().uuid())
    .min(1)
    .required()
    .messages({
      'array.min': 'At least one suite ID is required',
      'any.required': 'suiteIds is required',
    }),
  // EVAL_FIX_1 R6: each scenario runs this many times.
  trials: Joi.number().integer().min(1).max(5).default(1),
});
