import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseConfig, VARIABLE_NAMES } from './config.js';

// The README is the operator's guide: these checks keep its tables equal to the configuration
// schema and the Compose files, and its commands in the form the design gives them.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
const readme = read('README.md');

/** The text between two marker comments. */
function between(text: string, start: string, end: string): string {
  const from = text.indexOf(`<!-- ${start} -->`);
  const to = text.indexOf(`<!-- ${end} -->`);
  expect(from, start).toBeGreaterThanOrEqual(0);
  expect(to, end).toBeGreaterThan(from);
  return text.slice(from, to);
}

/** The body rows of the Markdown tables in `text`, as cells without the outer pipes. */
function tableRows(text: string): string[][] {
  const lines = text.split('\n').filter((line) => line.startsWith('|'));
  return lines
    .filter((line) => !/^\|[-:| ]+\|$/.test(line))
    .slice(1)
    .map((line) =>
      line
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim()),
    );
}

/** The name in a cell such as "`PUBLIC_URL`". */
const nameOf = (cell: string | undefined) => /^`([A-Z0-9_]+)`$/.exec(cell ?? '')?.[1];

/** The text of a `## ` section, up to the next `## ` heading. */
function section(heading: string): string {
  const start = readme.indexOf(`\n## ${heading}\n`);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const next = readme.indexOf('\n## ', start + 1);
  return readme.slice(start, next === -1 ? undefined : next);
}

/** The shell commands of the README's code blocks, with continued lines joined. */
function shellCommands(): string[] {
  const blocks = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)].map((match) => match[1] ?? '');
  return blocks.flatMap((block) =>
    block
      .replace(/\\\n\s*/g, ' ')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#')),
  );
}

// A valid value for each required variable, so that one variable can be varied at a time.
const REQUIRED_VALUES: Record<string, string> = {
  PUBLIC_URL: 'https://sho.rt',
  DATABASE_URL: 'postgres://user@db.invalid:5432/shortforge',
};

describe('the configuration table of the README', () => {
  const rows = tableRows(between(readme, 'configuration:start', 'configuration:end'));
  const names = rows.map((row) => nameOf(row[0]));

  it('lists exactly the variables of the schema, each once, in its order', () => {
    expect(names).toEqual([...VARIABLE_NAMES]);
  });

  it('marks as required exactly the variables without a default', () => {
    const required = VARIABLE_NAMES.filter(
      (name) => !parseConfig({ ...REQUIRED_VALUES, [name]: '' }).ok,
    );
    expect(required).toEqual(Object.keys(REQUIRED_VALUES));
    const marked = rows.filter((row) => row[1] === 'required').map((row) => nameOf(row[0]));
    expect(marked).toEqual(required);
  });

  it('gives each default the value the schema uses when the variable is unset', () => {
    const unset = parseConfig(REQUIRED_VALUES);
    if (!unset.ok) throw new Error(unset.message);
    for (const row of rows) {
      const name = nameOf(row[0]) ?? '';
      const cell = row[1] ?? '';
      if (cell === 'required') continue;
      const value = cell === 'empty' ? '' : /^`([^`]*)`$/.exec(cell)?.[1];
      expect(value, `${name}: a default is a value in backticks or "empty"`).toBeDefined();
      const set = parseConfig({ ...REQUIRED_VALUES, [name]: value });
      if (!set.ok) throw new Error(`${name}: ${set.message}`);
      // Only the flag that tells an unset TRUST_PROXY from a set one may differ.
      expect({ ...set.config, trustProxyIsDefault: true }, name).toEqual({
        ...unset.config,
        trustProxyIsDefault: true,
      });
    }
  });

  it('explains every variable', () => {
    for (const row of rows) expect(row[2]?.length ?? 0, row[0]).toBeGreaterThan(10);
  });
});

describe('.env.example', () => {
  const example = read('.env.example');

  it.each([...VARIABLE_NAMES])('lists %s, set or commented out with its default', (name) => {
    expect(example).toMatch(new RegExp(`^(# )?${name}=`, 'm'));
  });
});

describe('the Compose-only variables of the README', () => {
  const rows = tableRows(between(readme, 'compose-variables:start', 'compose-variables:end'));
  const names = rows.map((row) => nameOf(row[0]));
  // The files an installation downloads; compose.dev.yaml and the release check are not among them.
  const shipped = readdirSync(root).filter((file) =>
    /^compose(\.caddy|\.import[a-z-]*)?\.yaml$/.test(file),
  );

  it('are the variables Compose reads besides the configuration', () => {
    expect(names).toEqual([
      'POSTGRES_USER',
      'POSTGRES_PASSWORD',
      'POSTGRES_DB',
      'SHORTFORGE_DB_USER',
      'SHORTFORGE_DB_PASSWORD',
      'SHORTFORGE_VERSION',
      'SHORTFORGE_DOMAIN',
      'YOURLS_NETWORK',
    ]);
    for (const name of names) expect(VARIABLE_NAMES as string[]).not.toContain(name);
  });

  it('cover every variable of the shipped Compose files', () => {
    expect(shipped).toEqual(expect.arrayContaining(['compose.yaml', 'compose.caddy.yaml']));
    for (const file of shipped) {
      for (const match of read(file).matchAll(/(?<!\$)\$\{([A-Z0-9_]+)/g)) {
        const name = match[1] ?? '';
        if ((VARIABLE_NAMES as string[]).includes(name)) continue;
        expect(names, `${file}: ${name}`).toContain(name);
      }
    }
  });

  it('are followed by the two variables of the importer', () => {
    const after = readme.slice(readme.indexOf('<!-- compose-variables:end -->'));
    const importer = tableRows(after.slice(0, after.indexOf('\n## '))).map((row) => nameOf(row[0]));
    expect(importer).toEqual(['YOURLS_MYSQL_URL', 'YOURLS_MYSQL_PASSWORD']);
  });
});

describe('the operator commands of the README', () => {
  it('keep stderr in operator-audit.log in every docker compose run example', () => {
    const runs = shellCommands().filter((line) => /docker compose .*\brun\b/.test(line));
    expect(runs.length).toBeGreaterThanOrEqual(4);
    for (const line of runs) expect(line, line).toContain('2> >(tee -a operator-audit.log >&2)');
  });

  it('pass the importer password by name only', () => {
    const imports = shellCommands().filter((line) => line.includes('import-yourls'));
    expect(imports.length).toBeGreaterThan(0);
    for (const line of imports) {
      expect(line).toContain('-e YOURLS_MYSQL_PASSWORD ');
      expect(line).not.toMatch(/YOURLS_MYSQL_PASSWORD=/);
    }
    expect(readme).toContain('read -rs YOURLS_MYSQL_PASSWORD');
    expect(readme).toContain('unset YOURLS_MYSQL_PASSWORD YOURLS_MYSQL_URL');
  });

  it('give the importer notes on encryption, the public key, dry runs, backups and the audit', () => {
    const importer = readme.slice(readme.indexOf('### Importing from YOURLS'));
    for (const fact of [
      'ssl=verify',
      'ssl=required',
      'public key',
      'only for the local hosts',
      'uses up link ids',
      'Back up Shortforge before the real run',
      'import.completed',
      'operator-audit.log',
      'never stored, logged or printed',
    ]) {
      expect(importer, fact).toContain(fact);
    }
  });
});

describe('the README', () => {
  it('has the sections of the operator guide in order', () => {
    const headings = [...readme.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual([
      'Status',
      'Requirements',
      'Quick start',
      'First-run setup',
      'Configuration',
      'Running behind a proxy',
      'Security of the deployment',
      'Operator commands',
      'Upgrade and rollback',
      'Backup and restore',
      'Using Shortforge',
      'The country database',
      'Rate limits',
      'Privacy and GDPR',
      'Moving from YOURLS',
      'Development',
      'Documentation',
      'Licence',
    ]);
  });

  it('has one requirements list, naming Docker and Compose and no extensions', () => {
    const requirements = section('Requirements');
    const lists = requirements.split(/\n\n+/).filter((block) => block.startsWith('- '));
    expect(lists).toHaveLength(1);
    const list = lists[0] ?? '';
    expect(list).toContain('Docker Engine 27');
    expect(list).toContain('Docker Compose 2.24');
    expect(list).not.toMatch(/PHP|extension|MySQL|MariaDB/i);
    expect(requirements).toContain('no PHP extensions');
  });

  it('downloads the deployment files and creates .env under umask 077 in the quick start', () => {
    const quickStart = section('Quick start');
    for (const file of [
      'compose.yaml',
      'compose.caddy.yaml',
      'Caddyfile',
      '.env.example',
      'initdb/10-shortforge-role.sh',
    ]) {
      expect(quickStart, file).toContain(file);
    }
    expect(quickStart).toContain('(umask 077 && cp .env.example .env)');
    expect(quickStart).toContain('chmod 600 .env');
    expect(quickStart).toContain('openssl rand -hex 32');
    expect(quickStart).toContain('docker compose -f compose.yaml -f compose.caddy.yaml up -d');
  });

  it('gives the backup and restore commands with pg_dump and pg_restore', () => {
    const backup = shellCommands().join('\n');
    expect(backup).toContain(
      `docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > shortforge.dump`,
    );
    expect(backup).toContain(
      `docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --single-transaction' < shortforge.dump`,
    );
    const restore = section('Backup and restore');
    expect(restore.indexOf('docker compose stop shortforge')).toBeLessThan(
      restore.indexOf('pg_restore'),
    );
    expect(restore.indexOf('pg_restore')).toBeLessThan(
      restore.indexOf('docker compose start shortforge'),
    );
    expect(restore.indexOf('umask 077')).toBeLessThan(restore.indexOf('pg_dump'));
  });

  it('lists the rate limits of the code', () => {
    const limits = section('Rate limits');
    for (const fact of [
      '600 a minute per key or session',
      '120 a minute per address',
      '60 a minute per user',
      '10 attempts in 15 minutes per address',
      '10 a minute per address and link',
      'a restart resets them',
    ]) {
      expect(limits, fact).toContain(fact);
    }
  });

  it('states in Privacy and GDPR what is stored and for how long, erasure, backups and the country lookup', () => {
    const privacy = section('Privacy and GDPR');
    for (const fact of [
      '`CLICK_RETENTION_DAYS` days',
      'As long as the link exists',
      '3 files of 10 MB per service',
      'operator-audit.log',
      'No address is stored',
      'DB-IP',
      'privacy notice',
      'referrer host can still identify',
      'Erasing a user',
      'Failed sign-ins are logged without a username',
      'Backups',
      'older backups',
      'After an import from YOURLS',
    ]) {
      expect(privacy, fact).toContain(fact);
    }
  });

  it('has the Moving from YOURLS section, linked from the importer and the Compose variables', () => {
    expect(section('Moving from YOURLS')).toContain('(docs/yourls-api-mapping.md)');
    expect(readme.split('](#moving-from-yourls)').length - 1).toBeGreaterThanOrEqual(2);
  });
});
