import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { HttpExceptionFilter } from './common/filters/index.js';
import {
  JwtAuthGuard,
  RateLimitGuard,
  RolesGuard,
} from './common/guards/index.js';
import { TransformInterceptor } from './common/interceptors/index.js';
import { PrismaModule } from './database/prisma.module.js';
import { AiGatewayModule } from './modules/ai-gateway/ai-gateway.module.js';
import { AuditLogInterceptor } from './modules/audit-log/audit-log.interceptor.js';
import { AuditLogModule } from './modules/audit-log/audit-log.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { LoyaltyModule } from './modules/loyalty/loyalty.module.js';
import { MarketingModule } from './modules/marketing/marketing.module.js';
import { MediaModule } from './modules/media/media.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PermissionsGuard } from './modules/permissions/permissions.guard.js';
import { PermissionsModule } from './modules/permissions/permissions.module.js';
import { StorefrontModule } from './modules/storefront/storefront.module.js';
import { SystemHealthModule } from './modules/system-health/system-health.module.js';
import { UsersModule } from './modules/users/users.module.js';

@Module({
  imports: [
    PrismaModule,
    AuthModule,
    UsersModule,
    DashboardModule,
    LoyaltyModule,
    MarketingModule,
    AiGatewayModule,
    MediaModule,
    NotificationsModule,
    AuditLogModule,
    PermissionsModule,
    StorefrontModule,
    SystemHealthModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RateLimitGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditLogInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: TransformInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
  ],
  exports: [
    PrismaModule,
    AuthModule,
    UsersModule,
    DashboardModule,
    LoyaltyModule,
    MarketingModule,
    AiGatewayModule,
    MediaModule,
    NotificationsModule,
    AuditLogModule,
    PermissionsModule,
    StorefrontModule,
    SystemHealthModule,
  ],
})
export class CoreModule {}
