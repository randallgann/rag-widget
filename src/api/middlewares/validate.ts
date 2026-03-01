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

const scoringStrategyValues = ['keyword', 'semantic', 'llm-judge'] as const;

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
    .min(1)
    .required()
    .messages({
      'array.min': 'At least one expected answer is required',
    }),
  scoringStrategy: Joi.array()
    .items(Joi.string().valid(...scoringStrategyValues))
    .min(1)
    .required()
    .messages({
      'array.min': 'At least one scoring strategy is required',
      'any.required': 'At least one scoring strategy is required',
      'any.only': 'Scoring strategy must be one of: keyword, semantic, llm-judge',
    }),
  passThreshold: Joi.number().min(0).max(1).optional(),
  metadata: Joi.object().optional(),
});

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
  expectedAnswers: Joi.array()
    .items(Joi.string().min(1).max(5000))
    .min(1)
    .optional()
    .messages({
      'array.min': 'At least one expected answer is required',
    }),
  scoringStrategy: Joi.array()
    .items(Joi.string().valid(...scoringStrategyValues))
    .min(1)
    .optional()
    .messages({
      'array.min': 'At least one scoring strategy is required',
      'any.only': 'Scoring strategy must be one of: keyword, semantic, llm-judge',
    }),
  passThreshold: Joi.number().min(0).max(1).optional(),
  metadata: Joi.object().optional(),
}).min(1);

/**
 * Schema for creating a new eval suite.
 */
export const createSuiteSchema = Joi.object({
  name: Joi.string().min(1).max(100).required(),
  description: Joi.string().max(500).optional().allow(null, ''),
  judgePrompt: Joi.string().max(4000).optional().allow(null, ''),
});

/**
 * Schema for updating an existing eval suite.
 * All fields optional, but at least one must be provided.
 */
export const updateSuiteSchema = Joi.object({
  name: Joi.string().min(1).max(100).optional(),
  description: Joi.string().max(500).optional().allow(null, ''),
  judgePrompt: Joi.string().max(4000).optional().allow(null, ''),
}).min(1);

/**
 * Schema for validating a single scenario from a JSON file at runtime.
 * Used by the file-based scenario loader (Plan 02).
 */
export const fileScenarioSchema = Joi.object({
  question: Joi.string().required(),
  expectedAnswers: Joi.array().items(Joi.string()).min(1).required()
    .messages({
      'array.min': 'At least one expected answer is required',
    }),
  scoringStrategy: Joi.alternatives().try(
    Joi.string().valid(...scoringStrategyValues),
    Joi.array().items(Joi.string().valid(...scoringStrategyValues)).min(1)
  ).required()
    .messages({
      'alternatives.types': 'Scoring strategy must be a valid strategy string or array of strategies (keyword, semantic, llm-judge)',
    }),
  passThreshold: Joi.number().min(0).max(1).optional(),
  suite: Joi.string().optional(),
});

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
});
