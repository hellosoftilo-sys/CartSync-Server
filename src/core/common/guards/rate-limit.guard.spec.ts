import { HttpException, HttpStatus, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import {
  RateLimitGuard,
  SkipThrottle,
  Throttle,
} from './rate-limit.guard.js';

function createContext(
  handler: (...args: unknown[]) => unknown,
  ip = '127.0.0.1',
  path = '/api/v1/auth/login',
): { context: ExecutionContext; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  const context = {
    getHandler: () => handler,
    getClass: () => class DummyController {},
    switchToHttp: () => ({
      getRequest: () => ({
        ip,
        method: 'POST',
        baseUrl: '',
        path,
        url: path,
      }),
      getResponse: () => ({
        setHeader: (name: string, value: string) => {
          headers[name] = value;
        },
      }),
    }),
  } as unknown as ExecutionContext;

  return { context, headers };
}

describe('RateLimitGuard', () => {
  it('allows requests when @SkipThrottle() is applied', () => {
    class TestController {
      @SkipThrottle()
      health() {}
    }

    const guard = new RateLimitGuard(new Reflector());
    const { context } = createContext(TestController.prototype.health);
    expect(guard.canActivate(context)).toBe(true);
  });

  it('enforces @Throttle() limit and throws 429 when exceeded', () => {
    class TestController {
      @Throttle({ default: { limit: 2, ttl: 60_000 } })
      login() {}
    }

    const guard = new RateLimitGuard(new Reflector());
    const first = createContext(TestController.prototype.login);
    const second = createContext(TestController.prototype.login);
    const third = createContext(TestController.prototype.login);

    expect(guard.canActivate(first.context)).toBe(true);
    expect(first.headers['X-RateLimit-Remaining']).toBe('1');

    expect(guard.canActivate(second.context)).toBe(true);
    expect(second.headers['X-RateLimit-Remaining']).toBe('0');

    try {
      guard.canActivate(third.context);
      expect.unreachable('Expected 429 HttpException');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
      expect(third.headers['Retry-After']).toBeDefined();
    }
  });

  it('resets the counter after the ttl window expires', () => {
    vi.useFakeTimers();
    try {
      class TestController {
        @Throttle({ default: { limit: 1, ttl: 1_000 } })
        refresh() {}
      }

      const guard = new RateLimitGuard(new Reflector());
      const req1 = createContext(TestController.prototype.refresh);
      const req2 = createContext(TestController.prototype.refresh);

      expect(guard.canActivate(req1.context)).toBe(true);
      expect(() => guard.canActivate(req2.context)).toThrow(HttpException);

      vi.advanceTimersByTime(1_001);
      const req3 = createContext(TestController.prototype.refresh);
      expect(guard.canActivate(req3.context)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
