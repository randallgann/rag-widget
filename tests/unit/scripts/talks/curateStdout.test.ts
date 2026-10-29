import { describe, it, expect } from '@jest/globals';
import { spawnSync } from 'child_process';
import path from 'path';

/**
 * TC3 rider (TALKS_COLLECTION_PLAN.md §11.2.9a): talks-curate's CSV goes to a pipe
 * (kubectl exec ... > talks.csv). process.exit() ended the process with that output still
 * buffered, cutting it off; `finish` sets process.exitCode and lets Node exit once stdout has
 * drained. A real child process writes 4 MB to a pipe, then finishes with code 3: every byte
 * arrives, and so does the code.
 */

const CURATE = path.resolve(__dirname, '../../../../src/scripts/talks-curate.ts');

it('finish: a 4 MB stdout through a pipe arrives whole, with the exit code', () => {
  const script = `
    const { finish } = require(${JSON.stringify(CURATE)});
    process.stdout.write('x'.repeat(4 * 1024 * 1024) + '\\nEND\\n');
    finish(Promise.resolve(3));
  `;
  const child = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', script], {
    cwd: path.resolve(__dirname, '../../../..'),
    env: { PATH: process.env.PATH, NODE_OPTIONS: '--max-old-space-size=256' },
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    timeout: 60_000,
  });
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(3);
  expect(child.stdout.length).toBe(4 * 1024 * 1024 + '\nEND\n'.length);
  expect(child.stdout.endsWith('\nEND\n')).toBe(true);
}, 90_000);

describe('the CLI entry', () => {
  it('uses finish (process.exitCode), never process.exit', async () => {
    const source = (await import('fs')).readFileSync(CURATE, 'utf8');
    expect(source).toContain('void finish(main());');
    expect(source).not.toContain('process.exit(code)');
  });
});
