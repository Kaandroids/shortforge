import { describe, expect, it, vi } from 'vitest';
import { envSchema, getConfig, initConfig, parseConfig, type Config } from './config.js';

const base = {
  PUBLIC_URL: 'https://links.example.com',
  DATABASE_URL: 'postgres://db.internal/app',
};

function config(env: Record<string, string | undefined>): Config {
  const result = parseConfig({ ...base, ...env });
  if (!result.ok) throw new Error(result.message);
  return result.config;
}

function message(env: Record<string, string | undefined>): string {
  const result = parseConfig({ ...base, ...env });
  if (result.ok) throw new Error('expected a configuration error');
  return result.message;
}

describe('defaults', () => {
  it('gives every optional variable its default when only the required ones are set', () => {
    expect(config({})).toEqual({
      publicUrl: 'https://links.example.com',
      databaseUrl: 'postgres://db.internal/app',
      siteTimezone: 'UTC',
      clickRetentionDays: 180,
      publicStats: true,
      allowDuplicateUrls: false,
      keywordLength: 6,
      trustProxy: [],
      trustProxyIsDefault: true,
      corsOrigins: [],
      homeUrl: undefined,
      logLevel: 'info',
    });
  });

  it('trusts no proxy while TRUST_PROXY is unset or blank', () => {
    expect(config({}).trustProxy).toEqual([]);
    expect(config({ TRUST_PROXY: '' }).trustProxy).toEqual([]);
  });

  it('marks TRUST_PROXY as default only while it is unset or blank', () => {
    expect(config({}).trustProxyIsDefault).toBe(true);
    expect(config({ TRUST_PROXY: '  ' }).trustProxyIsDefault).toBe(true);
    expect(config({ TRUST_PROXY: 'none' }).trustProxyIsDefault).toBe(false);
    expect(config({ TRUST_PROXY: '10.213.0.2' }).trustProxyIsDefault).toBe(false);
  });

  it('treats an empty or blank value like an unset one', () => {
    const blank = Object.fromEntries(
      Object.keys(envSchema.shape)
        .filter((name) => name !== 'PUBLIC_URL' && name !== 'DATABASE_URL')
        .map((name) => [name, '  ']),
    );
    expect(config(blank)).toEqual(config({}));
  });

  it('ignores variables it does not know', () => {
    expect(config({ POSTGRES_PASSWORD: 'x', YOURLS_MYSQL_URL: 'x', PRIVATE: 'true' })).toEqual(
      config({}),
    );
  });
});

describe('the schema', () => {
  it('has exactly the eleven variables', () => {
    expect(Object.keys(envSchema.shape).sort()).toEqual(
      [
        'ALLOW_DUPLICATE_URLS',
        'CLICK_RETENTION_DAYS',
        'CORS_ORIGINS',
        'DATABASE_URL',
        'HOME_URL',
        'KEYWORD_LENGTH',
        'LOG_LEVEL',
        'PUBLIC_STATS',
        'PUBLIC_URL',
        'SITE_TIMEZONE',
        'TRUST_PROXY',
      ].sort(),
    );
  });

  it('does not read the YOURLS database variables', () => {
    expect(Object.keys(envSchema.shape)).not.toContain('YOURLS_MYSQL_URL');
    expect(Object.keys(envSchema.shape)).not.toContain('YOURLS_MYSQL_PASSWORD');
  });
});

describe('required variables', () => {
  it('names a missing PUBLIC_URL and DATABASE_URL, empty or unset', () => {
    expect(message({ PUBLIC_URL: undefined, DATABASE_URL: ' ' })).toBe(
      'Configuration error: PUBLIC_URL is required; DATABASE_URL is required.',
    );
  });
});

describe('PUBLIC_URL', () => {
  it.each([
    ['https://links.example.com', 'https://links.example.com'],
    ['https://links.example.com/', 'https://links.example.com'],
    ['  http://localhost:3000/ ', 'http://localhost:3000'],
    ['HTTPS://Links.Example.com:443', 'https://links.example.com'],
  ])('accepts %s as %s', (value, origin) => {
    expect(config({ PUBLIC_URL: value }).publicUrl).toBe(origin);
  });

  it.each([
    'https://links.example.com/s',
    'https://links.example.com//',
    'https://links.example.com/?a=b',
    'https://links.example.com?',
    'https://links.example.com/#top',
    'https://links.example.com#',
    ['https://', 'user', '@links.example.com'].join(''),
    ['https://', 'user', ':', 'pw', '@links.example.com'].join(''),
    'ftp://links.example.com',
    'links.example.com',
    '/path',
  ])('refuses %s', (value) => {
    expect(message({ PUBLIC_URL: value })).toBe(
      'Configuration error: PUBLIC_URL must be an http or https address without a path, query, fragment or credentials.',
    );
  });
});

describe('DATABASE_URL', () => {
  it.each(['postgres://db/app', 'postgresql://db:5432/app'])('accepts %s', (value) => {
    expect(config({ DATABASE_URL: value }).databaseUrl).toBe(value);
  });

  it.each(['mysql://db/app', 'db', 'http://db/app'])('refuses %s', (value) => {
    expect(message({ DATABASE_URL: value })).toBe(
      'Configuration error: DATABASE_URL must be a URL that starts with postgres: or postgresql:.',
    );
  });

  it('never prints the value, a password included', () => {
    const secret = 'hunter2-secret-probe';
    const url = ['mysql', '://', 'app', ':', secret, '@', 'db/app'].join('');
    const text = message({ DATABASE_URL: url, KEYWORD_LENGTH: secret, LOG_LEVEL: secret });
    expect(text).not.toContain(secret);
    expect(text).not.toContain('app');
    expect(text).toContain('DATABASE_URL');
  });
});

describe('SITE_TIMEZONE', () => {
  it.each(['Europe/Berlin', 'America/New_York', 'UTC'])('accepts %s', (value) => {
    expect(config({ SITE_TIMEZONE: value }).siteTimezone).toBe(value);
  });

  it.each(['Mars/Base', 'Berlin', 'GMT+99'])('refuses %s', (value) => {
    expect(message({ SITE_TIMEZONE: value })).toBe(
      'Configuration error: SITE_TIMEZONE must be an IANA time zone such as UTC or Europe/Berlin.',
    );
  });
});

describe('integers', () => {
  it.each([
    ['CLICK_RETENTION_DAYS', 'clickRetentionDays', [0, 1, 3650]],
    ['KEYWORD_LENGTH', 'keywordLength', [1, 6, 100]],
  ] as const)('%s accepts the range ends', (name, field, values) => {
    for (const value of values) {
      expect(config({ [name]: String(value) })[field]).toBe(value);
    }
  });

  it.each([
    ['CLICK_RETENTION_DAYS', ['3651', '-1', '1.5', '1e2', '+5', 'abc', '0x10', '99999999999']],
    ['KEYWORD_LENGTH', ['0', '101', '6.5', '-6', '1e1', ' six', '06x']],
  ] as const)('%s refuses what is not digits in range', (name, values) => {
    for (const value of values) {
      expect(message({ [name]: value }), value).toContain(`${name} must be an integer from`);
    }
  });

  it('says the range in the message', () => {
    expect(message({ CLICK_RETENTION_DAYS: '4000' })).toBe(
      'Configuration error: CLICK_RETENTION_DAYS must be an integer from 0 to 3650.',
    );
    expect(message({ KEYWORD_LENGTH: '0' })).toBe(
      'Configuration error: KEYWORD_LENGTH must be an integer from 1 to 100.',
    );
  });
});

describe('booleans', () => {
  it.each([
    ['PUBLIC_STATS', 'publicStats'],
    ['ALLOW_DUPLICATE_URLS', 'allowDuplicateUrls'],
  ] as const)('%s accepts true and false in any case', (name, field) => {
    for (const word of ['true', 'TRUE', 'True', ' true ']) {
      expect(config({ [name]: word })[field]).toBe(true);
    }
    for (const word of ['false', 'FALSE', 'False']) {
      expect(config({ [name]: word })[field]).toBe(false);
    }
  });

  it.each(['PUBLIC_STATS', 'ALLOW_DUPLICATE_URLS'])('%s refuses other words', (name) => {
    for (const word of ['yes', 'no', '1', '0', 'on', 'off', 'tru', 'truee']) {
      expect(message({ [name]: word }), word).toBe(
        `Configuration error: ${name} must be true or false.`,
      );
    }
  });

  it('gives ALLOW_DUPLICATE_URLS false unless it is true', () => {
    expect(config({}).allowDuplicateUrls).toBe(false);
    expect(config({ ALLOW_DUPLICATE_URLS: '' }).allowDuplicateUrls).toBe(false);
    expect(config({ ALLOW_DUPLICATE_URLS: 'true' }).allowDuplicateUrls).toBe(true);
  });
});

describe('TRUST_PROXY', () => {
  it('accepts addresses and ranges, trimming each item', () => {
    expect(
      config({ TRUST_PROXY: '10.213.0.2, 192.168.0.0/16 ,::1,2001:db8::/32' }).trustProxy,
    ).toEqual(['10.213.0.2', '192.168.0.0/16', '::1', '2001:db8::/32']);
  });

  it('gives an empty list for none', () => {
    expect(config({ TRUST_PROXY: 'none' }).trustProxy).toEqual([]);
  });

  it.each([
    '*',
    'true',
    'false',
    '10.0.0.0/33',
    '::1/129',
    '10.0.0.0/x',
    '10.0.0.1/8/8',
    '999.1.1.1',
    'proxy.local',
    '10.0.0.1,',
    ',10.0.0.1',
    'none,10.0.0.1',
    '10.0.0.0/',
    '0.0.0.0/0',
    '::/0',
    '10.0.0.0/0',
    '2001:db8::/00',
  ])('refuses %s', (value) => {
    expect(message({ TRUST_PROXY: value })).toBe(
      'Configuration error: TRUST_PROXY must be a comma-separated list of IP addresses or CIDR ranges, or none.',
    );
  });
});

describe('CORS_ORIGINS', () => {
  it('accepts origins', () => {
    expect(
      config({ CORS_ORIGINS: 'https://app.example.com, http://localhost:5173' }).corsOrigins,
    ).toEqual(['https://app.example.com', 'http://localhost:5173']);
  });

  it.each([
    '*',
    'https://a.example.com/',
    'https://a.example.com/x',
    'a.example.com',
    'ftp://a.example.com',
    'https://a.example.com,*',
    'https://a.example.com,',
  ])('refuses %s', (value) => {
    expect(message({ CORS_ORIGINS: value })).toBe(
      'Configuration error: CORS_ORIGINS must be a comma-separated list of http or https origins without a path.',
    );
  });
});

describe('HOME_URL', () => {
  it('is unset by default and accepts an http or https address', () => {
    expect(config({}).homeUrl).toBeUndefined();
    expect(config({ HOME_URL: 'https://example.com/home?a=1' }).homeUrl).toBe(
      'https://example.com/home?a=1',
    );
  });

  it('keeps the parsed form: a bare host gets its slash, a non-ASCII host its punycode', () => {
    expect(config({ HOME_URL: 'https://example.com' }).homeUrl).toBe('https://example.com/');
    expect(config({ HOME_URL: 'https://b\u00fccher.example/\u00e4' }).homeUrl).toBe(
      'https://xn--bcher-kva.example/%C3%A4',
    );
  });

  it('drops a tab inside the address, as the URL parser does, so that it never reaches Location', () => {
    const home = config({ HOME_URL: 'https://exa\tmple.com/ho\tme' }).homeUrl;
    expect(home).toBe('https://example.com/home');
    expect(home).toMatch(/^[\x21-\x7e]+$/);
  });

  it.each(['https://user@example.com', 'https://user:secret@example.com/home'])(
    'refuses a credential in %s',
    (value) => {
      expect(message({ HOME_URL: value })).toBe(
        'Configuration error: HOME_URL must be an http or https address.',
      );
    },
  );

  it.each(['example.com', 'ftp://example.com', 'not a url', 'javascript:alert(1)'])(
    'refuses %s',
    (value) => {
      expect(message({ HOME_URL: value })).toBe(
        'Configuration error: HOME_URL must be an http or https address.',
      );
    },
  );
});

describe('LOG_LEVEL', () => {
  it.each(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])('accepts %s', (level) => {
    expect(config({ LOG_LEVEL: level }).logLevel).toBe(level);
  });

  it.each(['silent', 'verbose', 'INFO', '3'])('refuses %s', (value) => {
    expect(message({ LOG_LEVEL: value })).toBe(
      'Configuration error: LOG_LEVEL must be fatal, error, warn, info, debug or trace.',
    );
  });
});

describe('errors', () => {
  it('names every faulty variable in one message, in schema order', () => {
    expect(
      message({ PUBLIC_URL: undefined, KEYWORD_LENGTH: '6.5', PUBLIC_STATS: '1', LOG_LEVEL: 'x' }),
    ).toBe(
      'Configuration error: PUBLIC_URL is required; PUBLIC_STATS must be true or false; KEYWORD_LENGTH must be an integer from 1 to 100; LOG_LEVEL must be fatal, error, warn, info, debug or trace.',
    );
  });

  it('is a single line', () => {
    expect(message({ KEYWORD_LENGTH: 'x', LOG_LEVEL: 'x' })).not.toContain('\n');
  });
});

describe('getConfig', () => {
  it('returns the stored configuration, deeply frozen', () => {
    const result = initConfig({ ...base });
    expect(result.ok).toBe(true);
    const stored = getConfig();
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.trustProxy)).toBe(true);
    expect(() => {
      (stored as { keywordLength: number }).keywordLength = 9;
    }).toThrow(TypeError);
    expect(() => {
      (stored.corsOrigins as string[]).push('https://x.example.com');
    }).toThrow(TypeError);
    expect(getConfig().keywordLength).toBe(6);
  });

  it('keeps the previous configuration when a later one is refused', () => {
    initConfig({ ...base });
    const result = initConfig({ ...base, KEYWORD_LENGTH: 'x' });
    expect(result.ok).toBe(false);
    expect(getConfig().keywordLength).toBe(6);
  });
});

describe('before initialisation', () => {
  it('getConfig throws', async () => {
    vi.resetModules();
    const fresh = await import('./config.js');
    expect(() => fresh.getConfig()).toThrow('before initConfig');
  });
});

describe('an error with no variable to name', () => {
  it('uses a generic message from the catalogue', () => {
    const failure = {
      success: false,
      error: { issues: [{ code: 'custom', message: 'x', path: [] }] },
    };
    const spy = vi.spyOn(envSchema, 'safeParse').mockReturnValueOnce(failure as never);
    try {
      expect(message({})).toBe('Configuration error: the environment could not be read.');
    } finally {
      spy.mockRestore();
    }
  });
});
