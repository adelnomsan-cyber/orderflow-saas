import { createApp } from './app';
import { createContainer } from './container';
import { loadConfig } from './config/env';

/** Process entry point: validated config, HTTP listener and graceful shutdown. */
function main(): void {
  const config = loadConfig();
  const container = createContainer({ config });
  const app = createApp(container);

  const server = app.listen(config.PORT, () => {
    container.logger.info(
      { port: config.PORT, store: config.STORE, env: config.NODE_ENV },
      'orderflow api listening',
    );
  });

  const shutdown = (signal: string) => {
    container.logger.info({ signal }, 'shutting down');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) main();
