import { execFileSync } from 'node:child_process';

// Finds the one-time setup token for the setup spec: `E2E_SETUP_TOKEN`, or the last `setup.token`
// line in the logs of the Compose stack. The first user comes from e2e/admin.ts.
function tokenFromComposeLogs(): string | undefined {
  let output: string;
  try {
    output = execFileSync(
      'docker',
      [
        'compose',
        '-f',
        'compose.yaml',
        '-f',
        'compose.dev.yaml',
        'logs',
        '--no-log-prefix',
        'shortforge',
      ],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    );
  } catch {
    return undefined;
  }
  let token: string | undefined;
  for (const line of output.split('\n')) {
    if (!line.includes('setup.token')) continue;
    try {
      const entry = JSON.parse(line) as { event?: string; token?: string };
      if (entry.event === 'setup.token' && typeof entry.token === 'string') token = entry.token;
    } catch {
      // Not a JSON line.
    }
  }
  return token;
}

export default function globalSetup(): void {
  process.env['E2E_SETUP_TOKEN'] ||= tokenFromComposeLogs() ?? '';
}
