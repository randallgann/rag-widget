module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  plugins: ['@typescript-eslint'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
  ],
  env: {
    node: true,
    browser: true,
    es2021: true,
  },
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: {
      jsx: true,
    },
  },
  ignorePatterns: [
    'dist/',
    'node_modules/',
    'public/',
    'coverage/',
    'widget/',
    '*.js',
    '!.eslintrc.js',
  ],
  rules: {
    // Align with CLAUDE.md: avoid any when possible (warn for gradual adoption)
    '@typescript-eslint/no-explicit-any': 'warn',

    // Align with CLAUDE.md: unused parameters prefixed with underscore
    '@typescript-eslint/no-unused-vars': ['error', {
      argsIgnorePattern: '^_',
      varsIgnorePattern: '^_',
    }],

    // Allow require() for CommonJS compatibility
    '@typescript-eslint/no-require-imports': 'off',

  },
};
