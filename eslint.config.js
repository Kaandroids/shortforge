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
// links/schema.ts needs the users table for its foreign key, and nothing else of accounts.
const accountsModuleExceptSchema = {
  regex: '(^|/)accounts(/|$)(?!(index|schema)\\.js$)',
  message: 'links/schema.ts may import only accounts/schema.js and the accounts index.',
};
const linksModule = {
  regex: '(^|/)links(/|$)(?!index\\.js$)',
  message: 'Import the links module only through its index.js.',
};
const linksAtAll = {
  group: ['**/links', '**/links/**'],
  message: 'This module must not import links: that would be an import cycle.',
};
// links/schema.ts needs nothing of stats, but stats/schema.ts needs the links table for its foreign keys.
const linksModuleExceptSchema = {
  regex: '(^|/)links(/|$)(?!(index|schema)\\.js$)',
  message: 'stats/schema.ts may import only links/schema.js and the links index.',
};
const statsModule = {
  regex: '(^|/)stats(/|$)(?!index\\.js$)',
  message: 'Import the stats module only through its index.js.',
};
const statsAtAll = {
  group: ['**/stats', '**/stats/**'],
  message: 'This module must not import stats: that would be an import cycle.',
};
const redirectModule = {
  regex: '(^|/)redirect(/|$)(?!index\\.js$)',
  message: 'Import the redirect module only through its index.js.',
};
const redirectAtAll = {
  group: ['**/redirect', '**/redirect/**'],
  message: 'This module must not import redirect: that would be an import cycle.',
};
// Replacing a library touches only the file that wraps it (docs/adr/0021).
const userAgentLibraries = {
  group: ['bowser', 'isbot'],
  message: 'bowser and isbot are imported only by src/server/stats/fields.ts.',
};
const countryLibrary = {
  group: ['maxmind'],
  message:
    'maxmind is imported only by src/server/stats/country-db.ts and country-file.ts (and test fixtures).',
};
const importerModule = {
  regex: '(^|/)importer(/|$)(?!index\\.js$)',
  message: 'Import the importer module only through its index.js.',
};
const importerAtAll = {
  group: ['**/importer', '**/importer/**'],
  message: 'This module must not import the importer: only commands, cli.ts and compose.ts do.',
};
const operationsModule = {
  regex: '(^|/)operations(/|$)(?!index\\.js$)',
  message: 'Import the operations module only through its index.js.',
};
const appAtAll = {
  group: ['**/app.js', '**/cli.js'],
  message: 'Modules must not import app.ts or cli.ts: they are the composition roots.',
};
// Only the importer's source.ts reads a YOURLS database (docs/adr/0016).
const mysqlLibrary = {
  group: ['mysql2', 'mysql2/*'],
  message:
    'mysql2 is imported only by src/server/importer/source.ts (and the test fixtures and scripts).',
};
// A statement-sending seam on the source connection, for tests only.
const sourceTestSeam = {
  group: ['**/importer/source.js', './source.js'],
  importNamePattern: '^openYourlsSourceForTest$',
  message: 'openYourlsSourceForTest is a test seam: production code must not import it.',
};
const composeAndCommands = {
  group: ['**/compose.js', '**/commands', '**/commands/**'],
  message: 'The importer must not import compose.ts or the operator commands.',
};
// Configuration comes from the environment only: no configuration file is read or written. The
// accounts module touches no file either: credentials and sessions live in the database.
const fileSystem = {
  group: ['fs', 'fs/*', 'node:fs', 'node:fs/*'],
  message:
    'config.ts, startup.ts and the accounts module never read or write a file: configuration comes from the environment, accounts from the database.',
};
// Settings are read where they are used; a redirect never reads them.
const settingsFunctions = {
  group: ['**/operations', '**/operations/index.js'],
  importNamePattern: '^(getSetting|setSetting|deleteSetting|validateAllSettings)$',
  message: 'The redirect module never reads or writes settings.',
};
const serverFromShared = {
  group: ['**/server', '**/server/**', '**/web', '**/web/**'],
  message: 'src/shared may import only zod and other src/shared files.',
};
const serverFromWeb = {
  group: ['**/server', '**/server/**'],
  message: 'The admin app may import only src/shared from the server side.',
};

/**
 * One `no-restricted-imports` block; `ignores` keeps the groups disjoint. The library rules are
 * added to every block, except those a block lists in `allow` (`'userAgent'`, `'country'` or `'mysql'`).
 */
function importRule(files, patterns, ignores = [], allow = []) {
  const libraries = [
    ...(allow.includes('userAgent') ? [] : [userAgentLibraries]),
    ...(allow.includes('country') ? [] : [countryLibrary]),
    ...(allow.includes('mysql') ? [] : [mysqlLibrary]),
  ];
  // Every block that leaves out the test files is production code.
  const production = ignores.includes('src/server/test/**');
  const seams = production ? [sourceTestSeam] : [];
  return {
    files,
    ignores,
    rules: {
      'no-restricted-imports': ['error', { patterns: [...patterns, ...libraries, ...seams] }],
    },
  };
}
const testFiles = ['src/**/*.test.ts', 'src/**/*.test.tsx'];
const productionIgnores = [...testFiles, 'src/server/test/**'];
const mysqlTestFiles = ['src/server/test/yourls.ts', 'src/server/test/fake-mysql.ts'];

// Every visible text of the admin app comes from the string catalogue (src/shared/strings.ts), and
// the app navigates through the router only (docs/design/M2-accounts-and-setup.md, "Screens").
const visibleAttributes =
  '/^(label|placeholder|title|alt|description|error|content|confirmLabel|aria-label|aria-description|aria-roledescription)$/';
const inlineTextMessage =
  'Visible text comes from the string catalogue: use t() from src/shared/strings.ts.';
// A text chosen by a condition: {x ? 'A' : 'B'} and {x && 'A'}, up to three levels deep.
const textLiteral = ':matches(Literal[value=/\\S/], TemplateLiteral)';
const conditionalText = (root) =>
  [1, 2, 3].map((depth) => ({
    selector: `${root} ${'> :matches(ConditionalExpression, LogicalExpression) '.repeat(depth)}> ${textLiteral}`,
    message: inlineTextMessage,
  }));
const inlineText = [
  ...conditionalText(':matches(JSXElement, JSXFragment) > JSXExpressionContainer'),
  ...conditionalText(`JSXAttribute[name.name=${visibleAttributes}] > JSXExpressionContainer`),
  // <p>Some text</p>
  { selector: 'JSXText[value=/\\S/]', message: inlineTextMessage },
  // <p>{'Some text'}</p> and <p>{`Some ${text}`}</p>
  {
    selector: ':matches(JSXElement, JSXFragment) > JSXExpressionContainer > Literal[value=/\\S/]',
    message: inlineTextMessage,
  },
  {
    selector: ':matches(JSXElement, JSXFragment) > JSXExpressionContainer > TemplateLiteral',
    message: inlineTextMessage,
  },
  // <TextInput label="Name" />, label={'Name'} and label={`Name`}
  {
    selector: `JSXAttribute[name.name=${visibleAttributes}] > Literal[value=/\\S/]`,
    message: inlineTextMessage,
  },
  {
    selector: `JSXAttribute[name.name=${visibleAttributes}] > JSXExpressionContainer > :matches(Literal[value=/\\S/], TemplateLiteral)`,
    message: inlineTextMessage,
  },
  {
    selector: "AssignmentExpression[left.object.name='window'][left.property.name='location']",
    message: 'Navigate through the router (useNavigate), not window.location.',
  },
  {
    selector:
      "AssignmentExpression[left.property.name='href'][left.object.property.name='location']",
    message: 'Navigate through the router (useNavigate), not window.location.',
  },
  {
    selector:
      ":matches(CallExpression[callee.object.name='location'], CallExpression[callee.object.property.name='location'])[callee.property.name=/^(assign|replace|reload)$/]",
    message: 'Navigate through the router (useNavigate), not window.location.',
  },
];

const operationsPatterns = [
  importerAtAll,
  testCode,
  apiAtAll,
  accountsAtAll,
  linksAtAll,
  statsAtAll,
  redirectAtAll,
  appAtAll,
];
const environmentOnlyFiles = [
  'src/server/operations/config.ts',
  'src/server/operations/startup.ts',
];

const boundaryConfigs = [
  // Catch-alls first, so that a new module folder such as src/server/links is covered without
  // editing this file; the specific blocks below override them for their own files.
  // The module patterns apply to the server only: the admin app has folders of the same names.
  importRule(['src/**/*.{ts,tsx}'], [testCode], productionIgnores),
  importRule(
    ['src/server/**/*.ts'],
    [
      importerModule,
      testCode,
      apiModule,
      operationsModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectModule,
    ],
    productionIgnores,
  ),
  // links/schema.ts alone may import accounts/schema.js, so that drizzle-kit loads the schema
  // files and nothing else of the application.
  importRule(
    ['src/server/links/schema.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      accountsModuleExceptSchema,
      linksModule,
      statsAtAll,
      redirectAtAll,
    ],
    productionIgnores,
  ),
  importRule(
    ['src/server/**/*.test.ts', 'src/server/test/**/*.ts'],
    [
      importerModule,
      apiModule,
      operationsModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectModule,
    ],
    mysqlTestFiles,
    ['country'],
  ),
  importRule(['src/server/operations/**/*.ts'], operationsPatterns, [
    ...productionIgnores,
    ...environmentOnlyFiles,
  ]),
  importRule(environmentOnlyFiles, [...operationsPatterns, fileSystem], productionIgnores),
  importRule(
    ['src/server/api/**/*.ts'],
    [
      importerAtAll,
      testCode,
      operationsModule,
      accountsAtAll,
      linksAtAll,
      statsAtAll,
      redirectAtAll,
      appAtAll,
    ],
    productionIgnores,
  ),
  importRule(
    ['src/server/accounts/**/*.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      linksAtAll,
      statsAtAll,
      redirectAtAll,
      appAtAll,
      fileSystem,
    ],
    productionIgnores,
  ),
  importRule(
    ['src/server/links/**/*.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      accountsModule,
      linksModule,
      statsAtAll,
      redirectAtAll,
    ],
    [...productionIgnores, 'src/server/links/schema.ts'],
  ),
  // stats reads links through its index, and its schema file alone also the links schema.
  importRule(
    ['src/server/stats/**/*.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      accountsAtAll,
      linksModule,
      redirectAtAll,
      appAtAll,
    ],
    [
      ...productionIgnores,
      'src/server/stats/schema.ts',
      'src/server/stats/fields.ts',
      'src/server/stats/country-db.ts',
      'src/server/stats/country-file.ts',
    ],
  ),
  importRule(
    ['src/server/stats/schema.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      accountsAtAll,
      linksModuleExceptSchema,
      redirectAtAll,
      appAtAll,
    ],
    productionIgnores,
  ),
  importRule(
    ['src/server/stats/fields.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      accountsAtAll,
      linksModule,
      redirectAtAll,
      appAtAll,
    ],
    productionIgnores,
    ['userAgent'],
  ),
  importRule(
    ['src/server/stats/country-db.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      accountsAtAll,
      linksModule,
      redirectAtAll,
      appAtAll,
    ],
    productionIgnores,
    ['country'],
  ),
  // redirect reads links and writes clicks through their indexes only, and uses api only for
  // the in-memory counter of its click cap. It never reads settings.
  importRule(
    ['src/server/redirect/**/*.ts'],
    [
      importerAtAll,
      testCode,
      apiModule,
      operationsModule,
      accountsAtAll,
      linksModule,
      statsModule,
      appAtAll,
      settingsFunctions,
    ],
    productionIgnores,
  ),
  // The Docker `country` stage runs this file with nothing else of the source.
  importRule(
    ['src/server/stats/country-file.ts'],
    [
      {
        regex: '^(?!node:|maxmind$)',
        message: 'country-file.ts imports only node:* and maxmind, so the Docker stage can run it.',
      },
    ],
    productionIgnores,
    ['country'],
  ),
  importRule(
    ['src/server/*.ts'],
    [
      importerModule,
      testCode,
      operationsModule,
      apiModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectModule,
    ],
    productionIgnores,
  ),
  // The operator commands combine modules, so they reach each one through its index only.
  importRule(
    ['src/server/commands/**/*.ts'],
    [
      importerModule,
      testCode,
      operationsModule,
      apiModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectModule,
      appAtAll,
    ],
    productionIgnores,
  ),
  importRule(['src/shared/**/*.ts'], [testCode, serverFromShared], testFiles),
  importRule(['src/web/**/*.{ts,tsx}'], [testCode, serverFromWeb], testFiles),
  {
    files: ['src/web/**/*.{ts,tsx}'],
    ignores: testFiles,
    rules: { 'no-restricted-syntax': ['error', ...inlineText] },
  },
  // Test files may import test code, but still not the inside of another module.
  importRule(
    ['src/server/operations/**/*.test.ts'],
    [importerModule, apiModule, accountsModule, linksModule, statsModule, redirectModule],
    [],
    ['country'],
  ),
  importRule(
    ['src/server/api/**/*.test.ts'],
    [importerModule, operationsModule, accountsModule, linksModule, statsModule, redirectModule],
    [],
    ['country'],
  ),
  importRule(
    ['src/server/accounts/**/*.test.ts'],
    [importerModule, apiModule, operationsModule, linksModule, statsModule, redirectModule],
    [],
    ['country'],
  ),
  importRule(
    ['src/server/stats/**/*.test.ts'],
    [importerModule, apiModule, operationsModule, accountsModule, linksModule, redirectModule],
    [],
    ['country'],
  ),
  importRule(
    ['src/server/redirect/**/*.test.ts'],
    [importerModule, apiModule, operationsModule, accountsModule, linksModule, statsModule],
    [],
    ['country'],
  ),
  importRule(
    ['src/server/*.test.ts', 'src/server/test/**/*.ts'],
    [
      importerModule,
      operationsModule,
      apiModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectModule,
    ],
    mysqlTestFiles,
    ['country'],
  ),
  // The YOURLS fixture and the fake server of the importer tests talk to MySQL themselves.
  importRule(
    mysqlTestFiles,
    [
      importerModule,
      apiModule,
      operationsModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectModule,
    ],
    [],
    ['country', 'mysql'],
  ),
  // The importer reaches every other module through its index only; mysql2 only in source.ts.
  importRule(
    ['src/server/importer/**/*.ts'],
    [
      testCode,
      apiModule,
      operationsModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectAtAll,
      appAtAll,
      composeAndCommands,
    ],
    [...productionIgnores, 'src/server/importer/source.ts'],
  ),
  importRule(
    ['src/server/importer/source.ts'],
    [
      testCode,
      apiModule,
      operationsModule,
      accountsModule,
      linksModule,
      statsModule,
      redirectAtAll,
      appAtAll,
      composeAndCommands,
    ],
    [],
    ['mysql'],
  ),
  importRule(
    ['src/server/importer/**/*.test.ts'],
    [apiModule, operationsModule, accountsModule, linksModule, statsModule, redirectModule],
    [],
    ['country'],
  ),
  // The release check runs the image from the outside: of the application's source it uses only
  // the YOURLS data generator (docs/design/M5-importer-and-release.md, "Import rules").
  {
    files: ['scripts/release-check.ts', 'scripts/release-check/**/*.ts'],
    ignores: ['scripts/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)src/(?!server/test/yourls-data\\.js$)',
              message:
                'The release check imports only the data generator of src/server/test/yourls-data.ts.',
            },
          ],
        },
      ],
    },
  },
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
