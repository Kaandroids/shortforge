import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// Runs the project's real ESLint configuration on in-memory files, without type information.
const eslint = new ESLint({
  cwd: process.cwd(),
  overrideConfig: [
    { languageOptions: { parserOptions: { projectService: false } } },
    { files: ['**/*.ts', '**/*.tsx'], ...tseslint.configs.disableTypeChecked },
  ],
});

async function messages(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((message) => message.ruleId === 'no-restricted-syntax' || message.fatal)
    .map((message) => message.message);
}

const page = (body: string) => `export const A = () => (${body});`;

describe('the admin app takes every visible text from the catalogue', () => {
  it.each([
    ['text between tags', page('<p>Hello</p>')],
    ['text next to an element', page('<div><b>{t("x")}</b> and more</div>')],
    ['a string literal child', page("<p>{'Hello'}</p>")],
    ['a template literal child', page('<p>{`Hello ${name}`}</p>')],
    ['a string literal child of a fragment', page("<>{'Hello'}</>")],
    ['a literal label', page('<TextInput label="Name" />')],
    ['a literal label in braces', page("<TextInput label={'Name'} />")],
    ['a template literal label', page('<TextInput label={`Name`} />')],
    ['a literal placeholder', page('<TextInput placeholder="Search" />')],
    ['a literal aria-label', page('<button aria-label="Close" />')],
    ['a literal title', page('<Alert title="Oops" />')],
    ['a literal confirmLabel', page('<Dialog confirmLabel="Delete" />')],
    ['a conditional text child', page("<p>{x ? 'A' : 'B'}</p>")],
    ['a conditional with one literal branch', page("<p>{x ? t('a') : 'B'}</p>")],
    ['a logical text child', page("<p>{x && 'A'}</p>")],
    ['a nested conditional text child', page("<p>{x ? (y ? t('a') : 'B') : t('c')}</p>")],
    ['a conditional template child', page('<p>{x ? `A ${y}` : t("b")}</p>')],
    ['a conditional label', page("<TextInput label={x ? 'A' : 'B'} />")],
    ['a logical label', page("<TextInput label={x && 'A'} />")],
    ['a conditional confirmLabel', page("<Dialog confirmLabel={x ? t('a') : 'Delete'} />")],
  ])('refuses %s', async (_name, code) => {
    const found = await messages('src/web/Fixture.tsx', code);
    // One message for each literal text of a condition.
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((message) => message.includes('string catalogue'))).toBe(true);
  });

  it.each([
    ['text from t()', page('<p>{t("web.nav.links")}</p>')],
    ['a variable as text', page('<p>{name}</p>')],
    ['a space between elements', page("<div><b>{t('a')}</b>{' '}<i>{t('b')}</i></div>")],
    ['conditional texts from t()', page("<p>{x ? t('a') : t('b')}</p>")],
    ['a conditional class name', page("<div className={x ? 'a b' : 'c'} />")],
    ['a blank branch', page("<p>{x ? t('a') : ''}</p>")],
    ['a class name', page('<div className="a b" id="content" />')],
    ['an attribute that is not text', page('<TextInput name="username" type="text" />')],
    ['a label from t()', page('<TextInput label={t("web.login.username")} />')],
  ])('accepts %s', async (_name, code) => {
    expect(await messages('src/web/Fixture.tsx', code)).toEqual([]);
  });

  it('does not apply to test files', async () => {
    expect(await messages('src/web/Fixture.test.tsx', page('<p>Hello</p>'))).toEqual([]);
  });

  it.each([
    ['an assignment to window.location', 'window.location = "/x";'],
    ['an assignment to location.href', 'window.location.href = "/x";'],
    ['location.assign', 'window.location.assign("/x");'],
    ['location.replace', 'location.replace("/x");'],
  ])('refuses navigation outside the router: %s', async (_name, code) => {
    const found = await messages('src/web/Fixture.ts', code);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('router');
  });
});
