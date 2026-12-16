import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as crypto from 'crypto';
import {
  VotingCampaign,
  VotingCampaignDocument,
  VotingStatus,
} from '../schemas/voting-campaign.schema';
import { VoteCategory, VoteCategoryDocument } from '../schemas/vote-category.schema';
import {
  Contestant,
  ContestantDocument,
  ContestantStatus,
} from '../schemas/contestant.schema';
import {
  VoteLedger,
  VoteLedgerDocument,
  VoteLedgerStatus,
  VoteSource,
} from '../schemas/vote-ledger.schema';
import { VoteOtp, VoteOtpDocument } from '../schemas/vote-otp.schema';
import { Event, EventDocument } from '../schemas/event.schema';
import { Tenant, TenantDocument } from '../schemas/tenant.schema';
import { ResendService } from '../resend/resend.service';

const OTP_TTL_MS = 10 * 60 * 1000;
const VOTE_TOKEN_TTL_MS = 15 * 60 * 1000;

function secret(): string {
  return process.env.VOTING_SECRET || process.env.JWT_SECRET || 'dev_voting_secret_change_me';
}

function canonicalEmail(raw: string): string {
  const email = String(raw || '').trim().toLowerCase();
  const [local, domain] = email.split('@');
  if (!local || !domain) return '';
  if (domain === 'googlemail.com' || domain === 'gmail.com') {
    return `${local.split('+')[0].replace(/\./g, '')}@gmail.com`;
  }
  return `${local.split('+')[0]}@${domain}`;
}

function emailHash(email: string): string {
  return crypto.createHash('sha256').update(`${secret()}:${email}`).digest('hex');
}

function codeHash(campaignId: string, voterKey: string, code: string): string {
  return crypto
    .createHmac('sha256', secret())
    .update(`${campaignId}:${voterKey}:${code}`)
    .digest('hex');
}

function makeVoteToken(campaignId: string, voterKey: string): string {
  const payload = Buffer.from(
    JSON.stringify({ c: campaignId, e: voterKey, exp: Date.now() + VOTE_TOKEN_TTL_MS }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  return `vote1.${payload}.${sig}`;
}

function readVoteToken(token: string): { campaignId: string; voterKey: string } | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'vote1') return null;
  const [, payload, provided] = parts;
  const expected = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  try {
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.c || !data?.e || Number(data.exp) < Date.now()) return null;
    return { campaignId: data.c, voterKey: data.e };
  } catch {
    return null;
  }
}

function slugify(value: string): string {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

@Injectable()
export class VotingService {
  constructor(
    @InjectModel(VotingCampaign.name) private campaignModel: Model<VotingCampaignDocument>,
    @InjectModel(VoteCategory.name) private categoryModel: Model<VoteCategoryDocument>,
    @InjectModel(Contestant.name) private contestantModel: Model<ContestantDocument>,
    @InjectModel(VoteLedger.name) private ledgerModel: Model<VoteLedgerDocument>,
    @InjectModel(VoteOtp.name) private otpModel: Model<VoteOtpDocument>,
    @InjectModel(Event.name) private eventModel: Model<EventDocument>,
    @InjectModel(Tenant.name) private tenantModel: Model<TenantDocument>,
    private resendService: ResendService,
  ) {}

  private async tenantBySlug(slug: string) {
    const tenant = await this.tenantModel.findOne({ slug: String(slug || '').toLowerCase() });
    if (!tenant) throw new NotFoundException('Voting page not found');
    return tenant;
  }

  private async campaignForTenant(tenantId: string, campaignId: string) {
    if (!Types.ObjectId.isValid(campaignId)) throw new NotFoundException('Voting campaign not found');
    const campaign = await this.campaignModel.findOne({ _id: campaignId, tenantId });
    if (!campaign) throw new NotFoundException('Voting campaign not found');
    return campaign;
  }

  private isOpen(campaign: VotingCampaignDocument): boolean {
    const now = Date.now();
    if (campaign.status !== VotingStatus.LIVE) return false;
    if (campaign.opensAt && new Date(campaign.opensAt).getTime() > now) return false;
    if (campaign.closesAt && new Date(campaign.closesAt).getTime() < now) return false;
    return true;
  }

  private async tally(campaignId: string) {
    const rows = await this.ledgerModel.aggregate([
      { $match: { campaignId: new Types.ObjectId(campaignId), status: VoteLedgerStatus.CREDITED } },
      {
        $group: {
          _id: '$contestantId',
          votes: { $sum: '$quantity' },
        },
      },
    ]);
    const map = new Map<string, number>();
    let total = 0;
    for (const row of rows) {
      const id = String(row._id);
      const votes = Number(row.votes) || 0;
      map.set(id, votes);
      total += votes;
    }
    return { map, total };
  }

  private async campaignPayload(campaign: VotingCampaignDocument, admin = false): Promise<any> {
    const [event, categories, contestants, tally] = await Promise.all([
      this.eventModel.findById(campaign.eventId).select('title slug startDate endDate location bannerUrl').lean(),
      this.categoryModel.find({ campaignId: campaign._id, isActive: true }).sort({ order: 1, createdAt: 1 }).lean(),
      this.contestantModel
        .find({ campaignId: campaign._id, status: ContestantStatus.ACTIVE })
        .sort({ createdAt: 1 })
        .lean(),
      this.tally(campaign._id.toString()),
    ]);

    const resultsVisible = admin || campaign.publicResults || campaign.status === VotingStatus.FINALISED;
    const catMap = new Map(categories.map((c: any) => [c._id.toString(), c]));

    return {
      campaign: {
        id: campaign._id.toString(),
        title: campaign.title,
        slug: campaign.slug,
        description: campaign.description,
        coverImageUrl: campaign.coverImageUrl,
        mode: campaign.mode,
        status: campaign.status,
        opensAt: campaign.opensAt,
        closesAt: campaign.closesAt,
        publicResults: campaign.publicResults,
        allowlistEnabled: campaign.allowlistEnabled,
        maxVotesPerVoter: campaign.maxVotesPerVoter,
      },
      event: event ? { ...event, _id: String((event as any)._id) } : null,
      categories: categories.map((category: any) => ({
        id: category._id.toString(),
        title: category.title,
        description: category.description,
        order: category.order,
        contestants: contestants
          .filter((contestant: any) => contestant.categoryId.toString() === category._id.toString())
          .map((contestant: any) => ({
            id: contestant._id.toString(),
            name: contestant.name,
            slug: contestant.slug,
            imageUrl: contestant.imageUrl,
            bio: contestant.bio,
            tagline: contestant.tagline || '',
            department: contestant.department || '',
            level: contestant.level || '',
            socialHandle: contestant.socialHandle || '',
            voteCount: resultsVisible ? tally.map.get(contestant._id.toString()) || 0 : null,
            categoryId: contestant.categoryId.toString(),
            categoryTitle: catMap.get(contestant.categoryId.toString())?.title || '',
          })),
      })),
      resultsVisible,
      totalVotes: resultsVisible ? tally.total : null,
      votingOpen: this.isOpen(campaign),
    };
  }

  async deleteCampaign(tenantId: string, campaignId: string) {
    const campaign = await this.campaignForTenant(tenantId, campaignId);
    const tally = await this.tally(campaign._id.toString());
    const [categories, contestants] = await Promise.all([
      this.categoryModel.countDocuments({ campaignId: campaign._id }),
      this.contestantModel.countDocuments({ campaignId: campaign._id }),
    ]);
    await Promise.all([
      this.ledgerModel.deleteMany({ campaignId: campaign._id }),
      this.otpModel.deleteMany({ campaignId: campaign._id }),
      this.contestantModel.deleteMany({ campaignId: campaign._id }),
      this.categoryModel.deleteMany({ campaignId: campaign._id }),
    ]);
    await campaign.deleteOne();
    return {
      success: true,
      deleted: { campaign: campaign.title, categories, contestants, votes: tally.total },
    };
  }

  async getCampaignForEvent(eventId: string): Promise<any> {
    if (!Types.ObjectId.isValid(eventId)) return null;
    const campaign = await this.campaignModel.findOne({
      eventId,
      status: { $ne: VotingStatus.DRAFT },
    });
    if (!campaign) return null;
    const tenant = await this.tenantModel.findById(campaign.tenantId).select('slug name').lean();
    if (!tenant) return null;
    return {
      campaign: {
        id: campaign._id.toString(),
        title: campaign.title,
        slug: campaign.slug,
        status: campaign.status,
      },
      tenantSlug: (tenant as any).slug,
    };
  }

  async getPublicCampaign(tenantSlug: string, campaignSlug: string): Promise<any> {
    const tenant = await this.tenantBySlug(tenantSlug);
    const campaign = await this.campaignModel.findOne({
      tenantId: tenant._id.toString(),
      slug: String(campaignSlug || '').toLowerCase(),
    });
    if (!campaign || campaign.status === VotingStatus.DRAFT) {
      throw new NotFoundException('Voting page not found');
    }
    const payload = await this.campaignPayload(campaign);
    return { ...payload, tenant: { name: tenant.name, slug: tenant.slug, logoUrl: tenant.logoUrl } };
  }

  async requestCode(tenantSlug: string, campaignSlug: string, rawEmail: string) {
    const tenant = await this.tenantBySlug(tenantSlug);
    const campaign = await this.campaignModel.findOne({
      tenantId: tenant._id.toString(),
      slug: String(campaignSlug || '').toLowerCase(),
    });
    if (!campaign || campaign.status === VotingStatus.DRAFT) {
      throw new NotFoundException('Voting page not found');
    }
    if (!this.isOpen(campaign)) throw new BadRequestException('Voting is not open right now');
    const email = canonicalEmail(rawEmail);
    if (!email || !email.includes('@')) throw new BadRequestException('Enter a valid email address');
    const voterKey = emailHash(email);
    if (campaign.allowlistEnabled && !campaign.allowlistHashes.includes(voterKey)) {
      throw new BadRequestException('This email is not on the voting list for this event');
    }

    const recent = await this.otpModel.countDocuments({
      campaignId: campaign._id,
      emailHash: voterKey,
      createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    });
    if (recent >= 5) throw new BadRequestException('Too many codes requested. Try again shortly.');

    const code = String(crypto.randomInt(100000, 999999));
    await this.otpModel.create({
      campaignId: campaign._id,
      emailHash: voterKey,
      codeHash: codeHash(campaign._id.toString(), voterKey, code),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });
    const delivery = await this.resendService.sendVotingOtpEmail({
      toEmail: email,
      campaignTitle: campaign.title,
      code,
      expiresMinutes: 10,
    });
    if (!delivery.success) throw new BadRequestException('We could not send the code. Try again.');
    return { sent: true, expiresIn: 600, message: 'Code sent. Check your inbox.' };
  }

  async verifyCode(tenantSlug: string, campaignSlug: string, rawEmail: string, rawCode: string) {
    const tenant = await this.tenantBySlug(tenantSlug);
    const campaign = await this.campaignModel.findOne({
      tenantId: tenant._id.toString(),
      slug: String(campaignSlug || '').toLowerCase(),
    });
    if (!campaign) throw new NotFoundException('Voting page not found');
    if (!this.isOpen(campaign)) throw new BadRequestException('Voting is not open right now');
    const email = canonicalEmail(rawEmail);
    const voterKey = emailHash(email);
    const code = String(rawCode || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) throw new BadRequestException('Enter the 6-digit code');

    const otp = await this.otpModel.findOne({
      campaignId: campaign._id,
      emailHash: voterKey,
      usedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
    }).sort({ createdAt: -1 });
    if (!otp) throw new BadRequestException('This code is invalid or has expired. Request a new one.');
    if (otp.attempts >= 5) throw new BadRequestException('Too many attempts. Request a new code.');

    const expected = codeHash(campaign._id.toString(), voterKey, code);
    let matches = false;
    try {
      matches = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(otp.codeHash));
    } catch {
      matches = false;
    }
    if (!matches) {
      otp.attempts += 1;
      await otp.save();
      throw new BadRequestException('That code is not correct');
    }
    otp.usedAt = new Date();
    await otp.save();
    return {
      verified: true,
      voteToken: makeVoteToken(campaign._id.toString(), voterKey),
      expiresIn: VOTE_TOKEN_TTL_MS / 1000,
    };
  }

  async castVote(input: {
    tenantSlug: string;
    campaignSlug: string;
    voteToken: string;
    categoryId: string;
    contestantId: string;
  }) {
    const tenant = await this.tenantBySlug(input.tenantSlug);
    const campaign = await this.campaignModel.findOne({
      tenantId: tenant._id.toString(),
      slug: String(input.campaignSlug || '').toLowerCase(),
    });
    if (!campaign) throw new NotFoundException('Voting page not found');
    if (!this.isOpen(campaign)) throw new BadRequestException('Voting is not open right now');
    const token = readVoteToken(input.voteToken);
    if (!token || token.campaignId !== campaign._id.toString()) {
      throw new BadRequestException('Verify your email again before voting');
    }
    if (!Types.ObjectId.isValid(input.categoryId) || !Types.ObjectId.isValid(input.contestantId)) {
      throw new BadRequestException('Choose a valid contestant');
    }
    const [category, contestant] = await Promise.all([
      this.categoryModel.findOne({
        _id: input.categoryId,
        campaignId: campaign._id,
        isActive: true,
      }),
      this.contestantModel.findOne({
        _id: input.contestantId,
        campaignId: campaign._id,
        categoryId: input.categoryId,
        status: ContestantStatus.ACTIVE,
      }),
    ]);
    if (!category || !contestant) throw new NotFoundException('Contestant not found in this category');

    const idempotencyKey = `FREE:${campaign._id}:${input.categoryId}:${token.voterKey}`;
    try {
      await this.ledgerModel.create({
        tenantId: tenant._id.toString(),
        campaignId: campaign._id.toString(),
        categoryId: input.categoryId,
        contestantId: input.contestantId,
        voterKey: token.voterKey,
        quantity: 1,
        source: VoteSource.FREE,
        status: VoteLedgerStatus.CREDITED,
        amountKobo: 0,
        idempotencyKey,
      });
    } catch (err: any) {
      if (err?.code === 11000) {
        throw new ConflictException('This email has already voted in this category');
      }
      throw err;
    }

    const tally = await this.tally(campaign._id.toString());
    return {
      success: true,
      contestantId: input.contestantId,
      voteCount: tally.map.get(input.contestantId) || 0,
      totalVotes: tally.total,
      message: 'Vote counted.',
    };
  }

  // -------------------------------------------------------------------------
  // Organizer management
  // -------------------------------------------------------------------------

  async listAdmin(tenantId: string) {
    const campaigns = await this.campaignModel.find({ tenantId }).sort({ createdAt: -1 }).lean();
    const eventIds = campaigns.map((campaign: any) => campaign.eventId);
    const events = await this.eventModel
      .find({ _id: { $in: eventIds } })
      .select('title startDate status slug')
      .lean();
    const eventMap = new Map(events.map((event: any) => [event._id.toString(), event]));
    const result: any[] = [];
    for (const campaign of campaigns as any[]) {
      const tally = await this.tally(campaign._id.toString());
      const categories = await this.categoryModel.countDocuments({ campaignId: campaign._id });
      const contestants = await this.contestantModel.countDocuments({ campaignId: campaign._id });
      result.push({
        id: campaign._id.toString(),
        title: campaign.title,
        slug: campaign.slug,
        status: campaign.status,
        mode: campaign.mode,
        publicResults: campaign.publicResults,
        opensAt: campaign.opensAt,
        closesAt: campaign.closesAt,
        categories,
        contestants,
        totalVotes: tally.total,
        event: eventMap.get(campaign.eventId.toString()) || null,
      });
    }
    return result;
  }

  async getAdmin(tenantId: string, campaignId: string): Promise<any> {
    const campaign = await this.campaignForTenant(tenantId, campaignId);
    const payload = await this.campaignPayload(campaign, true);
    return {
      ...payload,
      campaign: {
        ...payload.campaign,
        allowlistCount: campaign.allowlistHashes?.length || 0,
        requireEmailOtp: campaign.requireEmailOtp,
      },
    };
  }

  async createCampaign(
    tenantId: string,
    createdBy: string,
    body: {
      eventId: string;
      title: string;
      description?: string;
      coverImageUrl?: string;
      opensAt?: string;
      closesAt?: string;
      publicResults?: boolean;
    },
  ) {
    if (!body?.eventId || !body?.title?.trim()) {
      throw new BadRequestException('Event and campaign title are required');
    }
    const event = await this.eventModel.findOne({ _id: body.eventId, tenantId });
    if (!event) throw new NotFoundException('Event not found');
    const existing = await this.campaignModel.findOne({ tenantId, eventId: body.eventId });
    if (existing) throw new ConflictException('This event already has a voting campaign');

    let base = slugify(body.title) || 'vote';
    let slug = base;
    let suffix = 2;
    while (await this.campaignModel.exists({ tenantId, slug })) slug = `${base}-${suffix++}`;

    const now = new Date();
    const opensAt = body.opensAt ? new Date(body.opensAt) : now;
    if (Number.isNaN(opensAt.getTime())) {
      throw new BadRequestException('Invalid opening time');
    }
    let closesAt: Date;
    if (body.closesAt) {
      closesAt = new Date(body.closesAt);
      if (Number.isNaN(closesAt.getTime())) throw new BadRequestException('Invalid closing time');
      if (closesAt <= opensAt) throw new BadRequestException('Closing time must be after opening time');
    } else if (event.endDate && new Date(event.endDate).getTime() > opensAt.getTime()) {
      closesAt = new Date(event.endDate);
    } else {
      // Post-event or already-ended events still need a usable voting window.
      closesAt = new Date(opensAt.getTime() + 7 * 24 * 60 * 60 * 1000);
    }

    const campaign = await this.campaignModel.create({
      tenantId,
      eventId: body.eventId,
      title: body.title.trim(),
      slug,
      description: String(body.description || '').trim(),
      coverImageUrl: String(body.coverImageUrl || '').trim(),
      opensAt,
      closesAt,
      publicResults: body.publicResults !== false,
      createdBy,
    });
    return { id: campaign._id.toString(), slug: campaign.slug };
  }

  async updateCampaign(tenantId: string, campaignId: string, body: any) {
    const campaign = await this.campaignForTenant(tenantId, campaignId);
    if (body.title !== undefined) {
      if (!String(body.title).trim()) throw new BadRequestException('Title is required');
      campaign.title = String(body.title).trim();
    }
    if (body.description !== undefined) campaign.description = String(body.description).trim();
    if (body.coverImageUrl !== undefined) campaign.coverImageUrl = String(body.coverImageUrl).trim();
    if (body.opensAt !== undefined) campaign.opensAt = body.opensAt ? new Date(body.opensAt) : undefined;
    if (body.closesAt !== undefined) campaign.closesAt = body.closesAt ? new Date(body.closesAt) : undefined;
    if (campaign.opensAt && campaign.closesAt && campaign.closesAt <= campaign.opensAt) {
      throw new BadRequestException('Closing time must be after opening time');
    }
    if (body.publicResults !== undefined) campaign.publicResults = !!body.publicResults;
    if (body.allowlistEnabled !== undefined) campaign.allowlistEnabled = !!body.allowlistEnabled;
    if (body.status !== undefined) {
      if (!Object.values(VotingStatus).includes(body.status)) throw new BadRequestException('Invalid status');
      campaign.status = body.status;
    }
    await campaign.save();
    return { success: true, status: campaign.status };
  }

  async setAllowlist(tenantId: string, campaignId: string, emails: string[], mode?: string) {
    const campaign = await this.campaignForTenant(tenantId, campaignId);
    if (!Array.isArray(emails)) throw new BadRequestException('Emails must be an array');
    const modeIsAppend = String(mode || 'replace').toLowerCase() === 'append';
    const previousCount = campaign.allowlistHashes?.length || 0;
    const incoming = emails
      .map((email) => canonicalEmail(String(email || '')))
      .filter((email) => email && email.includes('@'))
      .map((email) => emailHash(email));
    const combined = modeIsAppend
      ? Array.from(new Set([...(campaign.allowlistHashes || []), ...incoming]))
      : Array.from(new Set(incoming));
    if (combined.length > 5000) {
      throw new BadRequestException('The allowlist cannot exceed 5,000 emails');
    }
    campaign.allowlistHashes = combined;
    await campaign.save();
    return { success: true, count: combined.length, added: Math.max(0, combined.length - previousCount), mode: modeIsAppend ? 'append' : 'replace' };
  }

  async addCategory(tenantId: string, campaignId: string, body: any) {
    const campaign = await this.campaignForTenant(tenantId, campaignId);
    const title = String(body?.title || '').trim();
    if (!title) throw new BadRequestException('Category title is required');
    const category = await this.categoryModel.create({
      tenantId,
      campaignId: campaign._id,
      title: title.slice(0, 100),
      description: String(body.description || '').trim().slice(0, 300),
      order: Number(body.order) || 0,
    });
    return { success: true, id: category._id.toString() };
  }

  async updateCategory(tenantId: string, campaignId: string, categoryId: string, body: any) {
    const category = await this.categoryModel.findOne({ _id: categoryId, campaignId, tenantId });
    if (!category) throw new NotFoundException('Category not found');
    if (body.title !== undefined) {
      if (!String(body.title).trim()) throw new BadRequestException('Category title is required');
      category.title = String(body.title).trim().slice(0, 100);
    }
    if (body.description !== undefined) category.description = String(body.description || '').trim();
    if (body.order !== undefined) category.order = Number(body.order) || 0;
    if (body.isActive !== undefined) category.isActive = !!body.isActive;
    await category.save();
    return { success: true };
  }

  async deleteCategory(tenantId: string, campaignId: string, categoryId: string) {
    const category = await this.categoryModel.findOne({ _id: categoryId, campaignId, tenantId });
    if (!category) throw new NotFoundException('Category not found');
    const contestants = await this.contestantModel.countDocuments({ categoryId });
    if (contestants > 0) {
      throw new BadRequestException('Remove the contestants in this category first');
    }
    await category.deleteOne();
    return { success: true };
  }

  async addContestant(tenantId: string, campaignId: string, body: any) {
    const campaign = await this.campaignForTenant(tenantId, campaignId);
    if (!body?.categoryId || !body?.name?.trim()) {
      throw new BadRequestException('Category and contestant name are required');
    }
    const category = await this.categoryModel.findOne({
      _id: body.categoryId,
      campaignId: campaign._id,
      tenantId,
    });
    if (!category) throw new NotFoundException('Category not found');
    let base = slugify(body.name) || 'contestant';
    let slug = base;
    let suffix = 2;
    while (await this.contestantModel.exists({ categoryId: category._id, slug })) {
      slug = `${base}-${suffix++}`;
    }
    const contestant = await this.contestantModel.create({
      tenantId,
      campaignId: campaign._id,
      categoryId: category._id,
      name: String(body.name).trim().slice(0, 120),
      slug,
      imageUrl: String(body.imageUrl || '').trim(),
      bio: String(body.bio || '').trim().slice(0, 800),
      tagline: String(body.tagline || '').trim().slice(0, 120),
      department: String(body.department || '').trim().slice(0, 100),
      level: String(body.level || '').trim().slice(0, 80),
      socialHandle: String(body.socialHandle || '').trim().slice(0, 80),
      status: ContestantStatus.ACTIVE,
    });
    return { success: true, id: contestant._id.toString() };
  }

  async updateContestant(tenantId: string, campaignId: string, contestantId: string, body: any) {
    const contestant = await this.contestantModel.findOne({
      _id: contestantId,
      campaignId,
      tenantId,
    });
    if (!contestant) throw new NotFoundException('Contestant not found');
    if (body.name !== undefined) {
      if (!String(body.name).trim()) throw new BadRequestException('Contestant name is required');
      contestant.name = String(body.name).trim().slice(0, 120);
    }
    if (body.imageUrl !== undefined) contestant.imageUrl = String(body.imageUrl || '').trim();
    if (body.bio !== undefined) contestant.bio = String(body.bio || '').trim().slice(0, 800);
    if (body.tagline !== undefined) contestant.tagline = String(body.tagline || '').trim().slice(0, 120);
    if (body.department !== undefined) contestant.department = String(body.department || '').trim().slice(0, 100);
    if (body.level !== undefined) contestant.level = String(body.level || '').trim().slice(0, 80);
    if (body.socialHandle !== undefined) contestant.socialHandle = String(body.socialHandle || '').trim().slice(0, 80);
    if (body.status !== undefined) {
      if (!Object.values(ContestantStatus).includes(body.status)) {
        throw new BadRequestException('Invalid contestant status');
      }
      contestant.status = body.status;
    }
    await contestant.save();
    return { success: true };
  }

  async deleteContestant(tenantId: string, campaignId: string, contestantId: string) {
    const contestant = await this.contestantModel.findOne({
      _id: contestantId,
      campaignId,
      tenantId,
    });
    if (!contestant) throw new NotFoundException('Contestant not found');
    const votes = await this.ledgerModel.countDocuments({
      contestantId,
      status: VoteLedgerStatus.CREDITED,
    });
    if (votes > 0) {
      throw new BadRequestException('Disqualify this contestant instead of deleting them');
    }
    await contestant.deleteOne();
    return { success: true };
  }
}
