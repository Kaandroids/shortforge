import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// Import boundaries between the modules (docs/design/M1-foundation.md, "Import rules").
const testCode = {
  group: ['**/test/*', '**/test/**'],
  message: 'Test code may be imported only by *.test.ts files and by src/server/test.',
};
const apiModule = {
  regex: '(^|/)api(/|$)(?!index\\.js$)',
  message: 'Import the api module only through its index.js.',
};
const apiAtAll = {
  group: ['**/api', '**/api/**'],
  message: 'operations must not import api: that would be an import cycle.',
};
const accountsModule = {
  regex: '(^|/)accounts(/|$)(?!index\\.js$)',
  message: 'Import the accounts module only through its index.js.',
};
const accountsAtAll = {
  group: ['**/accounts', '**/accounts/**'],
  message: 'This module must not import accounts: that would be an import cycle.',
};
const operationsModule = {
  regex: '(^|/)operations(/|$)(?!index\\.js$)',
  message: 'Import the operations module only through its index.js.',
};
const appAtAll = {
  group: ['**/app.js', '**/cli.js'],
  message: 'Modules must not import app.ts or cli.ts: they are the composition roots.',
};
const serverFromShared = {
  group: ['**/server', '**/server/**', '**/web', '**/web/**'],
  message: 'src/shared may import only zod and other src/shared files.',
};
const serverFromWeb = {
  group: ['**/server', '**/server/**'],
  message: 'The admin app may import only src/shared from the server side.',
};

/** One `no-restricted-imports` block; `ignores` keeps the groups disjoint. */
function importRule(files, patterns, ignores = []) {
  return { files, ignores, rules: { 'no-restricted-imports': ['error', { patterns }] } };
}
const testFiles = ['src/**/*.test.ts', 'src/**/*.test.tsx'];
const productionIgnores = [...testFiles, 'src/server/test/**'];

const boundaryConfigs = [
  // Catch-alls first, so that a new module folder such as src/server/links is covered without
  // editing this file; the specific blocks below override them for their own files.
  // The module patterns apply to the server only: the admin app has folders of the same names.
  importRule(['src/**/*.{ts,tsx}'], [testCode], productionIgnores),
  importRule(
    ['src/server/**/*.ts'],
    [testCode, apiModule, operationsModule, accountsModule],
    productionIgnores,
  ),
  importRule(
    ['src/server/**/*.test.ts', 'src/server/test/**/*.ts'],
    [apiModule, operationsModule, accountsModule],
  ),
  importRule(
    ['src/server/operations/**/*.ts'],
    [testCode, apiAtAll, accountsAtAll, appAtAll],
    productionIgnores,
  ),
  importRule(
    ['src/server/api/**/*.ts'],
    [testCode, operationsModule, accountsAtAll, appAtAll],
    productionIgnores,
  ),
  importRule(
    ['src/server/accounts/**/*.ts'],
    [testCode, apiModule, operationsModule, appAtAll],
    productionIgnores,
  ),
  importRule(
    ['src/server/*.ts'],
    [testCode, operationsModule, apiModule, accountsModule],
    productionIgnores,
  ),
  importRule(['src/shared/**/*.ts'], [testCode, serverFromShared], testFiles),
  importRule(['src/web/**/*.{ts,tsx}'], [testCode, serverFromWeb], testFiles),
  // Test files may import test code, but still not the inside of another module.
  importRule(['src/server/operations/**/*.test.ts'], [apiModule, accountsModule]),
  importRule(['src/server/api/**/*.test.ts'], [operationsModule, accountsModule]),
  importRule(['src/server/accounts/**/*.test.ts'], [apiModule, operationsModule]),
  importRule(
    ['src/server/*.test.ts', 'src/server/test/**/*.ts'],
    [operationsModule, apiModule, accountsModule],
  ),
  importRule(['src/shared/**/*.test.ts'], [serverFromShared]),
  importRule(['src/web/**/*.test.{ts,tsx}'], [serverFromWeb]),
  {
    files: ['src/server/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...['request', 'req'].flatMap((object) =>
          ['protocol', 'host', 'hostname', 'raw'].map((property) => ({
            object,
            property,
            message: 'Use config.publicUrl for the site origin; the request is not a source of it.',
          })),
        ),
        ...['hijack', 'raw'].map((property) => ({
          object: 'reply',
          property,
          message: 'Answer through reply.send so that every response passes the onSend hooks.',
        })),
      ],
    },
  },
  {
    files: ['src/server/**/*.ts'],
    ignores: productionIgnores,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...['host', 'x-forwarded-host', 'x-forwarded-proto'].flatMap((header) =>
          [
            `MemberExpression[computed=false][property.name='${header}']`,
            `MemberExpression[computed=true][property.value='${header}']`,
          ].map((member) => ({
            selector: `${member}:matches([object.property.name='headers'], [object.name='headers'])`,
            message:
              'Use config.publicUrl for the site origin; request headers are not a source of it.',
          })),
        ),
      ],
    },
  },
];

export default tseslint.config(
  {
    ignores: [
      'dist',
      'coverage',
      'playwright-report',
      'test-results',
      'node_modules',
      'src/web/public',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['src/web/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ['src/server/**/*.ts', 'e2e/**/*.ts', '*.config.ts'],
    languageOptions: { globals: globals.node },
  },
  ...boundaryConfigs,
  {
    files: ['eslint.config.js'],
    ...tseslint.configs.disableTypeChecked,
  },
);
