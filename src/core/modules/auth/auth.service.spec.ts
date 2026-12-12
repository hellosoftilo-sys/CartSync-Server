import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../../config/app.config.js';
import { Role, UserStatus } from '../../../generated/prisma/client.js';
import { AuthService } from './auth.service.js';

describe('AuthService', () => {
  const mockPrisma = {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  };

  const mockJwtService = {
    signAsync: vi.fn(),
    verifyAsync: vi.fn(),
  };

  const mockEmailService = {
    sendPasswordResetEmail: vi.fn(),
  };

  const mockConfig = {
    jwt: {
      accessSecret: 'access-secret',
      refreshSecret: 'refresh-secret',
      accessExpiry: '15m',
      refreshExpiry: '7d',
    },
  } as unknown as AppConfig;

  let service: AuthService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AuthService(
      mockPrisma as never,
      mockJwtService as never,
      mockEmailService as never,
      mockConfig,
    );
  });

  it('blocks a PENDING user from logging in before accepting their invitation', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'user-pending',
      email: 'pending@example.com',
      name: 'Pending User',
      passwordHash: null,
      role: Role.USER,
      status: UserStatus.PENDING,
    });

    await expect(
      service.login({
        email: 'pending@example.com',
        password: 'SomePassword123!',
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(mockJwtService.signAsync).not.toHaveBeenCalled();
  });

  it('accepts a valid invitation, hashes password, activates user, clears invite fields, and issues tokens', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 'user-1',
      email: 'invited@example.com',
      name: 'Invited User',
      role: Role.USER,
      status: UserStatus.PENDING,
      inviteToken: 'valid-token',
      inviteExpiresAt: new Date(Date.now() + 3_600_000),
    });

    mockPrisma.user.update
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'invited@example.com',
        name: 'Updated Name',
        phone: null,
        avatar: null,
        role: Role.USER,
        status: UserStatus.ACTIVE,
        mustChangePassword: false,
        lastLoginAt: new Date(),
        createdAt: new Date(),
      })
      .mockResolvedValueOnce({});

    mockJwtService.signAsync
      .mockResolvedValueOnce('access-jwt-token')
      .mockResolvedValueOnce('refresh-jwt-token');

    const result = await service.acceptInvite({
      token: 'valid-token',
      name: 'Updated Name',
      password: 'StrongPassword123!',
    });

    expect(result.user.status).toBe(UserStatus.ACTIVE);
    expect(result.user.name).toBe('Updated Name');
    expect(result.tokens).toEqual({
      accessToken: 'access-jwt-token',
      refreshToken: 'refresh-jwt-token',
    });

    const firstUpdateArgs = mockPrisma.user.update.mock.calls[0][0] as {
      data: {
        passwordHash: string;
        status: UserStatus;
        mustChangePassword: boolean;
        inviteToken: null;
        inviteExpiresAt: null;
        name: string;
      };
    };

    expect(firstUpdateArgs.data.status).toBe(UserStatus.ACTIVE);
    expect(firstUpdateArgs.data.mustChangePassword).toBe(false);
    expect(firstUpdateArgs.data.inviteToken).toBeNull();
    expect(firstUpdateArgs.data.inviteExpiresAt).toBeNull();
    expect(firstUpdateArgs.data.name).toBe('Updated Name');
    await expect(
      bcrypt.compare('StrongPassword123!', firstUpdateArgs.data.passwordHash),
    ).resolves.toBe(true);
  });

  it('rejects acceptInvite when the invitation token is invalid or expired', async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);

    await expect(
      service.acceptInvite({
        token: 'expired-or-unknown',
        password: 'StrongPassword123!',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
