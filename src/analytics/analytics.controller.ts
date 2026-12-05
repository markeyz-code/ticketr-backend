import { Controller, Get, Post, Body, UseGuards, Request, BadRequestException, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AnalyticsService } from './analytics.service';
import { AuditService } from '../audit/audit.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../schemas/user.schema';

@Controller('analytics')
export class AnalyticsController {
  constructor(
    private analyticsService: AnalyticsService,
    private auditService: AuditService
  ) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('track-visit')
  async trackVisit(
    @Body() body: {
      tenantId?: string;
      eventId?: string;
      eventSlug?: string;
      page?: string;
      visitorId?: string;
    },
    @Request() req,
  ) {
    try {
      await this.analyticsService.recordEventVisit({
        tenantId: body?.tenantId,
        eventId: body?.eventId,
        eventSlug: body?.eventSlug,
        page: body?.page,
        visitorId: body?.visitorId,
        referrer: req.headers['referer'] as string,
        userAgent: req.headers['user-agent'] as string,
        ip: req.ip,
      });
    } catch {
      // Analytics must never break the storefront.
    }
    return { success: true };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Get('tenant/event/:eventId')
  async getEventPerformance(@Request() req, @Param('eventId') eventId: string) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User is not associated with a tenant');
    }
    return this.analyticsService.getEventPerformance(req.user.tenantId, eventId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Get('tenant')
  async getTenantAnalytics(@Request() req) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User is not associated with a tenant');
    }
    return this.analyticsService.getTenantAnalytics(req.user.tenantId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Get('superadmin')
  async getSuperAdminAnalytics() {
    return this.analyticsService.getSuperAdminAnalytics();
  }
}
