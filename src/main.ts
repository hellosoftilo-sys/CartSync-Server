import { Logger } from '@nestjs/common';
import { createApp } from './app.setup.js';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const { app, config } = await createApp();

  await app.listen(config.port);
  logger.log(
    `${config.appName} listening on http://localhost:${config.port}/api/v1`,
  );
}

await bootstrap();
