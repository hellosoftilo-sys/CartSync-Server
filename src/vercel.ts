import type { Request, Response } from 'express';
import { createApp } from './app.setup.js';

type ExpressHandler = (req: Request, res: Response) => void;

let cachedHandlerPromise: Promise<ExpressHandler> | null = null;

async function getHandler(): Promise<ExpressHandler> {
  if (!cachedHandlerPromise) {
    cachedHandlerPromise = (async () => {
      const { app } = await createApp();
      await app.init();
      return app.getHttpAdapter().getInstance() as ExpressHandler;
    })().catch((error: unknown) => {
      // Allow subsequent invocations to retry initialization if a cold start fails.
      cachedHandlerPromise = null;
      throw error;
    });
  }
  return cachedHandlerPromise;
}

export function resetVercelHandlerCache(): void {
  cachedHandlerPromise = null;
}

export default async function handler(
  req: Request,
  res: Response,
): Promise<void> {
  const expressApp = await getHandler();
  expressApp(req, res);
}
