// Child-process entry of the start-and-stop tests: the production `serve`, on a free port, with
// one slow route. It prints `listening <port>` once the server accepts connections.
import { hasUsers } from '../accounts/index.js';
import { denyAll } from '../api/index.js';
import { buildApp } from '../app.js';
import { serve } from '../operations/index.js';

const code = await serve({
  port: 0,
  hasUsers,
  createApp: async ({ config, logger, database, version }) => {
    const app = await buildApp({
      config,
      version,
      database,
      logger,
      authenticate: denyAll,
      features: [],
    });
    app.get('/slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return 'done';
    });
    app.server.once('listening', () => {
      const address = app.server.address();
      if (address !== null && typeof address === 'object') {
        process.stdout.write(`listening ${address.port}\n`);
      }
    });
    return app;
  },
});
process.exit(code);
