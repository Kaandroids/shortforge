import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// Runs the project's real ESLint configuration on in-memory files, without type information
// (the fixtures are not part of any TypeScript project).
const eslint = new ESLint({
  cwd: process.cwd(),
  overrideConfig: [
    { languageOptions: { parserOptions: { projectService: false } } },
    { files: ['**/*.ts', '**/*.tsx'], ...tseslint.configs.disableTypeChecked },
  ],
});

async function rules(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  // Only the boundary rules count here; a fixture may break other rules, such as unused variables.
  const ids = (result?.messages ?? []).map((message) => message.ruleId ?? 'parse-error');
  return [...new Set(ids.filter((id) => id === 'parse-error' || id.startsWith('no-restricted-')))];
}

const restricted = ['no-restricted-imports'];
const clean: string[] = [];

describe('module boundaries', () => {
  it.each([
    [
      'a deep import of operations from api',
      'src/server/api/a.ts',
      "import '../operations/database.js';",
    ],
    [
      'a deep import of operations from app.ts',
      'src/server/app.ts',
      "import './operations/http/health.js';",
    ],
    ['a deep import of api from cli.ts', 'src/server/cli.ts', "import './api/register.js';"],
    [
      'a deep api import from a folder not listed',
      'src/server/links/a.ts',
      "import '../api/register.js';",
    ],
    [
      'a command deep-importing accounts',
      'src/server/commands/a.ts',
      "import '../accounts/users.js';",
    ],
    ['a command importing app.ts', 'src/server/commands/a.ts', "import '../app.js';"],
    ['a command importing test code', 'src/server/commands/a.ts', "import '../test/config.js';"],
    ['operations importing api', 'src/server/operations/a.ts', "import '../api/index.js';"],
    [
      'operations importing api from a subfolder',
      'src/server/operations/http/a.ts',
      "import '../../api/index.js';",
    ],
    ['operations importing app.ts', 'src/server/operations/a.ts', "import '../app.js';"],
    ['operations importing cli.ts', 'src/server/operations/a.ts', "import '../cli.js';"],
    ['api importing app.ts', 'src/server/api/a.ts', "import '../app.js';"],
    ['a production file importing test code', 'src/server/api/a.ts', "import '../test/auth.js';"],
    ['operations importing test code', 'src/server/operations/a.ts', "import '../test/config.js';"],
    ['app.ts importing test code', 'src/server/app.ts', "import './test/app.js';"],
    ['the admin app importing test code', 'src/web/a.tsx', "import '../server/test/app.js';"],
    [
      'a test helper deep-importing a module',
      'src/server/test/a.ts',
      "import '../operations/config.js';",
    ],
    [
      'a test deep-importing another module',
      'src/server/api/a.test.ts',
      "import '../operations/config.js';",
    ],
    [
      'a deep import from a folder not listed',
      'src/server/links/a.ts',
      "import '../operations/database.js';",
    ],
    ['test code from a folder not listed', 'src/server/links/a.ts', "import '../test/auth.js';"],
    [
      'a deep import into accounts from another module',
      'src/server/links/a.ts',
      "import '../accounts/users.js';",
    ],
    [
      'a deep import into accounts from app.ts',
      'src/server/app.ts',
      "import './accounts/passwords.js';",
    ],
    [
      'a test deep-importing accounts',
      'src/server/api/a.test.ts',
      "import '../accounts/users.js';",
    ],
    [
      'a test helper deep-importing accounts',
      'src/server/test/a.ts',
      "import '../accounts/users.js';",
    ],
    [
      'operations importing accounts',
      'src/server/operations/a.ts',
      "import '../accounts/index.js';",
    ],
    [
      'operations importing accounts from a subfolder',
      'src/server/operations/http/a.ts',
      "import '../../accounts/index.js';",
    ],
    ['api importing accounts', 'src/server/api/a.ts', "import '../accounts/index.js';"],
    ['accounts importing app.ts', 'src/server/accounts/a.ts', "import '../app.js';"],
    ['accounts importing cli.ts', 'src/server/accounts/a.ts', "import '../cli.js';"],
    [
      'accounts deep-importing operations',
      'src/server/accounts/a.ts',
      "import '../operations/database.js';",
    ],
    ['accounts deep-importing api', 'src/server/accounts/a.ts', "import '../api/register.js';"],
    ['accounts importing test code', 'src/server/accounts/a.ts', "import '../test/config.js';"],
    ['a deep import into links from app.ts', 'src/server/app.ts', "import './links/create.js';"],
    [
      'a deep import into links from compose.ts',
      'src/server/compose.ts',
      "import './links/feature.js';",
    ],
    [
      'a deep import into links from another module',
      'src/server/api/a.ts',
      "import '../links/create.js';",
    ],
    ['a test helper deep-importing links', 'src/server/test/a.ts', "import '../links/create.js';"],
    ['a test deep-importing links', 'src/server/accounts/a.test.ts', "import '../links/rules.js';"],
    ['accounts importing links', 'src/server/accounts/a.ts', "import '../links/index.js';"],
    ['operations importing links', 'src/server/operations/a.ts', "import '../links/index.js';"],
    ['api importing links', 'src/server/api/a.ts', "import '../links/index.js';"],
    [
      'links/create.ts importing the accounts schema',
      'src/server/links/create.ts',
      "import '../accounts/schema.js';",
    ],
    [
      'links/schema.ts importing another accounts file',
      'src/server/links/schema.ts',
      "import '../accounts/users.js';",
    ],
    [
      'links/schema.ts importing operations deeply',
      'src/server/links/schema.ts',
      "import '../operations/database.js';",
    ],
    [
      'a deep import into stats from redirect',
      'src/server/redirect/handler.ts',
      "import '../stats/record.js';",
    ],
    ['a deep import into stats from app.ts', 'src/server/app.ts', "import './stats/feature.js';"],
    [
      'a deep import into stats from a test',
      'src/server/links/a.test.ts',
      "import '../stats/fields.js';",
    ],
    [
      'links/schema.ts importing stats',
      'src/server/links/schema.ts',
      "import '../stats/index.js';",
    ],
    ['links importing stats', 'src/server/links/a.ts', "import '../stats/index.js';"],
    ['accounts importing stats', 'src/server/accounts/a.ts', "import '../stats/index.js';"],
    ['operations importing stats', 'src/server/operations/a.ts', "import '../stats/index.js';"],
    ['api importing stats', 'src/server/api/a.ts', "import '../stats/index.js';"],
    ['stats importing redirect', 'src/server/stats/a.ts', "import '../redirect/index.js';"],
    ['stats importing accounts', 'src/server/stats/a.ts', "import '../accounts/index.js';"],
    ['stats importing app.ts', 'src/server/stats/a.ts', "import '../app.js';"],
    ['stats deep-importing links', 'src/server/stats/record.ts', "import '../links/schema.js';"],
    [
      'stats deep-importing operations',
      'src/server/stats/record.ts',
      "import '../operations/database.js';",
    ],
    [
      'stats/schema.ts importing a links file other than the schema',
      'src/server/stats/schema.ts',
      "import '../links/lookups.js';",
    ],
    ['stats importing test code', 'src/server/stats/a.ts', "import '../test/mmdb.js';"],
    [
      'a deep import into redirect from app.ts',
      'src/server/app.ts',
      "import './redirect/handler.js';",
    ],
    ['links importing redirect', 'src/server/links/a.ts', "import '../redirect/index.js';"],
    ['redirect importing accounts', 'src/server/redirect/a.ts', "import '../accounts/index.js';"],
    ['redirect importing app.ts', 'src/server/redirect/a.ts', "import '../app.js';"],
    ['redirect deep-importing api', 'src/server/redirect/a.ts', "import '../api/rate-limit.js';"],
    ['redirect deep-importing links', 'src/server/redirect/a.ts', "import '../links/lookups.js';"],
    ['redirect importing test code', 'src/server/redirect/a.ts', "import '../test/stats.js';"],
    ['bowser outside fields.ts', 'src/server/redirect/handler.ts', "import 'bowser';"],
    ['bowser in stats/record.ts', 'src/server/stats/record.ts', "import Bowser from 'bowser';"],
    ['isbot outside fields.ts', 'src/server/links/a.ts', "import { isbot } from 'isbot';"],
    ['isbot in a test', 'src/server/stats/a.test.ts', "import { isbot } from 'isbot';"],
    [
      'maxmind in stats/fields.ts',
      'src/server/stats/fields.ts',
      "import { Reader } from 'maxmind';",
    ],
    [
      'maxmind in stats/record.ts',
      'src/server/stats/record.ts',
      "import { Reader } from 'maxmind';",
    ],
    ['maxmind in links', 'src/server/links/a.ts', "import { Reader } from 'maxmind';"],
    ['maxmind in the admin app', 'src/web/a.tsx', "import { Reader } from 'maxmind';"],
    ['shared importing the server', 'src/shared/a.ts', "import '../server/app.js';"],
    ['the admin app importing the server', 'src/web/a.tsx', "import '../server/app.js';"],
    ['links importing the importer', 'src/server/links/a.ts', "import '../importer/index.js';"],
    ['stats importing the importer', 'src/server/stats/a.ts', "import '../importer/index.js';"],
    [
      'a command deep-importing the importer',
      'src/server/commands/a.ts',
      "import '../importer/run.js';",
    ],
    ['importer/run.ts importing mysql2', 'src/server/importer/run.ts', "import 'mysql2/promise';"],
    ['the api importing mysql2', 'src/server/api/a.ts', "import 'mysql2';"],
    [
      'importer/run.ts importing links/create.js',
      'src/server/importer/run.ts',
      "import '../links/create.js';",
    ],
    ['importer/run.ts importing app.ts', 'src/server/importer/run.ts', "import '../app.js';"],
    [
      'importer/run.ts importing compose.ts',
      'src/server/importer/run.ts',
      "import '../compose.js';",
    ],
    [
      'importer/run.ts importing test code',
      'src/server/importer/run.ts',
      "import '../test/yourls.js';",
    ],
    [
      'production code importing the source test seam',
      'src/server/importer/run.ts',
      "import { openYourlsSourceForTest } from './source.js';",
    ],
    ['an importer test importing mysql2', 'src/server/importer/a.test.ts', "import 'mysql2';"],
    [
      'the release check importing an application module',
      'scripts/release-check.ts',
      "import '../src/server/importer/index.js';",
    ],
    [
      'a part of the release check importing other test code',
      'scripts/release-check/stack.ts',
      "import '../../src/server/test/yourls.js';",
    ],
    [
      'config.ts reading a file',
      'src/server/operations/config.ts',
      "import { readFileSync } from 'node:fs';",
    ],
    [
      'config.ts writing a file through fs/promises',
      'src/server/operations/config.ts',
      "import { writeFile } from 'node:fs/promises';",
    ],
    [
      'accounts reading a file',
      'src/server/accounts/a.ts',
      "import { readFileSync } from 'node:fs';",
    ],
    [
      'accounts writing a file through fs/promises',
      'src/server/accounts/a.ts',
      "import { writeFile } from 'fs/promises';",
    ],
    ['startup.ts importing fs', 'src/server/operations/startup.ts', "import fs from 'fs';"],
    [
      'startup.ts importing fs/promises',
      'src/server/operations/startup.ts',
      "import { readFile } from 'fs/promises';",
    ],
    [
      'startup.ts still deep-importing another module',
      'src/server/operations/startup.ts',
      "import '../links/index.js';",
    ],
    [
      'redirect reading a setting',
      'src/server/redirect/feature.ts',
      "import { getSetting } from '../operations/index.js';",
    ],
    [
      'redirect writing or checking settings',
      'src/server/redirect/handler.ts',
      "import { setSetting, deleteSetting, validateAllSettings } from '../operations/index.js';",
    ],
  ])('refuses %s', async (_name, filePath, code) => {
    expect(await rules(filePath, code)).toEqual(restricted);
  });

  it.each([
    ['api through the operations index', 'src/server/api/a.ts', "import '../operations/index.js';"],
    ['api through its own files', 'src/server/api/a.ts', "import './route-rules.js';"],
    [
      'app.ts through the indexes',
      'src/server/app.ts',
      "import './operations/index.js'; import './api/index.js';",
    ],
    [
      'operations through its own subfolder',
      'src/server/operations/a.ts',
      "import './http/health.js';",
    ],
    [
      'operations importing shared',
      'src/server/operations/a.ts',
      "import '../../shared/problem.js';",
    ],
    ['a test importing the test helpers', 'src/server/api/a.test.ts', "import '../test/auth.js';"],
    [
      'a test in operations importing the api index',
      'src/server/operations/a.test.ts',
      "import '../api/index.js';",
    ],
    [
      'a test helper through the indexes',
      'src/server/test/a.ts',
      "import '../operations/index.js'; import '../app.js';",
    ],
    [
      'a folder not listed through the indexes',
      'src/server/links/a.ts',
      "import '../operations/index.js'; import '../api/index.js';",
    ],
    [
      'operations importing the shared account rules',
      'src/server/operations/a.ts',
      "import '../../shared/accounts.js';",
    ],
    [
      'accounts through the operations and api indexes',
      'src/server/accounts/a.ts',
      "import '../operations/index.js'; import '../api/index.js'; import './users.js';",
    ],
    [
      'app.ts and cli.ts through the accounts index',
      'src/server/cli.ts',
      "import './accounts/index.js';",
    ],
    [
      'a test of accounts importing the test helpers',
      'src/server/accounts/a.test.ts',
      "import '../test/config.js'; import '../operations/index.js';",
    ],
    [
      'another module through the accounts index',
      'src/server/links/a.ts',
      "import '../accounts/index.js';",
    ],
    ['app.ts through the links index', 'src/server/app.ts', "import './links/index.js';"],
    [
      'links/schema.ts importing the accounts schema',
      'src/server/links/schema.ts',
      "import '../accounts/schema.js';",
    ],
    [
      'links through the other indexes and its own files',
      'src/server/links/create.ts',
      "import '../operations/index.js'; import '../api/index.js'; import '../accounts/index.js'; import './rules.js';",
    ],
    [
      'a test helper through the links index',
      'src/server/test/a.ts',
      "import '../links/index.js';",
    ],
    [
      'the admin app importing its own links folder and api client',
      'src/web/links/x.tsx',
      "import '../api/client.js'; import './OutboundLink.js';",
    ],
    [
      'the admin app importing its own api folder',
      'src/web/app/x.tsx',
      "import '../api/client.js';",
    ],
    [
      'the admin app importing its own accounts and operations folders',
      'src/web/app/x.tsx',
      "import '../accounts/LoginPage.js'; import '../operations/AboutPage.js';",
    ],
    [
      'stats through the operations, api and links indexes and its own files',
      'src/server/stats/record.ts',
      "import '../operations/index.js'; import '../api/index.js'; import '../links/index.js'; import './schema.js';",
    ],
    [
      'stats/schema.ts importing the links schema',
      'src/server/stats/schema.ts',
      "import '../links/schema.js';",
    ],
    [
      'app.ts and compose.ts through the stats index',
      'src/server/compose.ts',
      "import './stats/index.js';",
    ],
    [
      'redirect through the operations, api, links and stats indexes and its own files',
      'src/server/redirect/feature.ts',
      "import '../operations/index.js'; import '../api/index.js'; import '../links/index.js'; import '../stats/index.js'; import './handler.js';",
    ],
    [
      'a test of redirect importing the test helpers',
      'src/server/redirect/a.test.ts',
      "import '../test/stats.js'; import '../redirect/index.js';",
    ],
    [
      'redirect through the stats index',
      'src/server/redirect/handler.ts',
      "import '../stats/index.js';",
    ],
    [
      'a test helper through the stats index',
      'src/server/test/a.ts',
      "import '../stats/index.js';",
    ],
    [
      'bowser and isbot in stats/fields.ts',
      'src/server/stats/fields.ts',
      "import Bowser from 'bowser'; import { isbot } from 'isbot';",
    ],
    [
      'maxmind in stats/country-db.ts',
      'src/server/stats/country-db.ts',
      "import { Reader } from 'maxmind';",
    ],
    [
      'maxmind in a test fixture and its test',
      'src/server/test/mmdb.test.ts',
      "import { Reader } from 'maxmind';",
    ],
    [
      'stats importing the shared click rules',
      'src/server/stats/fields.ts',
      "import '../../shared/stats.js';",
    ],
    ['the admin app importing shared', 'src/web/a.tsx', "import '../shared/problem.js';"],
    [
      'importer/source.ts importing mysql2',
      'src/server/importer/source.ts',
      "import 'mysql2/promise';",
    ],
    [
      'the YOURLS fixture importing mysql2',
      'src/server/test/yourls.ts',
      "import 'mysql2/promise';",
    ],
    ['the fake server importing mysql2', 'src/server/test/fake-mysql.ts', "import 'mysql2';"],
    [
      'a command importing the importer index',
      'src/server/commands/a.ts',
      "import '../importer/index.js';",
    ],
    [
      'compose.ts importing the importer index',
      'src/server/compose.ts',
      "import './importer/index.js';",
    ],
    [
      'the importer importing other modules through their index',
      'src/server/importer/run.ts',
      "import '../links/index.js';",
    ],
    [
      'the release check importing the data generator and its own parts',
      'scripts/release-check.ts',
      "import '../src/server/test/yourls-data.js'; import './latency.js'; import './release-check/stack.js'; import 'mysql2/promise';",
    ],
    [
      'another operations file reading a file',
      'src/server/operations/version.ts',
      "import { readFileSync } from 'node:fs';",
    ],
    [
      'config.ts and startup.ts importing their own parts',
      'src/server/operations/startup.ts',
      "import { initConfig } from './config.js'; import { constants } from 'node:os';",
    ],
    [
      'redirect importing the rest of operations',
      'src/server/redirect/feature.ts',
      "import { addressKey, type Config } from '../operations/index.js';",
    ],
  ])('allows %s', async (_name, filePath, code) => {
    expect(await rules(filePath, code)).toEqual(clean);
  });
});

describe('request-derived origin and raw replies', () => {
  it.each([
    ['request.protocol', 'const a = request.protocol;'],
    ['request.host', 'const a = request.host;'],
    ['request.hostname', 'const a = request.hostname;'],
    ['req.hostname', 'const a = req.hostname;'],
    ['reply.hijack()', 'reply.hijack();'],
    ['reply.raw', 'reply.raw.end();'],
    ['request.raw', 'const a = request.raw;'],
    ['req.raw', 'const a = req.raw.headers;'],
  ])('refuses %s in server code', async (_name, code) => {
    expect(await rules('src/server/api/a.ts', code)).toEqual(['no-restricted-properties']);
  });

  it.each([
    ['headers.host', 'const a = request.headers.host;'],
    ['headers.host on a destructured object', 'const a = headers.host;'],
    ['headers?.host', 'const a = request.headers?.host;'],
    ["headers['host']", "const a = request.headers['host'];"],
    ["headers['x-forwarded-host']", "const a = req.headers['x-forwarded-host'];"],
    ["headers['x-forwarded-proto']", "const a = anything.headers['x-forwarded-proto'];"],
    ["headers['x-forwarded-proto'] by name", "const a = headers['x-forwarded-proto'];"],
  ])('refuses %s in server code', async (_name, code) => {
    expect(await rules('src/server/links/a.ts', code)).toEqual(['no-restricted-syntax']);
  });

  it('allows other headers and the same code in a test', async () => {
    expect(
      await rules('src/server/api/a.ts', "const a = request.headers['x-request-id'];"),
    ).toEqual(clean);
    expect(await rules('src/server/api/a.test.ts', 'const a = request.headers.host;')).toEqual(
      clean,
    );
  });

  it('allows other properties of the request and the reply', async () => {
    expect(
      await rules('src/server/api/a.ts', 'const a = [request.ip, request.id, reply.code(200)];'),
    ).toEqual(clean);
  });
});
