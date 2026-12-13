import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateApp } = vi.hoisted(() => ({
  mockCreateApp: vi.fn(),
}));

vi.mock('./app.setup.js', () => ({
  createApp: mockCreateApp,
}));

import handler, { resetVercelHandlerCache } from '../api/index.js';

describe('Vercel serverless handler (api/index.ts)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetVercelHandlerCache();
  });

  it('initializes the Nest app once and reuses the cached Express instance', async () => {
    const expressInstance = vi.fn();
    const init = vi.fn().mockResolvedValue(undefined);
    mockCreateApp.mockResolvedValue({
      app: {
        init,
        getHttpAdapter: () => ({
          getInstance: () => expressInstance,
        }),
      },
    });

    const req = { url: '/health' } as Request;
    const res = {} as Response;

    await handler(req, res);
    await handler(req, res);

    expect(mockCreateApp).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledTimes(1);
    expect(expressInstance).toHaveBeenCalledTimes(2);
    expect(expressInstance).toHaveBeenCalledWith(req, res);
  });

  it('clears the cached state if cold-start initialization fails so future requests can retry', async () => {
    const expressInstance = vi.fn();
    mockCreateApp
      .mockRejectedValueOnce(new Error('DB unavailable'))
      .mockResolvedValueOnce({
        app: {
          init: vi.fn().mockResolvedValue(undefined),
          getHttpAdapter: () => ({
            getInstance: () => expressInstance,
          }),
        },
      });

    const req = { url: '/api/v1' } as Request;
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const res = { status } as unknown as Response;

    await handler(req, res);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Serverless function initialization failed',
      error: 'DB unavailable',
    });

    await handler(req, res);

    expect(mockCreateApp).toHaveBeenCalledTimes(2);
    expect(expressInstance).toHaveBeenCalledTimes(1);
  });
});
