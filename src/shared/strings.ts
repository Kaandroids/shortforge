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
  'startup.trustProxyDefault':
    'TRUST_PROXY is not set: X-Forwarded-For is believed from every private address. Set it to the address of your proxy, or to none.',
  'startup.httpPublicUrl': 'PUBLIC_URL uses http: session cookies will not be marked secure',
  'startup.stoppedBySignal': 'startup stopped by signal',
  'startup.shuttingDown': 'shutting down',
  'startup.failed': 'startup failed',
  'startup.shutdownFailed': 'shutdown failed',
  'database.notReachable': 'database not reachable (attempt {attempt} of {attempts})',
  'database.cannotConnect':
    'Cannot connect to the database given by DATABASE_URL after {attempts} attempts.',
  'database.connectionError': 'database connection error',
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
  'page.error.requestId': 'Request id:',
  'page.error.400.title': 'Bad request',
  'page.error.400.text': 'Check the address.',
  'page.notFound.title': 'Page not found',
  'page.notFound.text': 'Check the address.',
  'page.error.500.title': 'Something went wrong',
  'page.error.500.text': 'Try again later.',
  'page.error.503.title': 'Service unavailable',
  'page.error.503.text': 'Try again in a few minutes.',
  'problem.validation.title': 'Validation failed',
  'problem.validation.detail': 'The request is not valid.',
  'problem.unauthenticated.title': 'Authentication required',
  'problem.unauthenticated.detail': 'Authentication is required for this request.',
  'problem.forbidden.title': 'Forbidden',
  'problem.forbidden.detail': 'You are not allowed to do this.',
  'problem.not-found.title': 'Not found',
  'problem.not-found.detail': 'The resource does not exist.',
  'problem.method-not-allowed.title': 'Method not allowed',
  'problem.method-not-allowed.detail': 'This method is not allowed for this resource.',
  'problem.conflict.title': 'Conflict',
  'problem.conflict.detail': 'The request conflicts with the current state.',
  'problem.payload-too-large.title': 'Payload too large',
  'problem.payload-too-large.detail': 'The request body is too large.',
  'problem.unsupported-media-type.title': 'Unsupported media type',
  'problem.unsupported-media-type.detail': 'The content type of the request is not supported.',
  'problem.rate-limited.title': 'Too many requests',
  'problem.rate-limited.detail': 'Too many requests; try again later.',
  'problem.server-error.title': 'Something went wrong',
  'problem.server-error.detail': 'The server could not complete the request. Try again later.',
  'problem.unavailable.title': 'Service unavailable',
  'problem.unavailable.detail': 'The service is not available right now. Try again later.',
  'api.bodyNotAccepted': 'A body is not accepted here',
  'api.credentialsInUrl': 'API keys and credentials are accepted only in the Authorization header',
  'api.notInUrl': 'Not accepted in the URL',
  'api.sessionOnly': 'This action needs a signed-in session; an API key cannot do it',
  'api.originTitle': 'Origin not allowed',
  'api.originDetail': "This request must come from this site's admin interface.",
  'api.invalidJson': 'The body is not valid JSON',
  'logger.request': 'request',
  'logger.requestFailed': 'request failed',
  'logger.errorHandlerFailed': 'error handler failed',
  'logger.audit': 'audit',
  'health.checkFailed': 'database check failed',
  'health.checkRecovered': 'database check recovered',
  'error.fallback': 'Internal Server Error',
  'accounts.usernameInvalid': 'Use 3 to 64 characters: letters, digits, dot, underscore or hyphen',
  'accounts.passwordInvalid': 'Use 12 to 128 characters',
  'accounts.usernameTaken': 'This username is already taken',
  'accounts.userNotFound': 'No user has this username',
  'accounts.invalidCredentials': 'Invalid username or password',
  'accounts.keyNameInvalid': 'Use 1 to 64 characters',
  'accounts.keyNameCharacters': 'Do not use control or text-direction characters',
  'accounts.currentPasswordWrong': 'The current password is wrong',
  'accounts.keyNotFound': 'No API key with this id',
  'accounts.busy': 'Too many sign-ins are being checked; try again in a moment.',
  'setup.tokenInvalid': 'Setup token invalid',
  'setup.tokenInvalidDetail':
    'Use the token from the server log, or restart the container to get a new one.',
  'setup.tokenLog': 'setup token: open /admin/setup and enter it',
  'site.nameInvalid': 'Use 1 to 64 characters',
  'site.defaultName': 'Shortforge',
  'web.documentTitle': '{screen} · {site}',
  'web.skipLink': 'Skip to content',
  'web.loading': 'Loading',
  'web.loadingText': 'Loading…',
  'web.tryAgain': 'Try again',
  'web.requestId': 'Request id:',
  'web.networkError.title': 'The server cannot be reached',
  'web.networkError.detail': 'Check your connection and try again.',
  'web.nav.label': 'Main',
  'web.nav.open': 'Open navigation',
  'web.nav.close': 'Close navigation',
  'web.nav.links': 'Links',
  'web.nav.tools': 'Tools',
  'web.menu.signedInAs': 'Signed in as {name}',
  'web.menu.account': 'Account',
  'web.menu.signOut': 'Sign out',
  'web.menu.signOutFailed': 'Signing out failed. Try again.',
  'web.notFound.home': 'Go to links',
  'web.links.placeholder': 'Link management is not available yet.',
  'web.tools.placeholder': 'The bookmarklet is not available yet.',
  'web.login.title': 'Sign in',
  'web.login.subtitle': 'Sign in to the admin area',
  'web.login.username': 'Username',
  'web.login.password': 'Password',
  'web.login.submit': 'Sign in',
  'web.login.loggedOut': 'Logged out successfully',
  'web.login.setupDone': 'Setup complete. Sign in.',
  'web.login.sessionEnded': 'Your session has ended. Sign in again.',
  'web.setup.title': 'First-run setup',
  'web.setup.heading': 'Set up {site}',
  'web.setup.subtitle': 'This instance has no users yet. Create the first account.',
  'web.setup.logHelpBefore':
    'The setup token was written to the server log when the container started. Run ',
  'web.setup.logHelpAfter': ' and copy the token. Restart the container to get a new one.',
  'web.setup.logCommand': 'docker compose logs shortforge | grep setup.token',
  'web.setup.token': 'Setup token',
  'web.setup.siteName': 'Site name',
  'web.setup.siteNameHint': '1 to 64 characters. You can change it later on the About screen.',
  'web.setup.username': 'Username',
  'web.setup.usernameHint': '3 to 64 characters: letters, digits, dot, underscore or hyphen.',
  'web.setup.password': 'Password',
  'web.setup.passwordHint': '12 to 128 characters.',
  'web.setup.repeat': 'Repeat password',
  'web.setup.mismatch': 'The passwords do not match',
  'web.setup.submit': 'Create account and continue',
  'web.setup.retry': 'Too many attempts. Try again in {minutes} minutes.',
  'web.setup.retry1': 'Too many attempts. Try again in 1 minute.',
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
