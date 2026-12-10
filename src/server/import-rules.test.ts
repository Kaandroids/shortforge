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
    ['shared importing the server', 'src/shared/a.ts', "import '../server/app.js';"],
    ['the admin app importing the server', 'src/web/a.tsx', "import '../server/app.js';"],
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
    ['the admin app importing shared', 'src/web/a.tsx', "import '../shared/problem.js';"],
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
  ])('refuses %s in server code', async (_name, code) => {
    expect(await rules('src/server/api/a.ts', code)).toEqual(['no-restricted-properties']);
  });

  it('allows other properties of the request and the reply', async () => {
    expect(
      await rules('src/server/api/a.ts', 'const a = [request.ip, request.id, reply.code(200)];'),
    ).toEqual(clean);
  });
});
