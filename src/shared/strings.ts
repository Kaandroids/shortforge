// The string catalogue: every text the application shows or logs lives here, so that a
// translation or a wording change touches one file.
export const catalogue = {
  'config.error.summary': 'Configuration error: {issues}.',
  'config.error.unknown': 'Configuration error: the environment could not be read.',
  'config.error.required': '{name} is required',
  'config.error.PUBLIC_URL':
    'PUBLIC_URL must be an http or https address without a path, query, fragment or credentials',
  'config.error.DATABASE_URL':
    'DATABASE_URL must be a URL that starts with postgres: or postgresql:',
  'config.error.SITE_TIMEZONE':
    'SITE_TIMEZONE must be an IANA time zone such as UTC or Europe/Berlin',
  'config.error.CLICK_RETENTION_DAYS': 'CLICK_RETENTION_DAYS must be an integer from 0 to 3650',
  'config.error.PUBLIC_STATS': 'PUBLIC_STATS must be true or false',
  'config.error.ALLOW_DUPLICATE_URLS': 'ALLOW_DUPLICATE_URLS must be true or false',
  'config.error.KEYWORD_LENGTH': 'KEYWORD_LENGTH must be an integer from 1 to 100',
  'config.error.TRUST_PROXY':
    'TRUST_PROXY must be a comma-separated list of IP addresses or CIDR ranges, or none',
  'config.error.CORS_ORIGINS':
    'CORS_ORIGINS must be a comma-separated list of http or https origins without a path',
  'config.error.HOME_URL': 'HOME_URL must be an http or https address',
  'config.error.LOG_LEVEL': 'LOG_LEVEL must be fatal, error, warn, info, debug or trace',
  'startup.nodeVersion': 'Shortforge needs Node.js 22; this is Node.js {version}.',
  'startup.usage': 'Usage: shortforge serve',
  'startup.httpPublicUrl': 'PUBLIC_URL uses http: session cookies will not be marked secure',
  'startup.stoppedBySignal': 'startup stopped by signal',
  'startup.shuttingDown': 'shutting down',
  'startup.failed': 'startup failed',
  'startup.shutdownFailed': 'shutdown failed',
  'database.notReachable': 'database not reachable (attempt {attempt} of {attempts})',
  'database.cannotConnect':
    'Cannot connect to the database given by DATABASE_URL after {attempts} attempts.',
  'migrations.missingFiles': 'Migration files are missing from the image.',
  'migrations.lockTimeout':
    'Migrations waited 5 minutes for a database lock held by another process; stop that process and start again.',
  'migrations.unknownApplied':
    'Database has migrations this image does not know (created at {createdAt}); run the newer image.',
  'migrations.changed': 'Migration {tag} was changed after it was applied.',
  'migrations.failed': 'Migration {tag} failed; nothing was applied.',
  'migrations.applied': 'migration applied',
  'migrations.failedLog': 'migration failed',
  'settings.unknownKey': 'Setting "{key}" is not known to this version.',
  'settings.invalidValue': 'Setting "{key}" has an invalid value.',
  'settings.cannotRead': 'The settings table cannot be read.',
  'settings.blankKey': 'A setting key must not be blank.',
} as const;

export type StringKey = keyof typeof catalogue;

/**
 * The catalogue text for `key`, with each `{name}` replaced by the parameter of that name.
 * Throws for a key that is not in the catalogue (a key built at run time) and for a
 * placeholder that has no parameter.
 */
export function t(key: StringKey, params: Record<string, string | number> = {}): string {
  if (!Object.hasOwn(catalogue, key)) {
    throw new Error(`Unknown string key: ${String(key)}`);
  }
  return catalogue[key].replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined) {
      throw new Error(`String ${key} needs the parameter ${name}`);
    }
    return String(value);
  });
}
