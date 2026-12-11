// Child-process entry of the start-and-stop tests: the production `serve`, on a free port, with
// one slow route. It prints `listening <port>` once the server accepts connections.
import { buildApp } from '../app.js';
import { serve } from '../operations/index.js';

const code = await serve({
  port: 0,
  createApp: async ({ config, database, version }) => {
    const app = await buildApp({
      version,
      checkDatabase: database.check,
      logLevel: config.logLevel,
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
