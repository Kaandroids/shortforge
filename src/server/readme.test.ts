import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  LOGIN_ADDRESS_LIMIT,
  LOGIN_NETWORK_LIMIT,
  LOGIN_OVERFLOW_PER_USERNAME,
  LOGIN_USERNAME_LIMIT,
} from './accounts/index.js';
import { ADDRESS_LIMIT, API_LIMIT, PUBLIC_LIMIT } from './api/index.js';
import { LINK_CREATE_LIMIT } from './links/index.js';
import { parseConfig, SETUP_LIMIT, VARIABLE_NAMES } from './operations/index.js';
import {
  CLICKS_PER_ADDRESS_PER_MINUTE,
  MAX_CONCURRENT_LOOKUPS,
  MAX_QUEUED_LOOKUPS,
} from './redirect/index.js';

// The README is the operator's guide: these checks keep its tables equal to the configuration
// schema and the Compose files, and its commands in the form the design gives them.

const root = fileURLToPath(new URL('../../', import.meta.url));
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
      'every address the host resolves to is a loopback or private address',
      'uses up link ids',
      'Back up Shortforge before the real run',
      'import.completed',
      'operator-audit.log',
      'never stored, logged or printed',
      'docker ps -a',
      'hold the YOURLS password',
      'compose.import.yaml',
      'compose.import-network.yaml',
      'search domains',
      'LAN',
      'refused before the importer connects',
    ]) {
      expect(importer, fact).toContain(fact);
    }
    expect(importer).not.toContain('The server asks for the password over an unencrypted');
  });

  it('tells an upgrade to set TRUST_PROXY for a proxy other than the Caddy override', () => {
    const upgrade = readme.slice(
      readme.indexOf('## Upgrade and rollback'),
      readme.indexOf('## Backup and restore'),
    );
    expect(upgrade).toContain('set `TRUST_PROXY`');
    expect(upgrade).toContain('viaTrustedProxy');
    expect(upgrade).toContain('trusts no proxy');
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

  it('downloads the release files over HTTPS, checks them and creates .env under umask 077', () => {
    const quickStart = section('Quick start');
    const commands = shellCommands().join('\n');
    expect(commands).toContain(
      'base="https://github.com/kaandroids/shortforge/releases/download/v$v"',
    );
    expect(commands).toContain(`curl --proto '=https' -fsSLO "$base/$f"`);
    const files = /for f in ([^;]+); do/.exec(quickStart)?.[1]?.split(' ');
    expect(files).toEqual([
      'SHA256SUMS',
      'compose.yaml',
      'compose.caddy.yaml',
      'Caddyfile',
      'env.example',
      '10-shortforge-role.sh',
    ]);
    expect(quickStart.indexOf('sha256sum -c --ignore-missing SHA256SUMS')).toBeLessThan(
      quickStart.indexOf('mkdir initdb && mv 10-shortforge-role.sh initdb/'),
    );
    expect(quickStart).toContain('(umask 077 && cp env.example .env)');
    expect(quickStart).toContain('chmod 600 .env');
    expect(quickStart).toContain('openssl rand -hex 32');
    expect(quickStart).toContain('SHORTFORGE_VERSION=1.0.0@sha256:...');
    expect(quickStart).toContain('docker compose -f compose.yaml -f compose.caddy.yaml up -d');
  });

  it('gives in Running behind a proxy the addresses of the Caddy override, the host gateway and CDN ranges', () => {
    const proxy = section('Running behind a proxy');
    const overlay = parse(read('compose.caddy.yaml').replaceAll('!reset ', '')) as {
      services: {
        caddy: { networks: { proxy: { ipv4_address: string; ipv6_address: string } } };
        shortforge: { environment: { TRUST_PROXY: string } };
      };
      networks: { proxy: { ipam: { config: { subnet: string; gateway: string }[] } } };
    };
    const caddy = overlay.services.caddy.networks.proxy;
    const trusted = overlay.services.shortforge.environment.TRUST_PROXY;
    const [ipv4, ipv6] = overlay.networks.proxy.ipam.config;
    expect(trusted).toBe(`${caddy.ipv4_address},${caddy.ipv6_address}`);
    for (const fact of [
      `\`${caddy.ipv4_address}\``,
      `\`${caddy.ipv6_address}\``,
      `\`TRUST_PROXY=${trusted}\``,
      `\`${ipv4?.subnet}\``,
      `\`${ipv6?.subnet}\``,
      // Host processes come from the bridge gateway, which is not trusted.
      `bridge gateway \`${ipv4?.gateway}\`, which is not trusted`,
    ]) {
      expect(proxy, fact).toContain(fact);
    }
    // A Caddy on the host: the gateway of the Compose network, as /healthz shows it.
    const host = proxy
      .split('\n')
      .find((line) => line.includes('**With Caddy installed on the host**'));
    for (const fact of [
      '`127.0.0.1:3000`',
      'gateway address of the Compose network',
      '`curl -s http://127.0.0.1:3000/healthz`',
      '`clientAddress`',
      'Set `TRUST_PROXY` to that one address',
    ]) {
      expect(host, fact).toContain(fact);
    }
    // A CDN in front: its ranges go into Caddy's trusted_proxies, its country headers are ignored.
    const cdn = proxy.split('\n').find((line) => line.includes('**With a CDN in front of Caddy**'));
    expect(cdn).toContain("Caddy's `trusted_proxies` server option");
    expect(cdn).toContain('Country headers of a CDN are never read.');
  });

  it('says that an unset TRUST_PROXY trusts no proxy', () => {
    const proxy = section('Running behind a proxy');
    expect(proxy).toContain('While it is unset, no proxy is trusted');
    expect(proxy).toContain('The default, `none`, trusts no proxy');
    expect(proxy).not.toContain('trusts every private network');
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
    expect(backup).toContain(
      `docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DELETE FROM sessions"'`,
    );
    expect(restore).toContain(
      'repeat every revocation of an API key, deletion of a user and password reset',
    );
    expect(restore).toMatch(/encrypted \(for example with `age .*` or `gpg --encrypt`\)/);
  });

  it('recreates an earlier installation with the application role as owner and deletes the dump', () => {
    const security = section('Security of the deployment');
    expect(security).not.toContain('REASSIGN OWNED');
    expect(security).toContain(
      'umask 077 && docker compose exec -T db pg_dump --no-owner --no-privileges',
    );
    expect(security).toContain(
      `docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$SHORTFORGE_DB_USER" -d "$POSTGRES_DB"' < backup.sql`,
    );
    expect(security).toContain('rm backup.sql');
  });

  it('keeps passwords and API keys out of files, command lines and the shell history', () => {
    const commands = shellCommands();
    expect(readme).not.toContain('new-password.txt');
    const reset = commands.find((line) => line.includes('--password-stdin'));
    expect(reset).toMatch(/^printf '%s\\n' "\$P" \| docker compose run --rm -T /);
    expect(commands).toEqual(expect.arrayContaining(['read -rs P', 'unset P']));
    const api = commands.find((line) => line.includes('/api/v1/links'));
    expect(api).toMatch(/^printf 'Authorization: Bearer %s\\n' "\$SHORTFORGE_KEY" \| curl -H @- /);
    expect(commands).toContain('read -rs SHORTFORGE_KEY');
  });

  it('lists the rate limits of the code', () => {
    const rows = new Map(
      tableRows(section('Rate limits')).map((row) => [row[0] ?? '', row[1] ?? '']),
    );
    const count = (value: number) => value.toLocaleString('en-US');
    const window = (ms: number) => (ms === 60_000 ? 'a minute' : `in ${ms / 60_000} minutes`);
    const sameWindow = [
      LOGIN_ADDRESS_LIMIT,
      LOGIN_NETWORK_LIMIT,
      LOGIN_USERNAME_LIMIT,
      LOGIN_OVERFLOW_PER_USERNAME,
    ].map((limit) => limit.timeWindowMs);
    expect(new Set(sameWindow).size, 'the sign-in limits share one window').toBe(1);
    const expected: [string, string][] = [
      [
        'API calls with an API key or a session',
        `${count(API_LIMIT.max)} ${window(API_LIMIT.timeWindowMs)} per key or session`,
      ],
      [
        'API calls without credentials',
        `${count(PUBLIC_LIMIT.max)} ${window(PUBLIC_LIMIT.timeWindowMs)} per address`,
      ],
      [
        'All API calls of one address',
        `${count(ADDRESS_LIMIT.max)} ${window(ADDRESS_LIMIT.timeWindowMs)}`,
      ],
      [
        'Link creation',
        `${count(LINK_CREATE_LIMIT.max)} ${window(LINK_CREATE_LIMIT.timeWindowMs)} per user`,
      ],
      [
        'Sign-in',
        `${count(LOGIN_ADDRESS_LIMIT.max)} attempts ${window(LOGIN_ADDRESS_LIMIT.timeWindowMs)} per address, ` +
          `${count(LOGIN_NETWORK_LIMIT.max)} per network, and ${count(LOGIN_USERNAME_LIMIT.max)} wrong passwords per username`,
      ],
      [
        'First-run setup',
        `${count(SETUP_LIMIT.max)} attempts ${window(SETUP_LIMIT.timeWindowMs)} per address`,
      ],
      ['Recorded clicks', `${count(CLICKS_PER_ADDRESS_PER_MINUTE)} a minute per address and link`],
    ];
    expect([...rows.keys()]).toEqual(expected.map(([what]) => what));
    for (const [what, limit] of expected) {
      expect(rows.get(what)?.startsWith(limit), `${what}: ${limit}`).toBe(true);
    }
    expect(rows.get('Sign-in')).toContain(
      `past that, ${count(LOGIN_OVERFLOW_PER_USERNAME.max)} more attempts per username are checked`,
    );
    expect(section('Rate limits')).toContain('a restart resets them');
  });

  it('gives the redirect limits of the code', () => {
    const using = section('Using Shortforge');
    expect(using).toContain(
      `At most ${MAX_CONCURRENT_LOOKUPS} keyword lookups run at once, and at most ${MAX_QUEUED_LOOKUPS} more wait for their turn in arrival order`,
    );
    expect(using).toContain(`The cap of ${CLICKS_PER_ADDRESS_PER_MINUTE} clicks a minute`);
    expect(using).toContain(`At most ${CLICKS_PER_ADDRESS_PER_MINUTE} clicks a minute are counted`);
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
    expect(section('Operator commands')).toContain('](#moving-from-yourls)');
  });
});

describe('the Moving from YOURLS section', () => {
  const moving = section('Moving from YOURLS');

  it('says that a public host without ssl is refused, and that ssl=verify is needed', () => {
    expect(moving).toContain(
      'the importer refuses it, before connecting, when the host resolves to any address that is not loopback or private',
    );
    expect(moving).toContain('A remote database needs `ssl=verify`');
  });

  it('walks through the seven steps in order', () => {
    expect([...moving.matchAll(/^### (.+)$/gm)].map((match) => match[1])).toEqual([
      '1. Before',
      '2. Reaching the YOURLS database',
      '3. Passing the connection',
      '4. Dry run, then the real run',
      '5. API calls',
      '6. Bundled YOURLS plugins',
      '7. After',
    ]);
  });

  it.each([
    ['before', ['1.8 or later', 'Back up both databases', 'undo the import']],
    [
      'reaching the database',
      [
        'compose.import-network.yaml',
        'YOURLS_NETWORK',
        'docker network ls',
        'host.docker.internal',
        'ssh -N -L 172.17.0.1:3307:127.0.0.1:3306',
        'GRANT SELECT ON yourls.yourls_url',
        'GRANT SELECT ON yourls.yourls_log',
        "TO 'yourls_reader'@'172.%'",
        "'yourls_reader'@'127.0.0.1'",
        'bind-address = 127.0.0.1,172.17.0.1',
        'Never use `0.0.0.0`',
        '-p 172.17.0.1:3306:3306',
        'bypass `ufw` and `firewalld`',
        'sudo iptables -I INPUT 1 -p tcp --dport 3306 -s 172.16.0.0/12 -j ACCEPT',
        'sudo iptables -I INPUT 2 -p tcp --dport 3306 -j DROP',
        'not the interface `docker0`',
        'never run `docker compose ... -f compose.import-network.yaml up`',
        'MYSQL_HISTFILE=/dev/null',
        'ssl=verify',
        'ssl=required',
        'not encrypted',
      ],
    ],
    [
      'passing the URL',
      ['read -rs YOURLS_MYSQL_PASSWORD', '-e YOURLS_MYSQL_URL -e YOURLS_MYSQL_PASSWORD'],
    ],
    [
      'dry run and real run',
      [
        '--dry-run',
        '--on-conflict rename',
        'url_duplicate',
        'ALLOW_DUPLICATE_URLS=true',
        '#fragment',
        'url_scheme',
        'short_url_loop',
        'Orphan clicks',
        'run the same command again',
        'import.completed',
      ],
    ],
    [
      'plugins',
      [
        'Allow Hyphens in Short URLs',
        'Random ShortURLs',
        'Sample Admin Page',
        'Sample Plugin',
        'YOURLS Toolbar',
        'Random Backgrounds',
        'third-party plugins do not work',
      ],
    ],
    ['plugin data', ['data that plugins kept in the options table is not imported']],
    ['after', ['`302`', '`301`', '`/abc+`', 'renamed keyword', 'Delete the YOURLS database']],
  ])('covers %s', (_, facts) => {
    for (const fact of facts) expect(moving, fact).toContain(fact);
  });

  it('downloads exactly the import overlays that ship, checked against SHA256SUMS', () => {
    const files = /for f in ([^;]+); do/.exec(moving)?.[1]?.split(' ');
    const overlays = readdirSync(root).filter((file) =>
      /^compose\.import[a-z-]*\.yaml$/.test(file),
    );
    expect(files?.[0]).toBe('SHA256SUMS');
    expect(files?.slice(1).sort()).toEqual(overlays.sort());
    expect(moving).toContain('sha256sum -c --ignore-missing SHA256SUMS');
    // Every Compose file a command names exists.
    for (const match of readme.matchAll(/-f (compose[a-z.-]*\.yaml)/g)) {
      expect(readdirSync(root), match[1]).toContain(match[1]);
    }
  });

  it('sets YOURLS_NETWORK, the variable the network overlay reads, whenever it uses that overlay', () => {
    expect(read('compose.import-network.yaml')).toContain('${YOURLS_NETWORK:?');
    const runs = shellCommands().filter(
      (line) => line.includes('docker compose') && line.includes('compose.import-network.yaml'),
    );
    expect(runs.length).toBeGreaterThan(0);
    for (const line of runs) expect(line).toMatch(/^YOURLS_NETWORK=\S+ docker compose /);
    for (const line of shellCommands().filter(
      (l) => l.includes('docker compose') && l.includes('compose.import.yaml'),
    )) {
      expect(line).not.toContain('YOURLS_NETWORK');
    }
  });
});
