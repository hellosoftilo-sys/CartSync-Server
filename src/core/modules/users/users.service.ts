import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { appConfig } from '../../../config/app.config.js';
import { NotificationChannel, Prisma, Role, UserStatus } from '@prisma/client';
import type { AuthenticatedUser } from '../../common/decorators/index.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { SafeUser } from '../auth/auth.service.js';
import { NotificationService } from '../notifications/services/notification.service.js';
import type {
  InviteUserDto,
  QueryUsersDto,
  UpdateMeDto,
  UpdateUserDto,
  UpdateUserRoleDto,
  UpdateUserStatusDto,
} from './dto/users.dto.js';

const INVITE_TOKEN_TTL_HOURS = 48;

export interface InviteDispatchResult {
  user: SafeUser;
  emailSent: boolean;
  warning?: string;
}

const SAFE_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  phone: true,
  avatar: true,
  role: true,
  status: true,
  mustChangePassword: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  async findAll(query: QueryUsersDto): Promise<{
    data: SafeUser[];
    meta: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const search = (query.searchTerm ?? query.search)?.trim();

    const where: Prisma.UserWhereInput = {
      ...(query.role ? { role: query.role } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: SAFE_USER_SELECT,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      data: users,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async findOne(id: string): Promise<SafeUser> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: SAFE_USER_SELECT,
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  async updateMe(userId: string, dto: UpdateMeDto): Promise<SafeUser> {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
        ...(dto.avatar !== undefined ? { avatar: dto.avatar } : {}),
      },
      select: SAFE_USER_SELECT,
    });
  }

  async invite(
    dto: InviteUserDto,
    actor: AuthenticatedUser,
  ): Promise<InviteDispatchResult> {
    const targetRole = dto.role ?? Role.USER;
    if (targetRole === Role.SUPER_ADMIN && actor.role !== Role.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN can create SUPER_ADMIN accounts',
      );
    }

    const email = dto.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('A user with this email already exists');
    }

    const { inviteToken, inviteExpiresAt } = this.generateInviteToken();

    const user = await this.prisma.user.create({
      data: {
        email,
        name: dto.name.trim(),
        passwordHash: null,
        role: targetRole,
        status: UserStatus.PENDING,
        mustChangePassword: false,
        inviteToken,
        inviteExpiresAt,
      },
      select: SAFE_USER_SELECT,
    });

    return this.dispatchInviteEmail(user, inviteToken);
  }

  async resendInvite(id: string): Promise<InviteDispatchResult> {
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('User not found');
    }

    if (existing.status !== UserStatus.PENDING) {
      throw new BadRequestException('Only pending users can be re-invited');
    }

    const { inviteToken, inviteExpiresAt } = this.generateInviteToken();

    const user = await this.prisma.user.update({
      where: { id },
      data: {
        inviteToken,
        inviteExpiresAt,
      },
      select: SAFE_USER_SELECT,
    });

    return this.dispatchInviteEmail(user, inviteToken);
  }

  async updateRole(
    id: string,
    dto: UpdateUserRoleDto,
    actor: AuthenticatedUser,
  ): Promise<SafeUser> {
    return this.update(id, { role: dto.role }, actor);
  }

  async updateStatus(
    id: string,
    dto: UpdateUserStatusDto,
    actor: AuthenticatedUser,
  ): Promise<SafeUser> {
    return this.update(id, { status: dto.status }, actor);
  }

  async update(
    id: string,
    dto: UpdateUserDto,
    actor: AuthenticatedUser,
  ): Promise<SafeUser> {
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('User not found');
    }

    if (
      (existing.role === Role.SUPER_ADMIN || dto.role === Role.SUPER_ADMIN) &&
      actor.role !== Role.SUPER_ADMIN
    ) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN can modify SUPER_ADMIN accounts',
      );
    }

    if (
      id === actor.id &&
      (dto.status === UserStatus.BLOCKED || dto.status === UserStatus.INACTIVE)
    ) {
      throw new BadRequestException(
        'You cannot deactivate or block your own account',
      );
    }

    return this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
        ...(dto.avatar !== undefined ? { avatar: dto.avatar } : {}),
        ...(dto.role !== undefined ? { role: dto.role } : {}),
        ...(dto.status !== undefined
          ? {
              status: dto.status,
              ...(dto.status !== UserStatus.ACTIVE
                ? { refreshTokenHash: null }
                : {}),
            }
          : {}),
      },
      select: SAFE_USER_SELECT,
    });
  }

  async remove(id: string, actor: AuthenticatedUser): Promise<void> {
    if (id === actor.id) {
      throw new BadRequestException('You cannot delete your own account');
    }

    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('User not found');
    }

    if (existing.role === Role.SUPER_ADMIN && actor.role !== Role.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN can delete SUPER_ADMIN accounts',
      );
    }

    await this.prisma.user.delete({ where: { id } });
  }

  private generateInviteToken(): {
    inviteToken: string;
    inviteExpiresAt: Date;
  } {
    return {
      inviteToken: randomBytes(32).toString('hex'),
      inviteExpiresAt: new Date(
        Date.now() + INVITE_TOKEN_TTL_HOURS * 60 * 60_000,
      ),
    };
  }

  private async dispatchInviteEmail(
    user: SafeUser,
    inviteToken: string,
  ): Promise<InviteDispatchResult> {
    const frontendBaseUrl = this.config.frontendUrl.replace(/\/+$/, '');
    const acceptInviteUrl = `${frontendBaseUrl}/accept-invite?token=${encodeURIComponent(inviteToken)}`;

    const dispatchResult = await this.notificationService.dispatch({
      userId: user.id,
      toEmail: user.email,
      title: `You've been invited to ${this.config.appName}`,
      message: `Hi ${user.name}, an administrator has invited you to join ${this.config.appName}. Use the link below to set your password and activate your account within ${INVITE_TOKEN_TTL_HOURS} hours.`,
      type: 'INFO',
      link: acceptInviteUrl,
      channels: [NotificationChannel.EMAIL],
      eventKey: 'USER_INVITED',
      variables: {
        name: user.name,
        email: user.email,
        role: user.role,
        setupUrl: acceptInviteUrl,
        acceptInviteUrl,
        expiresInHours: INVITE_TOKEN_TTL_HOURS,
      },
    });

    if (!dispatchResult.emailSent) {
      const warning = `Invitation email could not be delivered to ${user.email}. Please check SMTP configuration and resend the invite.`;
      this.logger.warn(warning);
      return { user, emailSent: false, warning };
    }

    return { user, emailSent: true };
  }
}
