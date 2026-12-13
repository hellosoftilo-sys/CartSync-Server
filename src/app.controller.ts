import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';
import { Public, ResponseMessage } from './core/common/decorators/index.js';
import { SkipThrottle } from './core/common/guards/rate-limit.guard.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Public()
  @SkipThrottle()
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Public()
  @SkipThrottle()
  @Get('health')
  @ResponseMessage('Service is healthy')
  getHealth() {
    return {
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }
}
