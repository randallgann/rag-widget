import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { createLogger } from '../../../src/utils/logger';

describe('createLogger - development mode', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    process.env.NODE_ENV = 'development';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.NODE_ENV = originalEnv;
  });

  it('debug outputs to console.log in development', () => {
    const logger = createLogger('TEST');
    logger.debug('msg');
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('[TEST DEBUG] msg'),
      expect.anything()
    );
  });

  it('info outputs to console.log in development', () => {
    const logger = createLogger('TEST');
    logger.info('msg');
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('[TEST INFO] msg'),
      expect.anything()
    );
  });

  it('error outputs to console.error in development', () => {
    const logger = createLogger('TEST');
    logger.error('msg');
    expect(console.error).toHaveBeenCalled();
  });
});

describe('createLogger - production mode', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    process.env.NODE_ENV = 'production';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.NODE_ENV = originalEnv;
  });

  it('debug produces no output in production', () => {
    const logger = createLogger('TEST');
    logger.debug('msg');
    expect(console.log).not.toHaveBeenCalled();
  });

  it('info produces no output in production', () => {
    const logger = createLogger('TEST');
    logger.info('msg');
    expect(console.log).not.toHaveBeenCalled();
  });

  it('error outputs to console.error in production', () => {
    const logger = createLogger('TEST');
    logger.error('msg');
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('[TEST ERROR] msg'),
      expect.anything()
    );
  });
});
