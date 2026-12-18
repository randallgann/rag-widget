module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src/', '<rootDir>/tests/'],
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
  },
  testRegex: '(/tests/.*|(\\.|/)(test|spec))\\.tsx?$',
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  moduleNameMapper: {
    '@/(.*)': '<rootDir>/src/$1',
  },
  // Use jsdom for React component tests, node for everything else
  testEnvironmentOptions: {
    customExportConditions: ['node', 'node-addons'],
  },
  projects: [
    {
      displayName: 'node',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/**/*.test.ts'],
      // TEST_FLAKES R8: test servers bind 127.0.0.1, so a local process on a loopback port cannot answer for them.
      setupFiles: ['<rootDir>/tests/setupLoopbackListen.ts'],
      moduleNameMapper: {
        '@/(.*)': '<rootDir>/src/$1',
      },
      transform: {
        '^.+\\.tsx?$': 'ts-jest',
      },
    },
    {
      displayName: 'jsdom',
      testEnvironment: 'jsdom',
      testMatch: ['<rootDir>/tests/**/*.test.tsx'],
      moduleNameMapper: {
        '@/(.*)': '<rootDir>/src/$1',
      },
      transform: {
        '^.+\\.tsx?$': 'ts-jest',
      },
      setupFilesAfterEnv: ['<rootDir>/tests/setupTests.ts'],
    },
  ],
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
  ],
  coveragePathIgnorePatterns: [
    '/node_modules/',
    '/dist/',
  ],
  // A RATCHET FLOOR, not the goal.
  //
  // This said 70 for a long time and was never once enforced: CI died at `npm ci` (node 18 vs
  // engines >=22) long before it reached coverage, so the gate was decorative. Real coverage is
  // ~20%. Setting the floor just below today's actual makes the gate MEAN something immediately:
  // it cannot be met by accident, and it cannot silently slide backwards.
  //
  // Raise these numbers as coverage rises. Never lower them. 70 remains the target.
  coverageThreshold: {
    global: {
      statements: 19, // actual 20.01
      branches: 15,   // actual 15.80
      lines: 19,      // actual 19.90
      functions: 14,  // actual 14.18
    },
  },
};