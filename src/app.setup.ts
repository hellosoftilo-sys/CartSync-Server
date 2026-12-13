import { ValidationPipe } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import * as path from 'node:path';
import { AppModule, ObserveInstrument } from './app.module.js';
import { appConfig } from './config/app.config.js';

export interface ConfiguredApp {
  app: NestExpressApplication;
  config: ConfigType<typeof appConfig>;
}

export async function createApp(): Promise<ConfiguredApp> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
  });

  const config = app.get<ConfigType<typeof appConfig>>(appConfig.KEY);

  // Trust the first proxy hop (Vercel / Nginx) so req.ip and secure cookies work accurately.
  app.set('trust proxy', 1);
  app.enableShutdownHooks();
  app.use(helmet());
  app.use(cookieParser());

  app.enableCors({
    origin: config.cors.origin,
    credentials: config.cors.credentials,
  });

  app.setGlobalPrefix('api/v1', {
    exclude: ['health'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  if (config.storage.provider === 'local' && !process.env.VERCEL) {
    const uploadDir = config.storage.local.uploadDir
      .replace(/^[/\\]+|[/\\]+$/g, '')
      .replace(/\\/g, '/');
    app.useStaticAssets(path.resolve(process.cwd(), uploadDir), {
      prefix: `/${uploadDir}`,
    });
  }

  return { app, config };
}
