import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Request,
  UseGuards,
  BadRequestException,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { VotingService } from './voting.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../schemas/user.schema';
import { CloudinaryService } from '../cloudinary/cloudinary.service';

@Controller('voting')
export class VotingController {
  constructor(
    private votingService: VotingService,
    private cloudinaryService: CloudinaryService,
  ) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('public/event/:eventId')
  async eventCampaign(@Param('eventId') eventId: string) {
    return this.votingService.getCampaignForEvent(eventId);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('public/:tenantSlug/:campaignSlug')
  async publicCampaign(
    @Param('tenantSlug') tenantSlug: string,
    @Param('campaignSlug') campaignSlug: string,
  ): Promise<any> {
    return this.votingService.getPublicCampaign(tenantSlug, campaignSlug);
  }

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('public/:tenantSlug/:campaignSlug/request-code')
  async requestCode(
    @Param('tenantSlug') tenantSlug: string,
    @Param('campaignSlug') campaignSlug: string,
    @Body('email') email: string,
  ) {
    return this.votingService.requestCode(tenantSlug, campaignSlug, email);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('public/:tenantSlug/:campaignSlug/verify')
  async verifyCode(
    @Param('tenantSlug') tenantSlug: string,
    @Param('campaignSlug') campaignSlug: string,
    @Body('email') email: string,
    @Body('code') code: string,
  ) {
    return this.votingService.verifyCode(tenantSlug, campaignSlug, email, code);
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('public/:tenantSlug/:campaignSlug/vote')
  async castVote(
    @Param('tenantSlug') tenantSlug: string,
    @Param('campaignSlug') campaignSlug: string,
    @Body() body: any,
  ) {
    return this.votingService.castVote({
      tenantSlug,
      campaignSlug,
      voteToken: body?.voteToken,
      categoryId: body?.categoryId,
      contestantId: body?.contestantId,
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Get('admin/campaigns')
  async listAdmin(@Request() req) {
    this.requireTenant(req);
    return this.votingService.listAdmin(req.user.tenantId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Post('admin/campaigns')
  async createCampaign(@Request() req, @Body() body: any) {
    this.requireTenant(req);
    return this.votingService.createCampaign(req.user.tenantId, req.user.userId, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('admin/upload-image')
  @UseInterceptors(FileInterceptor('image'))
  async uploadImage(@Request() req, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No image uploaded');
    if (!String(file.mimetype || '').startsWith('image/')) {
      throw new BadRequestException('Upload a PNG, JPG or WEBP image');
    }
    const url = await this.cloudinaryService.uploadImage(file, `voting/${req.user.tenantId}`);
    return { success: true, url };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Delete('admin/campaigns/:id')
  async deleteCampaign(@Request() req, @Param('id') id: string) {
    this.requireTenant(req);
    return this.votingService.deleteCampaign(req.user.tenantId, id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Get('admin/campaigns/:id')
  async getAdmin(@Request() req, @Param('id') id: string): Promise<any> {
    this.requireTenant(req);
    return this.votingService.getAdmin(req.user.tenantId, id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Patch('admin/campaigns/:id')
  async updateCampaign(@Request() req, @Param('id') id: string, @Body() body: any) {
    this.requireTenant(req);
    return this.votingService.updateCampaign(req.user.tenantId, id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Post('admin/campaigns/:id/allowlist')
  async setAllowlist(
    @Request() req,
    @Param('id') id: string,
    @Body('emails') emails: string[],
    @Body('mode') mode?: string,
  ) {
    this.requireTenant(req);
    return this.votingService.setAllowlist(req.user.tenantId, id, emails, mode);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Post('admin/campaigns/:id/categories')
  async addCategory(@Request() req, @Param('id') id: string, @Body() body: any) {
    this.requireTenant(req);
    return this.votingService.addCategory(req.user.tenantId, id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Patch('admin/campaigns/:id/categories/:categoryId')
  async updateCategory(
    @Request() req,
    @Param('id') id: string,
    @Param('categoryId') categoryId: string,
    @Body() body: any,
  ) {
    this.requireTenant(req);
    return this.votingService.updateCategory(req.user.tenantId, id, categoryId, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Delete('admin/campaigns/:id/categories/:categoryId')
  async deleteCategory(
    @Request() req,
    @Param('id') id: string,
    @Param('categoryId') categoryId: string,
  ) {
    this.requireTenant(req);
    return this.votingService.deleteCategory(req.user.tenantId, id, categoryId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Post('admin/campaigns/:id/contestants')
  async addContestant(@Request() req, @Param('id') id: string, @Body() body: any) {
    this.requireTenant(req);
    return this.votingService.addContestant(req.user.tenantId, id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Patch('admin/campaigns/:id/contestants/:contestantId')
  async updateContestant(
    @Request() req,
    @Param('id') id: string,
    @Param('contestantId') contestantId: string,
    @Body() body: any,
  ) {
    this.requireTenant(req);
    return this.votingService.updateContestant(req.user.tenantId, id, contestantId, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ORGANIZER, UserRole.SUPER_ADMIN)
  @Delete('admin/campaigns/:id/contestants/:contestantId')
  async deleteContestant(
    @Request() req,
    @Param('id') id: string,
    @Param('contestantId') contestantId: string,
  ) {
    this.requireTenant(req);
    return this.votingService.deleteContestant(req.user.tenantId, id, contestantId);
  }

  private requireTenant(req: any) {
    if (!req.user?.tenantId) {
      throw new BadRequestException('User must belong to an organization');
    }
  }
}
