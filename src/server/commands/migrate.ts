import { t } from '../../shared/strings.js';
import { withCommandContext, type CommandContextOptions } from './context.js';

export interface MigrateIo extends CommandContextOptions {
  stdout: { write(text: string): unknown };
}

/** Step 2 has applied the migrations; this prints their tags, or that there was nothing to do. */
export function runMigrate(io: MigrateIo): Promise<number> {
  return withCommandContext(io, (context) => {
    const text =
      context.applied.length === 0 ? t('commands.migrate.nothing') : context.applied.join('\n');
    io.stdout.write(`${text}\n`);
    return Promise.resolve(0);
  });
}
