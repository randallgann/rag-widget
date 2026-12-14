import { describe, it, expect } from '@jest/globals';
import {
  createScenarioSchema,
  updateScenarioSchema,
  fileScenarioSchema,
  createSuiteSchema,
  updateSuiteSchema,
  triggerRunSchema,
} from '@/api/middlewares/validate';

// EVAL_FIX_1 R6/R7: judge prompt placeholders, the faithfulness-only exception, min pass rate, trials.

const QUESTION = 'How many retries does the client make?';
const messages = (result: { error?: { details: Array<{ message: string }> } }) =>
  (result.error?.details || []).map(d => d.message);

describe('judgePrompt placeholders (R7)', () => {
  it('accepts a prompt with all three placeholders', () => {
    const r = createSuiteSchema.validate({ name: 'S', judgePrompt: 'Q {question} E {expectedAnswer} R {response}' });
    expect(r.error).toBeUndefined();
  });

  it('names the missing placeholders', () => {
    const r = createSuiteSchema.validate({ name: 'S', judgePrompt: 'Grade {response} for {question}' }, { abortEarly: false });
    expect(messages(r)).toEqual(['Judge prompt is missing placeholder(s): {expectedAnswer}']);
  });

  it('applies on update too, and lists every missing one', () => {
    const r = updateSuiteSchema.validate({ judgePrompt: 'Grade it' }, { abortEarly: false });
    expect(messages(r)).toEqual(['Judge prompt is missing placeholder(s): {question}, {expectedAnswer}, {response}']);
  });

  it('leaves an empty or null prompt alone (the default rubric applies)', () => {
    expect(createSuiteSchema.validate({ name: 'S', judgePrompt: '' }).error).toBeUndefined();
    expect(updateSuiteSchema.validate({ judgePrompt: null }).error).toBeUndefined();
  });
});

describe('minPassRate (R7)', () => {
  it('accepts 0..1 and rejects anything outside', () => {
    expect(createSuiteSchema.validate({ name: 'S', minPassRate: 0.67 }).error).toBeUndefined();
    expect(updateSuiteSchema.validate({ minPassRate: 0 }).error).toBeUndefined();
    expect(updateSuiteSchema.validate({ minPassRate: 1.01 }).error).toBeDefined();
    expect(updateSuiteSchema.validate({ minPassRate: -0.1 }).error).toBeDefined();
  });
});

describe('expected answers and the faithfulness-only exception (R7)', () => {
  it('allows no expected answers when faithfulness is the only strategy', () => {
    const r = createScenarioSchema.validate({ question: QUESTION, expectedAnswers: [], scoringStrategy: ['faithfulness'] });
    expect(r.error).toBeUndefined();
  });

  it.each([[['keyword']], [['llm-judge']], [['semantic']], [['faithfulness', 'llm-judge']]])(
    'requires an expected answer for %j',
    (scoringStrategy) => {
      const r = createScenarioSchema.validate({ question: QUESTION, expectedAnswers: [], scoringStrategy });
      expect(messages(r)).toEqual(['At least one expected answer is required, unless faithfulness is the only scoring strategy']);
    }
  );

  it('accepts faithfulness beside other strategies when answers are given', () => {
    const r = createScenarioSchema.validate({
      question: QUESTION, expectedAnswers: ['Three'], scoringStrategy: ['keyword', 'faithfulness'],
    });
    expect(r.error).toBeUndefined();
  });

  it('on update, empty answers need faithfulness-only in the same request', () => {
    expect(updateScenarioSchema.validate({ expectedAnswers: [] }).error).toBeDefined();
    expect(updateScenarioSchema.validate({ expectedAnswers: [], scoringStrategy: ['faithfulness'] }).error).toBeUndefined();
  });

  it('applies to file scenarios, where the strategy may be a single string', () => {
    expect(fileScenarioSchema.validate({ question: QUESTION, expectedAnswers: [], scoringStrategy: 'faithfulness' }).error).toBeUndefined();
    expect(fileScenarioSchema.validate({ question: QUESTION, expectedAnswers: [], scoringStrategy: 'keyword' }).error).toBeDefined();
  });

  it('rejects an unknown strategy and names all four', () => {
    const r = createScenarioSchema.validate({ question: QUESTION, expectedAnswers: ['x'], scoringStrategy: ['vibes'] });
    expect(messages(r)[0]).toContain('keyword, semantic, llm-judge, faithfulness');
  });
});

describe('trials (R6)', () => {
  const suiteIds = ['9b2f1c3e-1d2a-4b5c-8d9e-0f1a2b3c4d5e'];

  it('defaults to 1', () => {
    expect(triggerRunSchema.validate({ suiteIds }).value.trials).toBe(1);
  });

  it('accepts 1..5 and rejects 0, 6 and fractions', () => {
    expect(triggerRunSchema.validate({ suiteIds, trials: 5 }).error).toBeUndefined();
    expect(triggerRunSchema.validate({ suiteIds, trials: 0 }).error).toBeDefined();
    expect(triggerRunSchema.validate({ suiteIds, trials: 6 }).error).toBeDefined();
    expect(triggerRunSchema.validate({ suiteIds, trials: 2.5 }).error).toBeDefined();
  });
});
