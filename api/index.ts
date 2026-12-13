import type { Request, Response } from 'express';
import { createApp } from '../src/app.setup.js';

type ExpressHandler = (req: Request, res: Response) => void;

let cachedHandler: ExpressHandler | null = null;
let pendingInit: Promise<ExpressHandler> | null = null;

async function getHandler(): Promise<ExpressHandler> {
  if (cachedHandler) {
    return cachedHandler;
  }

  if (!pendingInit) {
    pendingInit = (async () => {
      const { app } = await createApp();
      await app.init();
      const instance = app.getHttpAdapter().getInstance() as ExpressHandler;
      cachedHandler = instance;
      return instance;
    })().catch((error: unknown) => {
      cachedHandler = null;
      pendingInit = null;
      throw error;
    });
  }

  return pendingInit;
}

export function resetVercelHandlerCache(): void {
  cachedHandler = null;
  pendingInit = null;
}

export default async function handler(
  req: Request,
  res: Response,
): Promise<void> {
  const expressApp = await getHandler();
  expressApp(req, res);
}
