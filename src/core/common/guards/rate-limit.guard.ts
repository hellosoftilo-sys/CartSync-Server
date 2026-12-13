import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

export interface ThrottleConfig {
  limit: number;
  ttl: number;
}

export type ThrottleOptions = Record<string, ThrottleConfig>;

const THROTTLE_OPTIONS_KEY = 'rate_limit:options';
const SKIP_THROTTLE_KEY = 'rate_limit:skip';

const DEFAULT_THROTTLE: ThrottleConfig = {
  limit: 100,
  ttl: 60_000,
};

export const Throttle = (
  options: ThrottleOptions,
): MethodDecorator & ClassDecorator =>
  SetMetadata(THROTTLE_OPTIONS_KEY, options);

export const SkipThrottle = (
  skip: Record<string, boolean> | boolean = true,
): MethodDecorator & ClassDecorator =>
  SetMetadata(
    SKIP_THROTTLE_KEY,
    typeof skip === 'boolean' ? skip : (skip.default ?? true),
  );

interface RateLimitEntry {
  count: number;
  expiresAt: number;
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly store = new Map<string, RateLimitEntry>();

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];

    const shouldSkip = this.reflector.getAllAndOverride<boolean>(
      SKIP_THROTTLE_KEY,
      targets,
    );
    if (shouldSkip) {
      return true;
    }

    const throttleOptions = this.reflector.getAllAndOverride<ThrottleOptions>(
      THROTTLE_OPTIONS_KEY,
      targets,
    );
    const { limit, ttl } = throttleOptions?.default ?? DEFAULT_THROTTLE;

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const routePath =
      (req.route as { path?: string } | undefined)?.path ?? req.path ?? req.url;
    const key = `${ip}:${req.method}:${req.baseUrl || ''}${routePath}`;
    const now = Date.now();

    if (this.store.size > 1000) {
      this.pruneExpired(now);
    }

    let entry = this.store.get(key);
    if (!entry || entry.expiresAt <= now) {
      entry = { count: 0, expiresAt: now + ttl };
      this.store.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    const resetSeconds = Math.ceil((entry.expiresAt - now) / 1000);

    if (typeof res?.setHeader === 'function') {
      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(resetSeconds));
    }

    if (entry.count > limit) {
      if (typeof res?.setHeader === 'function') {
        res.setHeader('Retry-After', String(resetSeconds));
      }
      throw new HttpException(
        'Too Many Requests',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= now) {
        this.store.delete(key);
      }
    }
  }
}
