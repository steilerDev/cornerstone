import type { Config } from 'jest';

const isCI = process.env.CI === 'true';

const baseConfig = {
  preset: 'ts-jest/presets/default-esm',
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '\\.module\\.css$': 'identity-obj-proxy',
    '\\.css$': '<rootDir>/client/src/test/styleMock.js',
  },
  // Transpile-only: ts-jest no longer type-checks per file (#2431, ~3x faster). Test and source
  // types are checked by `npm run typecheck` (server/client tsc --noEmit, shared tsc build,
  // tsconfig.mocks.json for __mocks__), which the Static Analysis "Type check" step runs.
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        useESM: true,
        diagnostics: false,
        tsconfig: {
          module: 'ESNext',
          moduleResolution: 'bundler',
          esModuleInterop: true,
          jsx: 'react-jsx',
          isolatedModules: true,
        },
      },
    ],
  },
  collectCoverageFrom: [
    'server/src/**/*.ts',
    'client/src/**/*.{ts,tsx}',
    'shared/src/**/*.ts',
    '!**/*.test.ts',
    '!**/*.test.tsx',
    '!**/types/**',
    '!**/dist/**',
    '!**/test/**',
  ],
};

const config: Config = {
  // Locally, use up to 2 workers and recycle when heap exceeds 512 MB.
  // CI auto-detects workers (GitHub Actions sets CI=true).
  ...(isCI ? {} : { maxWorkers: 2, workerIdleMemoryLimit: '512M' }),
  // Give workers 2 s to release file-watchers and jsdom handles after tests
  // complete before force-killing. The 500 ms default is too tight in the
  // resource-constrained sandbox and produces spurious "worker failed to exit
  // gracefully" warnings; 2000 ms lets legitimate cleanup finish while still
  // bounding true hangs.
  workerGracefulExitTimeout: 2000,
  // Packs `--shard` buckets by recorded file runtime (scripts/jest-timings.json)
  // instead of path hash, and starts the longest files first. See the file header.
  testSequencer: '<rootDir>/scripts/jest-shard-sequencer.mjs',
  projects: [
    {
      ...baseConfig,
      displayName: 'server',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/server/src/**/*.test.ts'],
      setupFilesAfterEnv: ['<rootDir>/server/src/test/setupTests.ts'],
      transform: {
        '^.+\\.tsx?$': [
          'ts-jest',
          {
            useESM: true,
            diagnostics: false,
            tsconfig: {
              module: 'NodeNext',
              moduleResolution: 'NodeNext',
              esModuleInterop: true,
              isolatedModules: true,
            },
          },
        ],
      },
    },
    {
      ...baseConfig,
      displayName: 'client',
      testEnvironment: 'jsdom',
      testMatch: ['<rootDir>/client/src/**/*.test.{ts,tsx}'],
      moduleNameMapper: {
        ...baseConfig.moduleNameMapper,
        '^@cornerstone/shared/reportPdf$': '<rootDir>/shared/src/reportPdf/index.ts',
        '^@cornerstone/shared$': '<rootDir>/shared/src/index.ts',
        '^nanoid$': '<rootDir>/client/src/test/nanoidMock.cjs',
        // Konva requires node-canvas (native binary, project policy forbids it).
        // Stub both for tests; real Konva loads in the browser build.
        '^konva$': '<rootDir>/__mocks__/konva.ts',
        '^react-konva$': '<rootDir>/__mocks__/react-konva.ts',
      },
      setupFilesAfterEnv: ['<rootDir>/client/src/test/setupTests.ts'],
      transformIgnorePatterns: ['node_modules/(?!@testing-library)'],
      // Define webpack globals so tests don't need the webpack build pipeline
      globals: {
        __APP_VERSION__: '0.0.0-test',
      },
      transform: {
        '^.+\\.tsx?$': [
          'ts-jest',
          {
            useESM: true,
            diagnostics: false,
            tsconfig: {
              module: 'ESNext',
              moduleResolution: 'bundler',
              esModuleInterop: true,
              jsx: 'react-jsx',
              resolveJsonModule: true,
              isolatedModules: true,
              types: ['jest', '@testing-library/jest-dom'],
            },
          },
        ],
      },
    },
    {
      ...baseConfig,
      displayName: 'shared',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/shared/src/**/*.test.ts'],
      transform: {
        '^.+\\.tsx?$': [
          'ts-jest',
          {
            useESM: true,
            tsconfig: {
              module: 'ESNext',
              moduleResolution: 'bundler',
              esModuleInterop: true,
              jsx: 'react-jsx',
              resolveJsonModule: true,
            },
          },
        ],
      },
    },
  ],
};

export default config;
