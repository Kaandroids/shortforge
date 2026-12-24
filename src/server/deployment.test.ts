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

describe('the development file', () => {
  it('sets the TRUST_PROXY of the browser tests, as the application itself trusts no proxy', () => {
    const trust = compose('compose.dev.yaml').services['shortforge']?.environment?.['TRUST_PROXY'];
    expect(trust).toContain('172.16.0.0/12');
    expect(trust).not.toContain('*');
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

describe('the release check overlay', () => {
  const overlay = compose('compose.release-check.yaml') as Compose & {
    services: Record<string, Service & { cpus?: number; ports?: string[] }>;
  };

  it('gives one CPU to the application, the database and Caddy, and changes nothing else of them', () => {
    for (const name of ['shortforge', 'db', 'caddy']) {
      expect(overlay.services[name], name).toEqual({ cpus: 1 });
    }
  });

  it('adds the YOURLS source database pinned by digest, reachable from this machine only', () => {
    const source = overlay.services['yourls-db'];
    expect(source?.image).toMatch(/^mariadb:10\.11@sha256:[0-9a-f]{64}$/);
    expect(source?.ports).toEqual(['127.0.0.1::3306']);
    expect(source?.environment?.['MARIADB_ROOT_PASSWORD']).toContain(
      '${RELEASE_CHECK_YOURLS_PASSWORD:?',
    );
  });

  it('is checked by CI together with compose.yaml and compose.caddy.yaml', () => {
    const steps = ci.jobs['build']?.steps ?? [];
    const overlays = steps.find((step) => step.run?.includes('for overlay in compose.*.yaml'));
    expect(overlays?.run).toContain(
      'docker compose -f compose.yaml -f compose.caddy.yaml -f "${overlay}" config --quiet',
    );
    expect(overlays?.run).toContain('RELEASE_CHECK_YOURLS_PASSWORD=');
  });
});

interface Job {
  needs?: string | string[];
  outputs?: Record<string, string>;
  environment?: string;
  permissions?: Record<string, string>;
  steps: {
    name?: string;
    id?: string;
    uses?: string;
    with?: Record<string, unknown>;
    env?: Record<string, string>;
    run?: string;
    'working-directory'?: string;
  }[];
}
const jobsOf = (file: string) =>
  (parse(read(`.github/workflows/${file}`)) as { jobs: Record<string, Job> }).jobs;

describe('the release workflow', () => {
  const release = parse(read('.github/workflows/release.yml')) as {
    on: { push?: { tags?: string[] } };
    permissions?: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const verify = release.jobs['verify'] as Job;
  const publish = release.jobs['publish'] as Job;
  const action = (job: Job, name: string) =>
    job.steps.find((step) => step.uses?.startsWith(`${name}@`));
  const runs = (job: Job) => job.steps.map((step) => step.run ?? '').join('\n');

  it('runs on version tags with the jobs verify and publish, publish after verify', () => {
    expect(release.on.push?.tags).toEqual(['v*']);
    expect(Object.keys(release.jobs)).toEqual(['verify', 'publish']);
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(publish.needs).toBe('verify');
  });

  it('verifies with read rights only: checks the tag, builds once, runs the release check, scans and makes the SBOM', () => {
    expect(verify.permissions).toEqual({ contents: 'read' });
    expect(action(verify, 'actions/checkout')?.with?.['persist-credentials']).toBe(false);
    const commands = runs(verify);
    expect(action(verify, 'actions/checkout')?.with?.['fetch-depth']).toBe(0);
    expect(commands).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    expect(commands).not.toContain('git fetch');
    expect(commands).toContain("require('./package.json').version");
    expect(commands).toContain("sed -n 's/^SHORTFORGE_VERSION=//p' .env.example");
    const builds = verify.steps.filter((step) =>
      step.uses?.startsWith('docker/build-push-action@'),
    );
    expect(builds).toHaveLength(1);
    expect(builds[0]?.with).toMatchObject({ load: true, push: false });
    expect(commands).toContain(
      'pnpm release:check --version "${VERSION}" --image "${IMAGE_ID}" --out release-check',
    );
    const scan = action(verify, 'anchore/scan-action');
    expect(scan?.with).toMatchObject({
      'fail-build': true,
      'only-fixed': true,
      'severity-cutoff': 'high',
    });
    expect(scan?.with?.['grype-version']).toMatch(/^v\d+\.\d+\.\d+$/);
    const sbom = action(verify, 'anchore/sbom-action');
    expect(sbom?.with).toMatchObject({ format: 'spdx-json', 'output-file': 'sbom.spdx.json' });
    expect(sbom?.with?.['syft-version']).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(commands).toContain('docker save --output image.tar');
    // The release check runs before the scan and the SBOM, and all before the upload.
    const order = (match: (step: Job['steps'][number]) => boolean) => verify.steps.findIndex(match);
    const check = order((step) => step.run?.includes('pnpm release:check') ?? false);
    expect(check).toBeGreaterThan(0);
    expect(order((step) => step.uses?.startsWith('anchore/sbom-action@') ?? false)).toBeGreaterThan(
      check,
    );
    expect(
      order((step) => step.uses?.startsWith('actions/upload-artifact@') ?? false),
    ).toBeGreaterThan(check);
  });

  it('publishes in the release environment with the four rights, no checkout and no installation', () => {
    expect(publish.environment).toBe('release');
    expect(publish.permissions).toEqual({
      contents: 'write',
      packages: 'write',
      'id-token': 'write',
      attestations: 'write',
    });
    expect(action(publish, 'actions/checkout')).toBeUndefined();
    expect(runs(publish)).not.toMatch(/pnpm|npm |yarn/);
    const commands = runs(publish);
    expect(commands).toContain('docker load --input image.tar');
    expect(commands).toContain('docker push "${image}:${VERSION}"');
    expect(commands).toContain('docker push "${image}:latest"');
  });

  it('refuses an image other than the one verify recorded, by the job output and not a file', () => {
    expect(verify.outputs?.['image-id']).toBe('${{ steps.image.outputs.id }}');
    const load = publish.steps.find((step) => step.run?.includes('docker load') ?? false);
    expect(load?.env?.['EXPECTED_ID']).toBe('${{ needs.verify.outputs.image-id }}');
    expect(load?.run).toContain('[ "${loaded}" = "${EXPECTED_ID}" ]');
    expect(runs(verify)).not.toContain('image-id.txt');
    expect(runs(publish)).not.toContain('image-id.txt');
  });

  it('refuses release files other than the ones verify summed, before anything is pushed', () => {
    expect(verify.outputs?.['sums-sha256']).toBe('${{ steps.files.outputs.sums-sha256 }}');
    const files = verify.steps.find((step) => step.id === 'files');
    expect(files?.run).toContain('> SHA256SUMS');
    expect(files?.run).toContain(
      'echo "sums-sha256=$(sha256sum SHA256SUMS | cut -d \' \' -f 1)" >> "$GITHUB_OUTPUT"',
    );
    const index = (match: (step: Job['steps'][number]) => boolean) =>
      publish.steps.findIndex(match);
    const check = index((step) => step.env?.['SUMS_SHA256'] !== undefined);
    const sums = publish.steps[check];
    expect(sums?.env?.['SUMS_SHA256']).toBe('${{ needs.verify.outputs.sums-sha256 }}');
    expect(sums?.['working-directory']).toBe('release-files');
    expect(sums?.run).toContain('echo "${SUMS_SHA256}  SHA256SUMS" | sha256sum --check --strict -');
    expect(sums?.run).toContain('sha256sum --check --strict SHA256SUMS');
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(index((step) => step.run?.includes('docker push') ?? false));
    expect(runs(publish)).not.toContain('> SHA256SUMS');
  });

  it('pushes the version, attests it, and only then pushes latest', () => {
    const index = (match: (step: Job['steps'][number]) => boolean) =>
      publish.steps.findIndex(match);
    const version = index(
      (step) => step.run?.includes('docker push "${image}:${VERSION}"') ?? false,
    );
    const attest = index(
      (step) => step.uses?.startsWith('actions/attest-build-provenance@') ?? false,
    );
    const latest = index((step) => step.run?.includes('docker push "${image}:latest"') ?? false);
    expect(version).toBeGreaterThanOrEqual(0);
    expect(attest).toBeGreaterThan(version);
    expect(latest).toBeGreaterThan(attest);
    expect(publish.steps[version]?.run).not.toContain('latest');
  });

  it('attests the provenance of the pushed digest in the registry and creates a draft release from the tag', () => {
    const attest = action(publish, 'actions/attest-build-provenance');
    expect(attest?.with).toEqual({
      'subject-name': 'ghcr.io/kaandroids/shortforge',
      'subject-digest': '${{ steps.push.outputs.digest }}',
      'push-to-registry': true,
    });
    expect(runs(publish)).toContain(
      'gh release create "v${VERSION}" --repo "$GITHUB_REPOSITORY" --draft --verify-tag',
    );
  });

  describe('its assets', () => {
    // verify copies each file under its asset name: `cp <file> release-files/<asset>`.
    const staged = [...runs(verify).matchAll(/^\s*cp (\S+) release-files\/(\S+)$/gm)].map(
      (match) => ({ source: match[1] as string, asset: match[2] as string }),
    );
    const assets = staged.map((entry) => entry.asset);
    const publishRun = runs(publish);
    const summed = /sha256sum ([^>\n]+) > SHA256SUMS/.exec(runs(verify))?.[1]?.trim().split(/\s+/);
    const uploaded = /--notes-file \S+ \\\n\s*([^\n]+)/.exec(publishRun)?.[1]?.trim().split(/\s+/);

    it('are the deployment files, the SBOM and the release check results, under names without folders or a leading dot', () => {
      expect(assets).toEqual([
        'compose.yaml',
        'compose.caddy.yaml',
        'compose.import.yaml',
        'compose.import-network.yaml',
        'Caddyfile',
        'env.example',
        '10-shortforge-role.sh',
        'sbom.spdx.json',
        'release-check.json',
        'release-check.md',
      ]);
      expect(staged.find((entry) => entry.asset === 'env.example')?.source).toBe('.env.example');
      expect(staged.find((entry) => entry.asset === '10-shortforge-role.sh')?.source).toBe(
        'initdb/10-shortforge-role.sh',
      );
      for (const { source, asset } of staged) {
        expect(asset).not.toMatch(/^\.|\//);
        if (
          !['sbom.spdx.json', 'release-check/result.json', 'release-check/result.md'].includes(
            source,
          )
        ) {
          expect(existsSync(resolve(root, source)), source).toBe(true);
        }
      }
      expect(assets).not.toContain('image.tar');
    });

    it('come with SHA256SUMS over every other asset, and are all uploaded', () => {
      expect(summed).toEqual(assets);
      expect(uploaded).toEqual(['SHA256SUMS', ...assets]);
    });

    it('keep the SHA256SUMS verify computed: nothing in the workflow makes it again', () => {
      const workflow = read('.github/workflows/release.yml');
      // verify writes it once; publish checks that exact file, attests it and only uploads it.
      expect(runs(verify).match(/>\s*"?SHA256SUMS\b/g)).toHaveLength(1);
      for (const step of publish.steps) {
        const code = step.run ?? '';
        expect(code, step.name).not.toMatch(/>>?\s*["']?[^\s"']*SHA256SUMS\b/);
        expect(code, step.name).not.toMatch(
          /\b(?:tee|cp|mv|install|ln|sed\s+-i|dd)\b[^\n]*SHA256SUMS\b/,
        );
      }
      expect(publishRun).not.toMatch(/gh\s+release\s+upload|gh\s+release\s+delete-asset|--clobber/);
      // The step that checks SUMS_SHA256 and the one that creates the release see the same file.
      const checks = publish.steps.find((step) => step.env?.['SUMS_SHA256'] !== undefined);
      const create = publish.steps.find((step) => step.run?.includes('gh release create'));
      expect(checks?.['working-directory']).toBe('release-files');
      expect(create?.['working-directory']).toBe(checks?.['working-directory']);
      // The comment says so, and none of the comments says the opposite.
      const comments = workflow
        .split('\n')
        .filter((line) => /^\s*#/.test(line))
        .join('\n');
      expect(comments).toContain('SHA256SUMS stays as verify computed it');
      expect(comments).not.toMatch(
        /\b(?:make|makes|making|regenerate\w*|recompute\w*|replace\w*)\b[^\n]*SHA256SUMS|SHA256SUMS[^\n]*\bagain\b/i,
      );
      const design = read('docs/design/M5-importer-and-release.md');
      expect(design).not.toMatch(/\bmakes?\b[^.\n]*SHA256SUMS`? again/);
      expect(design).toContain('`SHA256SUMS` is not made again');
    });

    it('attests SHA256SUMS before the release is created, so a replaced copy is detectable', () => {
      const attests = publish.steps.filter((step) =>
        step.uses?.startsWith('actions/attest-build-provenance@'),
      );
      const image = attests.find((step) => step.with?.['subject-digest'] !== undefined);
      const sums = attests.find((step) => step.with?.['subject-path'] !== undefined);
      expect(attests).toHaveLength(2);
      expect(sums?.with?.['subject-path']).toBe('release-files/SHA256SUMS');
      expect(sums?.uses).toBe(image?.uses);
      expect(sums?.uses).toMatch(/@[0-9a-f]{40}$/);
      const create = publish.steps.findIndex((step) => step.run?.includes('gh release create'));
      expect(publish.steps.indexOf(sums as (typeof publish.steps)[number])).toBeLessThan(create);
    });

    it('have the maintainer attach the two files with their own checksums and publish, with no change to SHA256SUMS', () => {
      const steps = read('docs/architecture/infrastructure.md');
      const item = /6\. \*\*Complete and publish the draft[\s\S]*?\n7\. /.exec(steps)?.[0] ?? '';
      const block = /```sh\n([\s\S]*?)```/.exec(item)?.[1] ?? '';
      expect(
        block
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      ).toEqual([
        'v=<version>',
        'gh release download "v$v" --repo kaandroids/shortforge --dir "draft-v$v" && (cd "draft-v$v" && sha256sum -c SHA256SUMS) &&',
        'sha256sum reference-vm.md yourls-rehearsal.md > MAINTAINER-SHA256SUMS &&',
        'gh release upload "v$v" --repo kaandroids/shortforge reference-vm.md yourls-rehearsal.md MAINTAINER-SHA256SUMS &&',
        'gh release edit "v$v" --repo kaandroids/shortforge --draft=false',
      ]);
      expect(item).toContain('no attestation covers it or the two files');
    });

    it('are checked by the README quick start through SHA256SUMS only', () => {
      const readme = read('README.md');
      expect(readme).not.toContain('MAINTAINER-SHA256SUMS');
      const checks = readme.split('\n').filter((line) => /sha256sum\s+(-c|--check)/.test(line));
      expect(checks.length).toBeGreaterThanOrEqual(2);
      for (const line of checks)
        expect(line.trim()).toBe('sha256sum -c --ignore-missing SHA256SUMS');
      expect(uploaded).not.toContain('MAINTAINER-SHA256SUMS');
    });

    it('include every file the README downloads from a release, under the same name', () => {
      const readme = read('README.md');
      const downloads = [...readme.matchAll(/for f in ([^;]+); do\n\s*curl [^\n]*"\$base\/\$f"/g)];
      expect(downloads.length).toBeGreaterThanOrEqual(2);
      for (const match of downloads) {
        for (const file of (match[1] as string).trim().split(/\s+/)) {
          expect(uploaded, file).toContain(file);
        }
      }
      expect(readme).toContain('releases/download/v$v');
    });
  });
});

describe('the release check workflow', () => {
  const workflowText = parse(read('.github/workflows/release-check.yml')) as {
    on: Record<string, unknown>;
    permissions?: Record<string, string>;
  };
  const jobs = jobsOf('release-check.yml');
  const steps = Object.values(jobs).flatMap((job) => job.steps);

  it('runs by hand on any branch with read rights only, and publishes nothing', () => {
    expect(Object.keys(workflowText.on)).toEqual(['workflow_dispatch']);
    expect(workflowText.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(jobs)) expect(job.permissions).toEqual({ contents: 'read' });
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    const text = steps.map((step) => step.run ?? '').join('\n');
    expect(text).toContain('pnpm release:check --version');
    expect(text).not.toMatch(/docker push|gh release/);
    expect(steps.some((step) => step.uses?.startsWith('anchore/scan-action@'))).toBe(true);
    expect(steps.some((step) => step.uses?.startsWith('anchore/sbom-action@'))).toBe(true);
    expect(steps.some((step) => step.uses?.startsWith('docker/login-action@'))).toBe(false);
  });
});
