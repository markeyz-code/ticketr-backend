import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  Request,
  UseInterceptors,
  UploadedFile,
  UploadedFiles,
  BadRequestException,
  Query,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { EventService } from './event.service';
import { AuditService } from '../audit/audit.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../schemas/user.schema';
import { EventStatus } from '../schemas/event.schema';

@Controller('events')
export class EventController {
  constructor(
    private eventService: EventService,
    private auditService: AuditService
  ) {}

  @Get('public/all')
  async getAllPublicEvents(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('tag') tag?: string,
    @Query('includePast') includePast?: string,
  ) {
    const pageNum = page ? parseInt(page, 10) : 1;
    const limitNum = limit ? parseInt(limit, 10) : 20;
    return this.eventService.getAllPublicEvents(
      pageNum,
      limitNum,
      search,
      tag,
      includePast === 'true',
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN, UserRole.STAFF)
  @Get('tenant')
  async getMyTenantEvents(
    @Request() req,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    if (!req.user.tenantId) throw new BadRequestException('User must belong to an organization');
    return this.eventService.getTenantEventsForAdmin(
      req.user.tenantId,
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 100,
      search,
      status,
    );
  }

  @Get('tenant/:tenantSlug')
  async getTenantEvents(
    @Param('tenantSlug') tenantSlug: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('includePast') includePast?: string,
  ) {
    const pageNum = page ? parseInt(page, 10) : 1;
    const limitNum = limit ? parseInt(limit, 10) : 20;
    return this.eventService.getEventsByTenantSlug(
      tenantSlug,
      pageNum,
      limitNum,
      search,
      includePast === 'true',
    );
  }

  @Get('tenant/:tenantSlug/:eventSlug')
  async getSingleEvent(@Param('tenantSlug') tenantSlug: string, @Param('eventSlug') eventSlug: string) {
    return this.eventService.getEventBySlug(tenantSlug, eventSlug);
  }

  @Get('public/slug/:eventSlug')
  async getPublicEventBySlug(@Param('eventSlug') eventSlug: string) {
    return this.eventService.getPublicEventBySlug(eventSlug);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Get('superadmin/all')
  async getAllEventsSuperAdmin(@Query('page') page?: string, @Query('limit') limit?: string) {
    return this.eventService.getAllEventsForSuperAdmin(
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 50,
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Get('superadmin/:id')
  async getEventForSuperAdmin(@Param('id') eventId: string) {
    return this.eventService.getEventForSuperAdmin(eventId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Patch('superadmin/:id/tiers/:tierId')
  async updateTierMarkupForSuperAdmin(
    @Request() req,
    @Param('id') eventId: string,
    @Param('tierId') tierId: string,
    @Body() body: any,
  ) {
    const result = await this.eventService.updateTierMarkupForSuperAdmin(
      eventId,
      tierId,
      body,
    );
    await this.auditService.logAction({
      action: 'TIER_MARKUP_UPDATED',
      entity: 'TicketTier',
      entityId: tierId,
      userId: req.user.userId,
      details: {
        eventId,
        markupFee: body.markupFee,
        markupFeeType: body.markupFeeType,
        markupStrategy: body.markupStrategy,
      },
    });
    return result;
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Get('admin/my-events')
  async getMyEvents(
    @Request() req,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User is not associated with any organization tenant');
    }
    const pageNum = page ? parseInt(page, 10) : 1;
    const limitNum = limit ? parseInt(limit, 10) : 20;
    return this.eventService.getTenantEventsForAdmin(req.user.tenantId, pageNum, limitNum, search);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN, UserRole.STAFF)
  @Get(':id')
  async getEventById(@Request() req, @Param('id') eventId: string) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return this.eventService.getEventWithTiers(eventId, req.user.tenantId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN, UserRole.STAFF)
  @Get(':id/attendees')
  async getEventAttendees(
    @Request() req,
    @Param('id') eventId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('departmentCode') departmentCode?: string
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    const pageNum = page ? parseInt(page, 10) : 1;
    const limitNum = limit ? parseInt(limit, 10) : 20;
    return this.eventService.getEventAttendees(eventId, req.user.tenantId, pageNum, limitNum, search, status, departmentCode);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Patch(':id/status')
  async updateStatus(@Request() req, @Param('id') eventId: string, @Body('status') status: EventStatus) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    const result = await this.eventService.updateEventStatus(eventId, req.user.tenantId, status);
    
    await this.auditService.logAction({
      action: 'EVENT_STATUS_UPDATED',
      entity: 'Event',
      entityId: eventId,
      userId: req.user.userId,
      tenantId: req.user.tenantId,
      details: { status }
    });

    return result;
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Patch(':id')
  @UseInterceptors(FileInterceptor('banner'))
  async updateEventBanner(
    @Request() req,
    @Param('id') eventId: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return this.eventService.updateEventBanner(eventId, req.user.tenantId, file);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Patch(':id/images')
  @UseInterceptors(FilesInterceptor('images', 10))
  async updateEventImages(
    @Request() req,
    @Param('id') eventId: string,
    @UploadedFiles() files?: Express.Multer.File[],
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return this.eventService.updateEventImages(eventId, req.user.tenantId, files);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Patch(':id/details')
  async updateEventDetails(
    @Request() req,
    @Param('id') eventId: string,
    @Body() body: any,
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    const result = await this.eventService.updateEventDetails(eventId, req.user.tenantId, body);
    
    await this.auditService.logAction({
      action: 'EVENT_DETAILS_UPDATED',
      entity: 'Event',
      entityId: eventId,
      userId: req.user.userId,
      tenantId: req.user.tenantId,
      details: body
    });

    return result;
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Post(':id/tiers')
  async addTicketTier(
    @Request() req,
    @Param('id') eventId: string,
    @Body() body: any,
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return this.eventService.addTicketTier(eventId, req.user.tenantId, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Patch(':id/tiers/:tierId')
  async updateTicketTier(
    @Request() req,
    @Param('id') eventId: string,
    @Param('tierId') tierId: string,
    @Body() body: any,
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return this.eventService.updateTicketTier(eventId, tierId, req.user.tenantId, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Patch(':id/tiers/:tierId/banner')
  @UseInterceptors(FileInterceptor('banner'))
  async updateTierBanner(
    @Request() req,
    @Param('id') eventId: string,
    @Param('tierId') tierId: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return this.eventService.updateTierBanner(eventId, tierId, req.user.tenantId, file);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Delete(':id/tiers/:tierId')
  async deleteTicketTier(
    @Request() req,
    @Param('id') eventId: string,
    @Param('tierId') tierId: string,
  ) {
    if (!req.user.tenantId) throw new BadRequestException('User must belong to an organization');
    return this.eventService.deleteTicketTier(eventId, tierId, req.user.tenantId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Delete(':id')
  async deleteEvent(@Request() req, @Param('id') eventId: string) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return this.eventService.deleteEvent(eventId, req.user.tenantId);
  }



  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER)
  @Post()
  @UseInterceptors(FilesInterceptor('images', 10))
  async createEvent(
    @Request() req,
    @Body() body: any,
    @UploadedFiles() files?: Express.Multer.File[],
  ) {
    if (!req.user.tenantId) {
      throw new BadRequestException('User must belong to an organization to create events');
    }

    let parsedTiers = [];
    if (typeof body.tiers === 'string') {
      try {
        parsedTiers = JSON.parse(body.tiers);
      } catch (e) {
        parsedTiers = [];
      }
    } else if (Array.isArray(body.tiers)) {
      parsedTiers = body.tiers;
    }

    let parsedFormSettings = undefined;
    if (body.formSettings) {
      if (typeof body.formSettings === 'string') {
        try { parsedFormSettings = JSON.parse(body.formSettings); } catch (e) {}
      } else {
        parsedFormSettings = body.formSettings;
      }
    }

    return this.eventService.createEvent(
      req.user.userId,
      req.user.tenantId,
      {
        title: body.title,
        slug: body.slug,
        description: body.description,
        location: body.location,
        isVirtual: body.isVirtual === 'true' || body.isVirtual === true,
        startDate: new Date(body.startDate),
        endDate: new Date(body.endDate),
        checkInStart: body.checkInStart ? new Date(body.checkInStart) : undefined,
        checkInEnd: body.checkInEnd ? new Date(body.checkInEnd) : undefined,
        tags: body.tags ? (typeof body.tags === 'string' ? body.tags.split(',') : body.tags) : [],
        carouselImages: body.carouselImages ? (typeof body.carouselImages === 'string' ? JSON.parse(body.carouselImages) : body.carouselImages) : [],
        tiers: parsedTiers,
        formSettings: parsedFormSettings,
        qrCodeDelivery: body.qrCodeDelivery,
        resaleEnabled: body.resaleEnabled === 'false' ? false : body.resaleEnabled === true || body.resaleEnabled === 'true' ? true : undefined,
        resalePriceCapPercent: body.resalePriceCapPercent !== undefined ? Number(body.resalePriceCapPercent) : undefined,
        transferPolicy: body.transferPolicy,
        refundPolicy: body.refundPolicy,
        status: body.status,
      },
      files,
    );
  }
}
