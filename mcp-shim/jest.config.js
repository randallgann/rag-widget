module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests/'],
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      tsconfig: {
        module: 'node16',
        moduleResolution: 'node16',
        target: 'ES2020',
        isolatedModules: true,
        esModuleInterop: true,
        strict: true,
      },
    }],
  },
  moduleFileExtensions: ['ts', 'js', 'json', 'node'],
};
