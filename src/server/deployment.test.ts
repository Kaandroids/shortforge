import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { VARIABLE_NAMES } from './operations/index.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

interface Service {
  image?: string;
  env_file?: unknown;
  environment?: Record<string, string>;
  volumes?: string[];
  read_only?: boolean;
  tmpfs?: string[];
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  pids_limit?: number;
  mem_limit?: string;
  healthcheck?: { test?: string[] };
  networks?: Record<string, { ipv4_address?: string; ipv6_address?: string }> | string[];
}
interface Compose {
  services: Record<string, Service>;
  networks?: Record<
    string,
    {
      enable_ipv6?: boolean;
      ipam?: { config?: { subnet: string; ip_range?: string; gateway?: string }[] };
    }
  >;
}
interface Workflow {
  env?: Record<string, string>;
  jobs: Record<
    string,
    {
      env?: Record<string, string>;
      services?: Record<string, { image: string }>;
      steps: { uses?: string; with?: Record<string, unknown>; run?: string }[];
    }
  >;
}

// Compose's `!reset` tag has no meaning for these checks.
const compose = (file: string) => parse(read(file).replaceAll('!reset ', '')) as Compose;
const base = compose('compose.yaml');
const caddyOverlay = compose('compose.caddy.yaml');
const workflow = (file: string) => parse(read(`.github/workflows/${file}`)) as Workflow;
const ci = workflow('ci.yml');
const workflowFiles = readdirSync(resolve(root, '.github/workflows')).filter((name) =>
  /\.ya?ml$/.test(name),
);

const services: [string, Service][] = [
  ['shortforge', { ...base.services['shortforge'] }],
  ['db', { ...base.services['db'] }],
  ['caddy', { ...caddyOverlay.services['caddy'] }],
];
const digest = /@sha256:[0-9a-f]{64}$/;

describe('the hardening of every service', () => {
  it.each(services)(
    '%s is read only, has sized tmpfs, no capability and a process limit',
    (_, s) => {
      expect(s.read_only).toBe(true);
      expect(s.tmpfs?.length).toBeGreaterThan(0);
      for (const mount of s.tmpfs ?? []) expect(mount).toMatch(/:size=\d+m/);
      expect(s.cap_drop).toEqual(['ALL']);
      expect(s.security_opt).toContain('no-new-privileges:true');
      expect(s.pids_limit).toBeGreaterThan(0);
    },
  );

  it('gives capabilities back to the database and to Caddy only, and only those named', () => {
    expect(base.services['shortforge']?.cap_add).toBeUndefined();
    expect(base.services['db']?.cap_add).toEqual([
      'CHOWN',
      'DAC_READ_SEARCH',
      'FOWNER',
      'SETGID',
      'SETUID',
    ]);
    expect(caddyOverlay.services['caddy']?.cap_add).toEqual(['NET_BIND_SERVICE']);
  });

  it('limits the memory of every service: 512 MB for the application and the database, 128 MB for Caddy', () => {
    expect(base.services['shortforge']?.mem_limit).toBe('512m');
    expect(base.services['db']?.mem_limit).toBe('512m');
    expect(caddyOverlay.services['caddy']?.mem_limit).toBe('128m');
  });
});

describe('the application service', () => {
  const app = base.services['shortforge'] as Service;

  it('has no env_file', () => {
    expect(app.env_file).toBeUndefined();
  });

  it('receives the eleven variables, DATABASE_URL and NODE_OPTIONS and nothing else', () => {
    const names = VARIABLE_NAMES;
    expect(names).toHaveLength(11);
    expect(Object.keys(app.environment ?? {}).sort()).toEqual([...names, 'NODE_OPTIONS'].sort());
  });

  it('passes no PostgreSQL superuser variable', () => {
    const text = JSON.stringify(app.environment);
    expect(text).not.toContain('POSTGRES_USER');
    expect(text).not.toContain('POSTGRES_PASSWORD');
  });

  it('connects as SHORTFORGE_DB_USER with SHORTFORGE_DB_PASSWORD to the db service', () => {
    const url = app.environment?.['DATABASE_URL'] ?? '';
    expect(url).toContain('${SHORTFORGE_DB_USER:?');
    expect(url).toContain('${SHORTFORGE_DB_PASSWORD:?');
    expect(url).toContain('${POSTGRES_DB:?');
    expect(url).toContain('@db:5432/');
  });

  it('requires SHORTFORGE_VERSION and has no default image tag', () => {
    expect(app.image).toBe(
      'ghcr.io/kaandroids/shortforge:${SHORTFORGE_VERSION:?SHORTFORGE_VERSION must be set in .env}',
    );
    expect(app.image).not.toContain('latest');
  });
});

describe('the database service and its init script', () => {
  const db = base.services['db'] as Service;
  const script = read('initdb/10-shortforge-role.sh');

  it('receives the role variables and mounts the init script read only', () => {
    for (const name of ['SHORTFORGE_DB_USER', 'SHORTFORGE_DB_PASSWORD']) {
      expect(db.environment?.[name]).toContain(`\${${name}:?`);
    }
    expect(db.volumes).toContain(
      './initdb/10-shortforge-role.sh:/docker-entrypoint-initdb.d/10-shortforge-role.sh:ro',
    );
    expect(existsSync(resolve(root, 'initdb/10-shortforge-role.sh'))).toBe(true);
  });

  it('is healthy only when the application role can connect', () => {
    const command = db.healthcheck?.test?.join(' ') ?? '';
    expect(command).toContain('psql -U $${SHORTFORGE_DB_USER} -d $${POSTGRES_DB}');
    expect(command).toContain('not rolsuper');
  });

  it('reads the password with \\getenv, checks both names and the password, and revokes CONNECT on postgres', () => {
    expect(script).not.toMatch(/set\s+-\w*u/);
    expect(script).not.toMatch(/^\s*exit\b/m);
    expect(script).toContain('\\getenv app_password SHORTFORGE_DB_PASSWORD');
    expect(script).toContain('"$POSTGRES_USER"');
    expect(script).toContain('*[!0-9a-f]*');
    expect(script).toContain('-lt 32');
    expect(script).toContain('NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
    expect(script).toContain('ALTER DATABASE :"db" OWNER TO :"app_user"');
    expect(script).toContain('REVOKE CONNECT ON DATABASE postgres FROM PUBLIC');
    expect(script).toContain('REVOKE CONNECT ON DATABASE template1 FROM PUBLIC');
    expect(script).not.toContain('grep');
    // The password is read from the environment, so no psql argument carries it.
    expect(script).not.toMatch(/psql[^\n]*SHORTFORGE_DB_PASSWORD/);
  });

  describe('when it runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'initdb-test-'));
    // A stand-in for psql that records its arguments and its input.
    writeFileSync(
      join(dir, 'psql'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/arguments"\ncat > "${dir}/input"\n`,
    );
    chmodSync(join(dir, 'psql'), 0o755);

    function run(env: Record<string, string>) {
      return spawnSync('sh', [resolve(root, 'initdb/10-shortforge-role.sh')], {
        env: { PATH: `${dir}:${process.env['PATH'] ?? ''}`, POSTGRES_DB: 'shortforge', ...env },
        encoding: 'utf8',
      });
    }
    const goodPassword = 'ab'.repeat(32);

    it('refuses a role named like the superuser', () => {
      const result = run({
        POSTGRES_USER: 'postgres',
        SHORTFORGE_DB_USER: 'postgres',
        SHORTFORGE_DB_PASSWORD: goodPassword,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        'SHORTFORGE_DB_USER must be set and differ from POSTGRES_USER',
      );
    });

    it('refuses an empty role name', () => {
      const result = run({
        POSTGRES_USER: 'postgres',
        SHORTFORGE_DB_USER: '',
        SHORTFORGE_DB_PASSWORD: goodPassword,
      });
      expect(result.status).not.toBe(0);
    });

    it.each([
      ['empty', ''],
      ['short', 'abcdef0123456789'],
      ['31 characters', 'a'.repeat(31)],
      ['uppercase', 'A'.repeat(32)],
      ['not hexadecimal', 'g'.repeat(32)],
    ])('refuses a %s password', (_, password) => {
      const result = run({
        POSTGRES_USER: 'postgres',
        SHORTFORGE_DB_USER: 'shortforge',
        SHORTFORGE_DB_PASSWORD: password,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('at least 32 hexadecimal characters');
    });

    it('accepts a good password and keeps it out of the psql arguments', () => {
      const result = run({
        POSTGRES_USER: 'postgres',
        SHORTFORGE_DB_USER: 'shortforge',
        SHORTFORGE_DB_PASSWORD: goodPassword,
      });
      expect(result.status).toBe(0);
      expect(readFileSync(join(dir, 'arguments'), 'utf8')).not.toContain(goodPassword);
      expect(readFileSync(join(dir, 'input'), 'utf8')).not.toContain(goodPassword);
    });
  });
});

describe('the Caddy network', () => {
  const caddyNetwork = (caddyOverlay.services['caddy']?.networks ?? {}) as Record<
    string,
    { ipv4_address?: string; ipv6_address?: string }
  >;

  it('has IPv6 with a unique-local subnet and Caddy has an address in each family', () => {
    const network = caddyOverlay.networks?.['proxy'];
    expect(network?.enable_ipv6).toBe(true);
    const subnets = (network?.ipam?.config ?? []).map((entry) => entry.subnet);
    expect(subnets).toEqual(['10.213.0.0/29', 'fd5f:213::/64']);
    expect(caddyNetwork['proxy']).toEqual({
      ipv4_address: '10.213.0.2',
      ipv6_address: 'fd5f:213::2',
    });
  });

  it('hands the other containers addresses outside the ones Caddy has', () => {
    const config = caddyOverlay.networks?.['proxy']?.ipam?.config;
    expect(config?.map((entry) => entry.ip_range)).toEqual(['10.213.0.4/30', 'fd5f:213::1:0/112']);
    expect(config?.map((entry) => entry.gateway)).toEqual(['10.213.0.1', 'fd5f:213::1']);
  });

  it('makes TRUST_PROXY name both Caddy addresses and nothing else', () => {
    const trust = caddyOverlay.services['shortforge']?.environment?.['TRUST_PROXY'];
    expect(trust?.split(',').sort()).toEqual(['10.213.0.2', 'fd5f:213::2']);
  });
});

describe('the import overlays', () => {
  it('compose.import.yaml only maps host.docker.internal to the host gateway', () => {
    const overlay = parse(read('compose.import.yaml')) as {
      services: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(overlay)).toEqual(['services']);
    expect(overlay.services).toEqual({
      shortforge: { extra_hosts: ['host.docker.internal:host-gateway'] },
    });
  });

  it('compose.import-network.yaml only joins an existing network named by YOURLS_NETWORK', () => {
    const overlay = parse(read('compose.import-network.yaml')) as {
      services: Record<string, Record<string, unknown>>;
      networks: Record<string, { external?: boolean; name?: string }>;
    };
    expect(overlay.services).toEqual({ shortforge: { networks: ['default', 'yourls'] } });
    expect(overlay.networks).toEqual({
      yourls: {
        external: true,
        name: '${YOURLS_NETWORK:?Set YOURLS_NETWORK to the Docker network of the YOURLS database}',
      },
    });
  });

  it('are checked by CI together with compose.yaml, and without YOURLS_NETWORK the network overlay fails', () => {
    const steps = ci.jobs['build']?.steps ?? [];
    const overlays = steps.find((step) => step.run?.includes('for overlay in compose.*.yaml'));
    expect(overlays?.run).toContain('YOURLS_NETWORK=');
    expect(overlays?.run).toContain('Set YOURLS_NETWORK to the Docker network');
  });
});

describe('the pinned images', () => {
  const composeImages = [
    base.services['db']?.image,
    caddyOverlay.services['caddy']?.image,
  ] as string[];
  const ciImages = Object.values(ci.jobs).flatMap((job) =>
    Object.values(job.services ?? {}).map((service) => service.image),
  );
  const dockerfileImages = [...read('Dockerfile').matchAll(/^FROM (\S+)/gm)]
    .map((match) => match[1] as string)
    .filter((image) => !['base', 'deps', 'build', 'country', 'prod-deps'].includes(image));

  it.each([...composeImages, ...ciImages, ...dockerfileImages].map((image) => [image]))(
    '%s is pinned by digest',
    (image) => {
      expect(image).toMatch(digest);
    },
  );

  it('finds the images it checks', () => {
    expect(composeImages).toHaveLength(2);
    expect(ciImages.length).toBeGreaterThanOrEqual(1);
    expect(dockerfileImages).toHaveLength(2);
  });

  it('uses the same PostgreSQL digest in CI and in Compose', () => {
    const postgresOf = (images: string[]) =>
      images.filter((image) => image.startsWith('postgres:'));
    expect(postgresOf(ciImages)).toHaveLength(1);
    expect(postgresOf(ciImages)).toEqual(postgresOf(composeImages));
  });
});

describe('the workflows', () => {
  it.each(workflowFiles.map((name) => [name]))(
    '%s pins every action to a 40-character commit',
    (name) => {
      const uses = [...read(`.github/workflows/${name}`).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map(
        (match) => match[1] as string,
      );
      for (const action of uses) {
        if (action.startsWith('./')) continue;
        expect(action, action).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
    },
  );

  it('keeps no PostgreSQL variable at the level of the workflow', () => {
    for (const name of workflowFiles) {
      const env = workflow(name).env ?? {};
      expect(Object.keys(env).filter((key) => key.startsWith('POSTGRES_'))).toEqual([]);
    }
  });

  it('scopes the database variables to the jobs that need them', () => {
    expect(ci.jobs['build']?.env).toBeUndefined();
    expect(ci.jobs['test']?.env?.['POSTGRES_USER']).toBe('postgres');
    const e2e = ci.jobs['e2e']?.env ?? {};
    expect(e2e['POSTGRES_USER']).toBe('postgres');
    expect(e2e['SHORTFORGE_DB_USER']).toBe('shortforge');
    expect(e2e['SHORTFORGE_DB_PASSWORD']).toMatch(/^[0-9a-f]{32,}$/);
  });

  it('scans the image in the build job with an explicit Grype version and fails on fixable high findings', () => {
    const scan = ci.jobs['build']?.steps.find((step) =>
      step.uses?.startsWith('anchore/scan-action@'),
    );
    expect(scan?.with?.['grype-version']).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(scan?.with?.['severity-cutoff']).toBe('high');
    expect(scan?.with?.['only-fixed']).toBe(true);
    expect(scan?.with?.['fail-build']).toBe(true);
  });

  it('gives every .grype.yaml exception a reason with a review date', () => {
    const config = parse(read('.grype.yaml')) as {
      ignore?: { vulnerability?: string; reason?: string }[];
    };
    for (const exception of config.ignore ?? []) {
      expect(exception.vulnerability).toMatch(/^(CVE|GHSA)-/);
      expect(exception.reason?.trim().length).toBeGreaterThan(20);
      expect(exception.reason).toMatch(/\d{4}-\d{2}-\d{2}/);
    }
  });
});

describe('the image and the example environment', () => {
  it('removes npm, npx, yarn and corepack from the runtime stage', () => {
    const runtime =
      read('Dockerfile')
        .split(/^FROM /m)
        .at(-1) ?? '';
    for (const name of ['npm', 'npx', 'yarn', 'corepack']) {
      expect(runtime).toContain(`/usr/local/bin/${name}`);
    }
    expect(runtime).toContain('/usr/local/lib/node_modules/npm');
    expect(runtime).toContain('/usr/local/lib/node_modules/corepack');
    expect(runtime.indexOf('rm -rf')).toBeLessThan(runtime.indexOf('USER node'));
  });

  it('names the role variables and a released version, with the superuser as postgres', () => {
    const example = read('.env.example');
    expect(example).toMatch(/^POSTGRES_USER=postgres$/m);
    expect(example).toMatch(/^SHORTFORGE_DB_USER=shortforge$/m);
    expect(example).toMatch(/^SHORTFORGE_DB_PASSWORD=$/m);
    expect(example).toMatch(/^SHORTFORGE_VERSION=\d+\.\d+\.\d+$/m);
  });
});
