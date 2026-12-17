import { rmSync } from 'node:fs';

// The stored sessions and API keys are credentials: they do not outlive the run.
export default function globalTeardown(): void {
  rmSync('test-results/.auth', { recursive: true, force: true });
}
