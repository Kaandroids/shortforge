// Imported first by cli.ts and itself free of dependencies, so that the check runs before any
// package is loaded.
import { t } from '../shared/strings.js';

/** The message to print when the Node.js version is not major 22, or undefined when it is. */
export function nodeVersionProblem(version: string): string | undefined {
  return version.startsWith('22.') ? undefined : t('startup.nodeVersion', { version });
}
