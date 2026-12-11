import { rmSync } from 'node:fs';
import { adminStorageState } from './session.js';

// The stored session is a credential: it does not outlive the run.
export default function globalTeardown(): void {
  rmSync(adminStorageState, { force: true });
}
