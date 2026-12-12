import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../../config/app.config.js';
import {
  NotificationChannel,
  Role,
  UserStatus,
} from '../../../generated/prisma/client.js';
import type { AuthenticatedUser } from '../../common/decorators/index.js';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  const mockPrisma = {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  };

  const mockNotificationService = {
    dispatch: vi.fn(),
  };

  const mockConfig = {
    appName: 'CartSync',
    frontendUrl: 'https://admin.cartsync.local/',
  } as unknown as AppConfig;

  const actor: AuthenticatedUser = {
    id: 'admin-1',
    email: 'admin@cartsync.local',
    role: Role.ADMIN,
  };

  let service: UsersService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new UsersService(
      mockPrisma as never,
      mockNotificationService as never,
      mockConfig,
    );
  });

  it('creates a PENDING user with inviteToken and dispatches USER_INVITED email', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'user-1',
        email: data.email,
        name: data.name,
        phone: null,
        avatar: null,
        role: data.role,
        status: data.status,
        mustChangePassword: data.mustChangePassword,
        lastLoginAt: null,
        createdAt: new Date(),
      }),
    );
    mockNotificationService.dispatch.mockResolvedValue({
      inAppCreated: 0,
      pushSent: 0,
      emailSent: true,
    });

    const before = Date.now();
    const result = await service.invite(
      {
        email: 'NewUser@Example.com',
        name: 'New User',
        role: Role.USER,
      },
      actor,
    );

    expect(result.emailSent).toBe(true);
    expect(result.warning).toBeUndefined();
    expect(result.user.email).toBe('newuser@example.com');
    expect(result.user.status).toBe(UserStatus.PENDING);
    expect(result.user.mustChangePassword).toBe(false);

    const createArgs = mockPrisma.user.create.mock.calls[0][0] as {
      data: {
        passwordHash: string | null;
        inviteToken: string;
        inviteExpiresAt: Date;
        mustChangePassword: boolean;
        status: UserStatus;
      };
    };

    expect(createArgs.data.passwordHash).toBeNull();
    expect(createArgs.data.inviteToken).toMatch(/^[a-f0-9]{64}$/);
    expect(createArgs.data.inviteExpiresAt).toBeInstanceOf(Date);
    expect(createArgs.data.inviteExpiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 47 * 60 * 60_000,
    );

    expect(mockNotificationService.dispatch).toHaveBeenCalledTimes(1);
    const dispatchArg = mockNotificationService.dispatch.mock.calls[0][0] as {
      userId: string;
      toEmail: string;
      link: string;
      channels: NotificationChannel[];
      eventKey: string;
      variables: Record<string, unknown>;
    };

    expect(dispatchArg.userId).toBe('user-1');
    expect(dispatchArg.toEmail).toBe('newuser@example.com');
    expect(dispatchArg.channels).toEqual([NotificationChannel.EMAIL]);
    expect(dispatchArg.eventKey).toBe('USER_INVITED');
    expect(dispatchArg.link).toBe(
      `https://admin.cartsync.local/accept-invite?token=${createArgs.data.inviteToken}`,
    );
    expect(dispatchArg.variables.setupUrl).toBe(dispatchArg.link);
    expect(dispatchArg.variables.expiresInHours).toBe(48);
  });

  it('returns a warning and logs when SMTP email dispatch fails', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({
      id: 'user-2',
      email: 'fail@example.com',
      name: 'Fail User',
      phone: null,
      avatar: null,
      role: Role.USER,
      status: UserStatus.PENDING,
      mustChangePassword: false,
      lastLoginAt: null,
      createdAt: new Date(),
    });
    mockNotificationService.dispatch.mockResolvedValue({
      inAppCreated: 0,
      pushSent: 0,
      emailSent: false,
    });

    const warnSpy = vi.spyOn(
      (service as unknown as { logger: { warn: (msg: string) => void } })
        .logger,
      'warn',
    );

    const result = await service.invite(
      { email: 'fail@example.com', name: 'Fail User' },
      actor,
    );

    expect(result.user.id).toBe('user-2');
    expect(result.emailSent).toBe(false);
    expect(result.warning).toContain('fail@example.com');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('fail@example.com'),
    );
  });

  it('resends an invitation by regenerating inviteToken and inviteExpiresAt for PENDING users', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'user-3',
      email: 'pending@example.com',
      name: 'Pending User',
      role: Role.USER,
      status: UserStatus.PENDING,
      inviteToken: 'old-token',
    });
    mockPrisma.user.update.mockResolvedValue({
      id: 'user-3',
      email: 'pending@example.com',
      name: 'Pending User',
      phone: null,
      avatar: null,
      role: Role.USER,
      status: UserStatus.PENDING,
      mustChangePassword: false,
      lastLoginAt: null,
      createdAt: new Date(),
    });
    mockNotificationService.dispatch.mockResolvedValue({
      inAppCreated: 0,
      pushSent: 0,
      emailSent: true,
    });

    const result = await service.resendInvite('user-3');

    expect(result.emailSent).toBe(true);
    const updateArgs = mockPrisma.user.update.mock.calls[0][0] as {
      data: { inviteToken: string; inviteExpiresAt: Date };
    };
    expect(updateArgs.data.inviteToken).toMatch(/^[a-f0-9]{64}$/);
    expect(updateArgs.data.inviteToken).not.toBe('old-token');
    expect(updateArgs.data.inviteExpiresAt).toBeInstanceOf(Date);
    expect(mockNotificationService.dispatch).toHaveBeenCalledTimes(1);
  });

  it('rejects resendInvite for missing or non-PENDING users', async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(service.resendInvite('missing-id')).rejects.toThrow(
      NotFoundException,
    );

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'user-active',
      status: UserStatus.ACTIVE,
    });
    await expect(service.resendInvite('user-active')).rejects.toThrow(
      BadRequestException,
    );
  });
});
