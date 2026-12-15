import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Ticket, TicketDocument, TicketStatus } from '../schemas/ticket.schema';
import { Event, EventDocument, EventStatus } from '../schemas/event.schema';
import { TicketTier, TicketTierDocument } from '../schemas/ticket-tier.schema';
import { Order, OrderDocument, OrderStatus } from '../schemas/order.schema';
import {
  ResaleListing,
  ResaleListingDocument,
  ResaleStatus,
} from '../schemas/resale-listing.schema';
import { RedisService } from '../redis/redis.service';
import { TicketGeneratorService } from '../ticket-generator/ticket-generator.service';
import { ResendService } from '../resend/resend.service';
import { Tenant, TenantDocument } from '../schemas/tenant.schema';
import { PaystackService } from '../paystack/paystack.service';
import {
  generatePassToken,
  generateQrSeed,
  parseDynamicQrToken,
  verifyDynamicQrToken,
  verifySeededDynamicQrToken,
} from './dynamic-qr.util';
import { publicAdminUrl, publicFrontendUrl } from '../common/public-url';
import { RealtimeService } from '../realtime/realtime.service';

interface ScannerContext {
  userId: string;
  role?: string;
  tenantId?: string;
  eventId?: string;
  identityConfirmed?: boolean;
  manualOverride?: boolean;
}

interface AccessContext {
  walletToken?: string;
  passToken?: string;
  userId?: string;
  tenantId?: string;
  role?: string;
}

@Injectable()
export class TicketService {
  constructor(
    @InjectModel(Ticket.name) private ticketModel: Model<TicketDocument>,
    @InjectModel(Event.name) private eventModel: Model<EventDocument>,
    @InjectModel(TicketTier.name) private ticketTierModel: Model<TicketTierDocument>,
    @InjectModel(Order.name) private orderModel: Model<OrderDocument>,
    @InjectModel(Tenant.name) private tenantModel: Model<TenantDocument>,
    @InjectModel(ResaleListing.name)
    private resaleModel: Model<ResaleListingDocument>,
    private redisService: RedisService,
    private ticketGeneratorService: TicketGeneratorService,
    private resendService: ResendService,
    private paystackService: PaystackService,
    private realtimeService: RealtimeService,
  ) {}

  // ---------------------------------------------------------------------------
  // Gate scanning — scoped by tenant/event, atomic first-scan-wins.
  // ---------------------------------------------------------------------------

  async verifyScan(inputToken: string, ctx: ScannerContext, commit: boolean = true) {
    if (!inputToken) throw new BadRequestException('QR code or ticket number is required');

    let token = String(inputToken).trim();
    if (token.includes('/verify/')) {
      token = token.split('/verify/').pop() || token;
    }
    token = token.split('?')[0];

    if (!ctx.tenantId) {
      throw new ForbiddenException('A gate scanner must belong to an organization');
    }

    let event: EventDocument | null = null;
    if (ctx.eventId) {
      event = await this.eventModel.findOne({ _id: ctx.eventId, tenantId: ctx.tenantId });
      if (!event) throw new ForbiddenException('That event does not belong to your organization');
    }

    const parsedDynamic = parseDynamicQrToken(token);
    const dynamicTicketId =
      parsedDynamic?.version === 'tq1'
        ? verifyDynamicQrToken(token)
        : parsedDynamic?.version === 'tq2'
          ? parsedDynamic.ticketId
          : null;

    if (parsedDynamic && !dynamicTicketId) {
      return {
        valid: false,
        alreadyCheckedIn: false,
        message: 'This live QR code has expired. Ask the attendee to refresh their wallet.',
      };
    }

    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const scope: any = { tenantId: ctx.tenantId };
    if (event) scope.eventId = event._id;

    const ticket = dynamicTicketId
      ? await this.ticketModel
          .findOne({ ...scope, _id: dynamicTicketId })
          .populate('eventId')
          .populate('tierId')
          .exec()
      : await this.ticketModel
          .findOne({
            ...scope,
            $or: [
              { qrCodeHash: token },
              { ticketNumber: new RegExp(`^${escaped}$`, 'i') },
            ],
          })
          .populate('eventId')
          .populate('tierId')
          .exec();

    if (!ticket) {
      throw new NotFoundException(
        'This ticket is not valid for your organization. Check the event and try again.',
      );
    }

    if (
      parsedDynamic?.version === 'tq2' &&
      !verifySeededDynamicQrToken(token, ticket._id.toString(), ticket.qrSeed || '')
    ) {
      return {
        valid: false,
        alreadyCheckedIn: false,
        message: 'This live QR code has expired. Ask the attendee to refresh their wallet.',
      };
    }

    const ticketEvent = (event || ticket.eventId) as any;
    if (ticketEvent) {
      const now = new Date();
      if (ticketEvent.status === EventStatus.CANCELLED) {
        return {
          valid: false,
          alreadyCheckedIn: false,
          eventTitle: ticketEvent.title,
          message: 'This event has been cancelled.',
        };
      }
      if (ticketEvent.checkInStart && now < new Date(ticketEvent.checkInStart)) {
        return {
          valid: false,
          alreadyCheckedIn: false,
          eventTitle: ticketEvent.title,
          message: `Check-in has not started. Opens ${new Date(
            ticketEvent.checkInStart,
          ).toLocaleString()}.`,
        };
      }
      if (ticketEvent.checkInEnd && now > new Date(ticketEvent.checkInEnd)) {
        return {
          valid: false,
          alreadyCheckedIn: false,
          eventTitle: ticketEvent.title,
          message: `Check-in has ended (${new Date(ticketEvent.checkInEnd).toLocaleString()}).`,
        };
      }
      if (!ticketEvent.checkInStart && ticketEvent.startDate && now < new Date(ticketEvent.startDate)) {
        return {
          valid: false,
          alreadyCheckedIn: false,
          eventTitle: ticketEvent.title,
          message: 'This event has not started yet.',
        };
      }
    }

    if (!dynamicTicketId) {
      const organizerManual = ctx.role === 'ORGANIZER' && ctx.manualOverride === true;
      if (!organizerManual) {
        return {
          valid: false,
          alreadyCheckedIn: false,
          message:
            'Static QR codes are disabled. Open the ticket wallet and present the live rotating code.',
        };
      }
    }

    if (ticket.status === TicketStatus.CANCELLED) {
      throw new BadRequestException('This ticket has been cancelled');
    }

    const groupMeta = await this.buildGroupMeta(ticket);

    if (commit && (ticketEvent as any)?.requireIdAtGate && !ctx.identityConfirmed) {
      return {
        valid: false,
        alreadyCheckedIn: false,
        identityRequired: true,
        identityLabel: (ticketEvent as any).identityLabel || 'Government-issued photo ID',
        ticketNumber: ticket.ticketNumber,
        attendeeName: ticket.attendeeName || (ticket.isGroupTicket ? `Unassigned pass (${groupMeta.seatIndex} of ${groupMeta.groupSize})` : undefined),
        tierName: (ticket.tierId as any)?.name || 'Standard',
        eventName: (ticket.eventId as any)?.title || (ticketEvent as any)?.title || 'Event',
        ...groupMeta,
        message: ticket.attendeeName
          ? `Verify the attendee's ${(ticketEvent as any).identityLabel || 'photo ID'} before admitting.`
          : `Unassigned group pass — verify the holder's ${(ticketEvent as any).identityLabel || 'photo ID'} or ask them to claim this pass first.`,
      };
    }

    if (ticket.status === TicketStatus.CHECKED_IN) {
      if (!commit) return { ...this.reentryPreview(ticket, ticketEvent), ...groupMeta };
      const reentryResult = await this.handleReentry(ticket, ticketEvent, ctx.userId);
      if (reentryResult.valid) this.emitCheckIn(ticket, ticketEvent, reentryResult, true);
      return { ...reentryResult, ...groupMeta };
    }

    if (!commit) {
      return {
        valid: true,
        alreadyCheckedIn: false,
        ticketNumber: ticket.ticketNumber,
        attendeeName: ticket.attendeeName,
        tierName: (ticket.tierId as any)?.name || 'Standard',
        eventName: (ticket.eventId as any)?.title || 'Event',
        ...groupMeta,
        message: 'Ticket is valid and ready to be checked in.',
      };
    }

    const admitted = await this.admitIssuedTicket(ticket, ctx.userId, new Date());
    if (!admitted.valid) {
      return { ...admitted, ...groupMeta };
    }
    this.emitCheckIn(ticket, ticketEvent, admitted, false);
    return {
      ...admitted,
      tierName: (ticket.tierId as any)?.name || 'Standard',
      eventName: (ticket.eventId as any)?.title || 'Event',
      ...groupMeta,
    };
  }

  private emitCheckIn(
    ticket: TicketDocument,
    event: any,
    result: any,
    reentry: boolean,
  ) {
    try {
      const tenantId = ticket.tenantId?.toString() || event?.tenantId?.toString();
      const eventId = event?._id?.toString() || ticket.eventId?.toString();
      this.realtimeService.ticketCheckedIn({
        tenantId,
        eventId,
        ticketId: ticket._id.toString(),
        ticketNumber: result.ticketNumber || ticket.ticketNumber,
        attendeeName: result.attendeeName || ticket.attendeeName,
        checkedInAt: result.checkedInAt || ticket.checkedInAt,
        reentry,
        reentryCount: result.reentryCount ?? ticket.reentryCount ?? 0,
      });
    } catch {
      // Realtime must never break admission.
    }
  }

  private async buildGroupMeta(ticket: TicketDocument) {
    const groupSize = ticket.groupSize || 1;
    const seatIndex = ticket.seatIndex || 1;
    if (!ticket.isGroupTicket && groupSize <= 1) {
      return {
        isGroupTicket: false,
        groupSize: 1,
        seatIndex: 1,
        siblingRemaining: 0,
      };
    }
    const siblingRemaining = await this.ticketModel.countDocuments({
      orderId: ticket.orderId,
      _id: { $ne: ticket._id },
      status: TicketStatus.ISSUED,
    });
    return {
      isGroupTicket: true,
      groupSize,
      seatIndex,
      siblingRemaining,
    };
  }

  private async admitIssuedTicket(
    ticket: TicketDocument,
    userId: string,
    scanTime: Date,
  ) {
    // Atomic compare-and-set: two scanners racing on the same ticket can never
    // both succeed. The loser is told it was already scanned.
    const updated = await this.ticketModel
      .findOneAndUpdate(
        { _id: ticket._id, status: TicketStatus.ISSUED },
        {
          $set: {
            status: TicketStatus.CHECKED_IN,
            checkedInAt: scanTime,
            checkedInBy: userId,
            lastEntryAt: scanTime,
          },
          $inc: { scanCount: 1 },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      const current = await this.ticketModel.findById(ticket._id);
      if (current) return this.alreadyCheckedInResponse(current);
      throw new ConflictException('Could not check this ticket in. Please retry.');
    }

    await this.cacheTicket(updated);

    return {
      valid: true,
      alreadyCheckedIn: false,
      ticketNumber: updated.ticketNumber,
      attendeeName: updated.attendeeName,
      checkedInAt: updated.checkedInAt,
      message: 'Ticket checked in successfully.',
    };
  }

  private alreadyCheckedInResponse(ticket: TicketDocument, message?: string) {
    return {
      valid: false,
      alreadyCheckedIn: true,
      checkedInAt: ticket.checkedInAt,
      lastEntryAt: ticket.lastEntryAt || ticket.checkedInAt,
      reentryCount: ticket.reentryCount || 0,
      ticketNumber: ticket.ticketNumber,
      attendeeName: ticket.attendeeName,
      message:
        message ||
        `Already scanned${
          ticket.checkedInAt
            ? ` at ${new Date(ticket.checkedInAt).toLocaleTimeString()}`
            : ''
        }. Do not admit again.`,
    };
  }

  private reentryConfig(event: any) {
    const enabled = !!event?.reentryEnabled;
    const max = Math.min(10, Math.max(1, Math.floor(Number(event?.reentryMax) || 1)));
    const cooldown = Math.min(
      180,
      Math.max(1, Math.floor(Number(event?.reentryCooldownMinutes) || 10)),
    );
    return { enabled, max, cooldown };
  }

  private reentryPreview(ticket: TicketDocument, event: any) {
    const { enabled, max, cooldown } = this.reentryConfig(event);
    const count = ticket.reentryCount || 0;
    const lastEntry = ticket.lastEntryAt || ticket.checkedInAt;
    if (!enabled) return this.alreadyCheckedInResponse(ticket);
    if (count >= max) {
      return this.alreadyCheckedInResponse(
        ticket,
        `Re-entry limit reached (${count}/${max}). Do not admit again.`,
      );
    }
    const nextAt = lastEntry
      ? new Date(new Date(lastEntry).getTime() + cooldown * 60_000)
      : new Date();
    const allowed = Date.now() >= nextAt.getTime();
    return {
      valid: false,
      alreadyCheckedIn: true,
      reentry: allowed,
      reentryTooSoon: !allowed,
      reentryCount: count,
      reentryAvailableAt: nextAt,
      checkedInAt: ticket.checkedInAt,
      lastEntryAt: lastEntry,
      ticketNumber: ticket.ticketNumber,
      attendeeName: ticket.attendeeName,
      message: allowed
        ? `Re-entry is available (${count}/${max} used).`
        : `Re-entry is available after ${nextAt.toLocaleTimeString()}.`,
    };
  }

  private async handleReentry(
    ticket: TicketDocument,
    event: any,
    userId: string,
    scanTime = new Date(),
  ) {
    const { enabled, max, cooldown } = this.reentryConfig(event);
    if (!enabled) return this.alreadyCheckedInResponse(ticket);

    const count = ticket.reentryCount || 0;
    const lastEntry = ticket.lastEntryAt || ticket.checkedInAt;
    if (count >= max) {
      return this.alreadyCheckedInResponse(
        ticket,
        `Re-entry limit reached (${count}/${max}). Do not admit again.`,
      );
    }

    const now = scanTime;
    const nextAt = lastEntry
      ? new Date(new Date(lastEntry).getTime() + cooldown * 60_000)
      : now;
    if (now < nextAt) {
      return {
        ...this.alreadyCheckedInResponse(ticket),
        reentryTooSoon: true,
        reentryAvailableAt: nextAt,
        message: `Already entered at ${lastEntry ? new Date(lastEntry).toLocaleTimeString() : 'earlier'}. Re-entry opens at ${nextAt.toLocaleTimeString()}.`,
      };
    }

    const cutoff = new Date(now.getTime() - cooldown * 60_000);
    const updated = await this.ticketModel
      .findOneAndUpdate(
        {
          _id: ticket._id,
          status: TicketStatus.CHECKED_IN,
          $and: [
            {
              $or: [
                { reentryCount: { $lt: max } },
                { reentryCount: { $exists: false } },
              ],
            },
            {
              $or: [
                { lastEntryAt: { $lte: cutoff } },
                { lastEntryAt: { $exists: false }, checkedInAt: { $lte: cutoff } },
              ],
            },
          ],
        },
        {
          $inc: { reentryCount: 1, scanCount: 1 },
          $set: { lastEntryAt: now },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      const current = await this.ticketModel.findById(ticket._id);
      if (current) {
        return this.alreadyCheckedInResponse(
          current,
          'Re-entry could not be confirmed. Please scan again or ask a supervisor.',
        );
      }
      throw new ConflictException('Could not record re-entry. Please retry.');
    }

    await this.cacheTicket(updated);
    return {
      valid: true,
      alreadyCheckedIn: false,
      reentry: true,
      reentryCount: updated.reentryCount,
      ticketNumber: updated.ticketNumber,
      attendeeName: updated.attendeeName,
      tierName: (updated.tierId as any)?.name || 'Standard',
      eventName: (updated.eventId as any)?.title || 'Event',
      checkedInAt: updated.checkedInAt,
      lastEntryAt: updated.lastEntryAt,
      message: `Re-entry accepted (${updated.reentryCount}/${max}). Welcome back.`,
    };
  }

  private async cacheTicket(ticket: TicketDocument) {
    try {
      const payload = {
        status: ticket.status,
        checkedInAt: ticket.checkedInAt,
        ticketNumber: ticket.ticketNumber,
        attendeeName: ticket.attendeeName,
        tenantId: ticket.tenantId?.toString(),
      };
      await this.redisService.set(`ticket:scan:${ticket.qrCodeHash}`, payload, 86400);
    } catch {
      /* cache is optional */
    }
  }

  async invalidateScanCache(ticket: TicketDocument) {
    try {
      await this.redisService.del(`ticket:scan:${ticket.qrCodeHash}`);
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------------------
  // Organizer reads
  // ---------------------------------------------------------------------------

  async getOfflineManifest(eventId: string, tenantId: string) {
    const event = await this.eventModel.findOne({ _id: eventId, tenantId }).exec();
    if (!event) throw new NotFoundException('Event not found');

    const tickets = await this.ticketModel
      .find({ eventId, tenantId })
      .populate('tierId', 'name')
      .populate('orderId', 'orderNumber')
      .sort({ createdAt: 1 })
      .exec();

    for (const ticket of tickets) {
      if (!ticket.qrSeed) {
        ticket.qrSeed = generateQrSeed();
        await ticket.save();
      }
    }

    return {
      event: {
        id: event._id.toString(),
        title: event.title,
        status: event.status,
        startDate: event.startDate,
        endDate: event.endDate,
        checkInStart: event.checkInStart,
        checkInEnd: event.checkInEnd,
        requireIdAtGate: !!(event as any).requireIdAtGate,
        identityLabel: (event as any).identityLabel || 'Government-issued photo ID',
        reentryEnabled: !!(event as any).reentryEnabled,
        reentryCooldownMinutes: (event as any).reentryCooldownMinutes ?? 10,
        reentryMax: (event as any).reentryMax ?? 1,
      },
      generatedAt: new Date(),
      tickets: tickets.map((t) => ({
        id: t._id.toString(),
        ticketNumber: t.ticketNumber,
        attendeeName: t.attendeeName || null,
        attendeeEmail: t.attendeeEmail || null,
        tierName: (t.tierId as any)?.name || 'Standard',
        departmentCode: t.departmentCode || null,
        orderNumber: (t.orderId as any)?.orderNumber || null,
        status: t.status,
        checkedInAt: t.checkedInAt || null,
        lastEntryAt: t.lastEntryAt || null,
        reentryCount: t.reentryCount || 0,
        qrCodeHash: t.qrCodeHash,
        qrSeed: t.qrSeed,
        isGroupTicket: !!t.isGroupTicket,
        groupSize: t.groupSize || 1,
        seatIndex: t.seatIndex || 1,
        claimedAt: t.claimedAt || null,
      })),
    };
  }

  async syncOfflineScans(
    eventId: string,
    scans: Array<{
      idempotencyKey?: string;
      ticketId: string;
      scannedAt: string;
      identityConfirmed?: boolean;
    }>,
    ctx: ScannerContext,
  ) {
    if (!ctx.tenantId) throw new ForbiddenException('A gate scanner must belong to an organization');
    const event = await this.eventModel.findOne({ _id: eventId, tenantId: ctx.tenantId }).exec();
    if (!event) throw new NotFoundException('Event not found');

    const results: Array<{
      idempotencyKey?: string;
      ticketId: string;
      outcome: 'admitted' | 'reentry' | 'already_synced' | 'conflict' | 'rejected';
      ticketNumber?: string;
      attendeeName?: string;
      message: string;
    }> = [];

    for (const scan of scans || []) {
      const ticket = await this.ticketModel
        .findOne({ _id: scan.ticketId, eventId, tenantId: ctx.tenantId })
        .exec();

      if (!ticket) {
        results.push({
          idempotencyKey: scan.idempotencyKey,
          ticketId: scan.ticketId,
          outcome: 'rejected',
          message: 'Ticket not found for this event.',
        });
        continue;
      }
      if (ticket.status === TicketStatus.CANCELLED) {
        results.push({
          idempotencyKey: scan.idempotencyKey,
          ticketId: scan.ticketId,
          ticketNumber: ticket.ticketNumber,
          attendeeName: ticket.attendeeName,
          outcome: 'rejected',
          message: 'Ticket was cancelled.',
        });
        continue;
      }

      const parsedDate = scan.scannedAt ? new Date(scan.scannedAt) : new Date();
      const scanTime =
        Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() > Date.now() + 60_000
          ? new Date()
          : parsedDate;

      if (ticket.status === TicketStatus.ISSUED) {
        const res = await this.admitIssuedTicket(ticket, ctx.userId, scanTime);
        results.push({
          idempotencyKey: scan.idempotencyKey,
          ticketId: scan.ticketId,
          ticketNumber: ticket.ticketNumber,
          attendeeName: ticket.attendeeName,
          outcome: res.valid ? 'admitted' : 'conflict',
          message: res.message,
        });
        continue;
      }

      // Already checked in: distinguish same-scan idempotent replay vs conflict/re-entry.
      if (
        ticket.checkedInAt &&
        Math.abs(new Date(ticket.checkedInAt).getTime() - scanTime.getTime()) < 5_000
      ) {
        results.push({
          idempotencyKey: scan.idempotencyKey,
          ticketId: scan.ticketId,
          ticketNumber: ticket.ticketNumber,
          attendeeName: ticket.attendeeName,
          outcome: 'already_synced',
          message: 'Already synced.',
        });
        continue;
      }

      if ((event as any).reentryEnabled) {
        const reentryRes = await this.handleReentry(ticket, event, ctx.userId, scanTime);
        results.push({
          idempotencyKey: scan.idempotencyKey,
          ticketId: scan.ticketId,
          ticketNumber: ticket.ticketNumber,
          attendeeName: ticket.attendeeName,
          outcome: reentryRes.valid ? 'reentry' : 'conflict',
          message: reentryRes.message,
        });
        continue;
      }

      results.push({
        idempotencyKey: scan.idempotencyKey,
        ticketId: scan.ticketId,
        ticketNumber: ticket.ticketNumber,
        attendeeName: ticket.attendeeName,
        outcome: 'conflict',
        message: `Already checked in at ${
          ticket.checkedInAt ? new Date(ticket.checkedInAt).toLocaleTimeString() : 'earlier'
        }.`,
      });
    }

    return {
      synced: results.length,
      admitted: results.filter((r) => r.outcome === 'admitted' || r.outcome === 'reentry').length,
      conflicts: results.filter((r) => r.outcome === 'conflict').length,
      rejected: results.filter((r) => r.outcome === 'rejected').length,
      results,
    };
  }

  async getTicketsForEvent(eventId: string, tenantId: string) {
    const event = await this.eventModel.findOne({ _id: eventId, tenantId });
    if (!event) throw new NotFoundException('Event not found');
    return this.ticketModel
      .find({ eventId, tenantId })
      .populate('tierId')
      .sort({ createdAt: -1 })
      .exec();
  }

  async getTicketByNumber(ticketNumber: string, tenantId: string) {
    const ticket = await this.ticketModel
      .findOne({ tenantId, ticketNumber: new RegExp(`^${ticketNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })
      .populate('eventId')
      .populate('tierId')
      .exec();
    if (!ticket) throw new NotFoundException(`Ticket '${ticketNumber}' not found`);
    return ticket;
  }

  // ---------------------------------------------------------------------------
  // Ticket documents
  // ---------------------------------------------------------------------------

  private async assertTicketAccess(ticket: TicketDocument, ctx: AccessContext) {
    if (ctx.role === 'SUPER_ADMIN') return;

    if (ctx.tenantId) {
      const event = await this.eventModel.findById(ticket.eventId);
      if (event && event.tenantId.toString() === ctx.tenantId.toString()) return;
    }

    if (ctx.passToken && ticket.passToken && ticket.passToken === ctx.passToken) {
      return;
    }

    if (ctx.walletToken) {
      const order = await this.orderModel.findById(ticket.orderId);
      if (order && order.walletToken === ctx.walletToken) return;
    }

    if (ctx.userId) {
      const order = await this.orderModel.findById(ticket.orderId);
      if (
        order &&
        (order.customerEmail === (ctx as any).email || ticket.attendeeEmail === (ctx as any).email)
      ) {
        return;
      }
    }

    throw new ForbiddenException('You do not have access to this ticket');
  }

  async downloadTicketPdf(ticketId: string, ctx: AccessContext): Promise<Buffer> {
    const ticket = await this.ticketModel
      .findById(ticketId)
      .populate('eventId')
      .populate('tierId')
      .populate('tenantId')
      .exec();
    if (!ticket) throw new NotFoundException('Ticket not found');
    await this.assertTicketAccess(ticket, ctx);

    const tier = ticket.tierId as any;
    const event = ticket.eventId as any;
    const tenant = ticket.tenantId as any;

    if (!tier || !tier.templateImageUrl) {
      throw new BadRequestException(
        'This ticket tier does not use a custom PDF template. Use the wallet QR code instead.',
      );
    }

    const adminBase = publicAdminUrl();
    const qrCodeUrl = `${adminBase}/admin/verify/${ticket.qrCodeHash}`;

    const ticketImageBuffer = await this.ticketGeneratorService.generateTicketImage({
      templateImageUrl: tier.templateImageUrl,
      attendeeName: ticket.attendeeName || 'Guest',
      ticketNumber: ticket.ticketNumber,
      qrCodeHash: qrCodeUrl,
    });

    return this.ticketGeneratorService.generateTicketPdf({
      ticketImageBuffer,
      attendeeName: ticket.attendeeName || 'Guest',
      eventName: event.title || 'Event Ticket',
      eventDate: event.startDate ? new Date(event.startDate).toLocaleString() : '',
      eventLocation: event.location || '',
      ticketNumber: ticket.ticketNumber,
      tierName: tier.name || 'Standard',
    });
  }

  // ---------------------------------------------------------------------------
  // Transfer / claim
  // ---------------------------------------------------------------------------

  async transferTicket(
    ticketId: string,
    ctx: AccessContext,
    newAttendeeName: string,
    newAttendeeEmail: string,
  ) {
    const ticket = await this.ticketModel.findById(ticketId);
    if (!ticket) throw new NotFoundException('Ticket not found');
    await this.assertTicketAccess(ticket, ctx);

    const event = await this.eventModel.findById(ticket.eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (!event.resaleEnabled) {
      throw new ForbiddenException('Transfers are disabled for this event');
    }
    if (!ticket.isResaleable) {
      throw new BadRequestException('This ticket cannot be transferred');
    }
    if (ticket.status !== TicketStatus.ISSUED) {
      throw new BadRequestException('Only unused tickets can be transferred');
    }
    if (new Date(event.startDate).getTime() < Date.now() + 60 * 60 * 1000) {
      throw new BadRequestException('Transfers close one hour before the event starts');
    }
    if (!newAttendeeName?.trim() || !newAttendeeEmail?.includes('@')) {
      throw new BadRequestException('A valid attendee name and email are required');
    }
    if (
      (ticket.attendeeEmail || '').toLowerCase() === newAttendeeEmail.toLowerCase().trim()
    ) {
      throw new BadRequestException('This ticket already belongs to that attendee');
    }

    const previousHash = ticket.qrCodeHash;
    const newQrCodeHash = crypto
      .createHash('sha256')
      .update(`${ticket.orderId}-${ticket.ticketNumber}-${Date.now()}-${Math.random()}-TRANSFERRED`)
      .digest('hex');

    ticket.qrCodeHash = newQrCodeHash;
    ticket.qrSeed = generateQrSeed();
    ticket.passToken = generatePassToken();
    ticket.attendeeName = newAttendeeName.trim();
    ticket.attendeeEmail = newAttendeeEmail.toLowerCase().trim();
    ticket.claimedAt = new Date();
    ticket.transferCount = (ticket.transferCount || 0) + 1;
    ticket.lastTransferredAt = new Date();
    ticket.emailSent = false;
    await ticket.save();

    try {
      await this.redisService.del(`ticket:scan:${previousHash}`);
    } catch {
      /* ignore */
    }

    const order = await this.orderModel.findById(ticket.orderId);
    const tenant = order ? await this.tenantModel.findById(order.tenantId) : null;
    const isBuyer =
      order && order.customerEmail.toLowerCase() === ticket.attendeeEmail.toLowerCase();
    const walletUrl = order
      ? isBuyer
        ? publicFrontendUrl(`/my-tickets?token=${order.walletToken}`)
        : publicFrontendUrl(`/my-tickets?pass=${ticket.passToken}`)
      : '';

    await this.sendTicketEmail(ticket, event, tenant, walletUrl);

    return {
      success: true,
      ticketNumber: ticket.ticketNumber,
      attendeeName: ticket.attendeeName,
      attendeeEmail: ticket.attendeeEmail,
      transferCount: ticket.transferCount,
      message:
        'Ticket transferred. The previous QR code is now void and the new attendee has been emailed a fresh pass.',
    };
  }

  async claimGroupTicket(
    ticketIdOrToken: string,
    ctx: AccessContext,
    attendeeName: string,
    attendeeEmail: string,
  ) {
    const ticket = ctx.passToken
      ? await this.ticketModel.findOne({ passToken: ctx.passToken })
      : await this.ticketModel.findById(ticketIdOrToken);
    if (!ticket) throw new NotFoundException('Ticket not found');
    await this.assertTicketAccess(ticket, ctx);

    if (ticket.status !== TicketStatus.ISSUED) {
      throw new BadRequestException('Only unused tickets can be claimed');
    }
    if (ticket.claimedAt) {
      throw new BadRequestException('This pass has already been claimed. Use Transfer to reassign it.');
    }
    const cleanName = String(attendeeName || '').trim();
    const cleanEmail = String(attendeeEmail || '').toLowerCase().trim();
    if (cleanName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      throw new BadRequestException('A valid attendee name and email are required');
    }

    ticket.attendeeName = cleanName;
    ticket.attendeeEmail = cleanEmail;
    ticket.originalAttendeeEmail = ticket.originalAttendeeEmail || cleanEmail;
    ticket.claimedById = ctx.userId;
    ticket.claimedAt = new Date();
    ticket.qrSeed = generateQrSeed();
    if (!ticket.passToken) ticket.passToken = generatePassToken();
    ticket.emailSent = false;
    await ticket.save();

    const event = await this.eventModel.findById(ticket.eventId);
    const order = await this.orderModel.findById(ticket.orderId);
    const tenant = order ? await this.tenantModel.findById(order.tenantId) : null;
    if (event) {
      const isBuyer = order && order.customerEmail.toLowerCase() === cleanEmail;
      const targetUrl = isBuyer && order?.walletToken
        ? publicFrontendUrl(`/my-tickets?token=${order.walletToken}`)
        : publicFrontendUrl(`/my-tickets?pass=${ticket.passToken}`);
      await this.sendTicketEmail(ticket, event, tenant, targetUrl);
    }

    return {
      success: true,
      id: ticket._id.toString(),
      ticketNumber: ticket.ticketNumber,
      attendeeName: ticket.attendeeName,
      attendeeEmail: ticket.attendeeEmail,
      claimedAt: ticket.claimedAt,
      passToken: ticket.passToken,
    };
  }

  // ---------------------------------------------------------------------------
  // Email delivery
  // ---------------------------------------------------------------------------

  private async sendTicketEmail(
    ticket: TicketDocument,
    event: EventDocument,
    tenant: TenantDocument | null,
    walletUrl: string,
  ) {
    if (!ticket.attendeeEmail) return;
    const tier = await this.ticketTierModel.findById(ticket.tierId);
    const adminBase = publicAdminUrl();
    const qrCodeUrl = `${adminBase}/admin/verify/${ticket.qrCodeHash}`;
    const qrCodeDelivery = (event as any).qrCodeDelivery || 'STAMP_ON_TICKET';

    let ticketImageBuffer: Buffer | undefined;
    let ticketPdfBuffer: Buffer | undefined;
    let customImageUrl = tier?.templateImageUrl || '';

    if (customImageUrl && qrCodeDelivery === 'STAMP_ON_TICKET') {
      try {
        ticketImageBuffer = await this.ticketGeneratorService.generateTicketImage({
          templateImageUrl: customImageUrl,
          attendeeName: ticket.attendeeName || 'Guest',
          ticketNumber: ticket.ticketNumber,
          qrCodeHash: qrCodeUrl,
        });
        ticketPdfBuffer = await this.ticketGeneratorService.generateTicketPdf({
          ticketImageBuffer,
          attendeeName: ticket.attendeeName || 'Guest',
          eventName: event.title,
          eventDate: new Date(event.startDate).toLocaleString(),
          eventLocation: event.location,
          ticketNumber: ticket.ticketNumber,
          tierName: tier?.name || 'Standard',
        });
        customImageUrl = '';
      } catch {
        /* fall back to plain QR email */
      }
    }

    try {
      await this.resendService.sendTicketEmail({
        toEmail: ticket.attendeeEmail,
        customerName: ticket.attendeeName || 'Guest',
        eventName: event.title,
        eventDate: new Date(event.startDate).toLocaleString(),
        eventLocation: event.location,
        ticketNumber: ticket.ticketNumber,
        tierName: tier?.name || 'Standard',
        qrCodeHash: qrCodeUrl,
        ticketImageUrl: customImageUrl,
        ticketImageBuffer,
        ticketPdfBuffer,
        qrCodeDelivery,
        walletUrl,
      });
      ticket.emailSent = true;
    } catch {
      ticket.emailSent = false;
    }
    await ticket.save();
  }

  async resendTicketEmail(ticketId: string, tenantId: string, newEmail?: string) {
    const ticket = await this.ticketModel.findById(ticketId).populate('eventId').exec();
    if (!ticket) throw new NotFoundException('Ticket not found');

    const event = ticket.eventId as any as EventDocument;
    if (!event || event.tenantId.toString() !== tenantId.toString()) {
      throw new ForbiddenException('This ticket does not belong to your organization');
    }
    if (newEmail) {
      if (!newEmail.includes('@')) throw new BadRequestException('A valid email is required');
      ticket.attendeeEmail = newEmail.toLowerCase().trim();
    }
    if (!ticket.attendeeEmail) {
      throw new BadRequestException('This ticket has no attendee email');
    }

    const tenant = await this.tenantModel.findById(tenantId);
    const order = await this.orderModel.findById(ticket.orderId);
    const walletUrl = order
      ? publicFrontendUrl(`/my-tickets?token=${order.walletToken}`)
      : '';

    await this.sendTicketEmail(ticket, event, tenant, walletUrl);
    if (!ticket.emailSent) {
      throw new BadRequestException('The email provider rejected the message. Please retry.');
    }
    return { success: true, sentTo: ticket.attendeeEmail };
  }

  // ---------------------------------------------------------------------------
  // Tier changes (organizer)
  // ---------------------------------------------------------------------------

  private generateTicketNumber(
    tierName: string,
    ticketIndex: number,
    departmentCode: string | undefined,
    event: EventDocument,
  ): string {
    const prefix = tierName.toUpperCase().includes('VIP')
      ? tierName.toUpperCase().includes('VVIP')
        ? 'VV'
        : 'V'
      : tierName.toUpperCase().includes('TABLE')
        ? 'TBL'
        : 'R';
    const slug = (event.slug || 'TIX').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const eventCode = `${(slug + 'XXX').slice(0, 4)}${event._id.toString().slice(-3).toUpperCase()}`;
    const index = ticketIndex < 10 ? `0${ticketIndex}` : `${ticketIndex}`;
    const dept = (departmentCode || 'GEN').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    return `${prefix}/${eventCode}/T${index}/${dept || 'GEN'}`;
  }

  async changeTicketTier(
    ticketId: string,
    newTierId: string,
    tenantId: string,
    adminUserId: string,
  ) {
    const ticket = await this.ticketModel.findById(ticketId);
    if (!ticket) throw new NotFoundException('Ticket not found');
    if (ticket.status !== TicketStatus.ISSUED) {
      throw new BadRequestException('Only unused tickets can be moved between tiers');
    }

    const event = await this.eventModel.findById(ticket.eventId);
    if (!event || event.tenantId.toString() !== tenantId.toString()) {
      throw new ForbiddenException('This ticket does not belong to your organization');
    }
    if (ticket.tierId.toString() === newTierId) {
      throw new BadRequestException('This ticket is already in that tier');
    }

    const [oldTier, newTier] = await Promise.all([
      this.ticketTierModel.findById(ticket.tierId),
      this.ticketTierModel.findById(newTierId),
    ]);
    if (!newTier) throw new NotFoundException('New ticket tier not found');
    if (newTier.eventId.toString() !== event._id.toString()) {
      throw new BadRequestException('The new tier belongs to a different event');
    }

    // Atomically claim a seat in the new tier.
    const claimed = await this.ticketTierModel.findOneAndUpdate(
      {
        _id: newTierId,
        isActive: true,
        $expr: {
          $lte: [
            { $add: ['$soldCount', { $ifNull: ['$reservedCount', 0] }, 1] },
            '$capacity',
          ],
        },
      },
      { $inc: { soldCount: 1 } },
      { new: true },
    );
    if (!claimed) throw new BadRequestException('The destination tier is sold out');

    if (oldTier) {
      await this.ticketTierModel.updateOne(
        { _id: oldTier._id, soldCount: { $gt: 0 } },
        { $inc: { soldCount: -1 } },
      );
    }

    const order = await this.orderModel.findById(ticket.orderId);
    if (order) {
      const oldItem = order.items.find((i) => i.tierId.toString() === ticket.tierId.toString());
      const newItem = order.items.find((i) => i.tierId.toString() === newTierId);

      if (oldItem) {
        if (oldItem.quantity <= 1) {
          order.items = order.items.filter(
            (i) => i.tierId.toString() !== ticket.tierId.toString(),
          ) as any;
        } else {
          oldItem.quantity -= 1;
          oldItem.subtotal = oldItem.unitPrice * oldItem.quantity;
        }
      }

      if (newItem) {
        newItem.quantity += 1;
        newItem.subtotal = newItem.unitPrice * newItem.quantity;
      } else {
        order.items.push({
          tierId: newTier._id.toString(),
          tierName: newTier.name,
          unitPrice: Number(newTier.price),
          quantity: 1,
          subtotal: Number(newTier.price),
          markupAmount: 0,
          reservedUnits: 1,
          attendees: [
            {
              name: ticket.attendeeName || order.customerName,
              email: ticket.attendeeEmail || order.customerEmail,
              departmentCode: ticket.departmentCode,
            },
          ],
        } as any);
      }

      const newTotal = order.items.reduce((sum, item) => sum + item.subtotal, 0);
      order.totalAmount = Math.max(0, Math.round(newTotal * 100) / 100);
      order.amountRemaining = Math.max(
        0,
        Math.round((order.totalAmount - (order.amountPaid || 0)) * 100) / 100,
      );
      if (order.amountRemaining > 0) order.status = OrderStatus.PARTIALLY_PAID;
      order.updatedBy = adminUserId;
      await order.save();
    }

    const previousHash = ticket.qrCodeHash;
    ticket.tierId = newTierId;
    ticket.ticketNumber = this.generateTicketNumber(
      newTier.name,
      claimed.soldCount,
      ticket.departmentCode,
      event,
    );
    ticket.qrCodeHash = crypto
      .createHash('sha256')
      .update(`${ticket.orderId}-${ticket.ticketNumber}-${Date.now()}-${Math.random()}-TIER_CHANGED`)
      .digest('hex');
    ticket.emailSent = false;
    await ticket.save();

    try {
      await this.redisService.del(`ticket:scan:${previousHash}`);
    } catch {
      /* ignore */
    }

    const tenant = await this.tenantModel.findById(tenantId);
    const walletUrl = order
      ? publicFrontendUrl(`/my-tickets?token=${order.walletToken}`)
      : '';
    await this.sendTicketEmail(ticket, event, tenant, walletUrl);

    return {
      success: true,
      ticket,
      orderStatus: order?.status,
      priceDifference: Number(newTier.price) - Number(oldTier?.price || 0),
    };
  }

  // ---------------------------------------------------------------------------
  // Verified resale marketplace
  // ---------------------------------------------------------------------------

  private priceCap(event: EventDocument, tier: TicketTierDocument | null): number {
    const face = Number(tier?.price || 0);
    const capPercent = event.resalePriceCapPercent ?? 100;
    return Math.round(face * (capPercent / 100) * 100) / 100;
  }

  async createResaleListing(ticketId: string, ctx: AccessContext, askingPrice: number) {
    const ticket = await this.ticketModel.findById(ticketId);
    if (!ticket) throw new NotFoundException('Ticket not found');
    await this.assertTicketAccess(ticket, ctx);

    const event = await this.eventModel.findById(ticket.eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (!event.resaleEnabled) throw new BadRequestException('Resale is disabled for this event');
    if (ticket.status !== TicketStatus.ISSUED) {
      throw new BadRequestException('Only unused tickets can be listed for resale');
    }
    if (new Date(event.startDate).getTime() < Date.now() + 60 * 60 * 1000) {
      throw new BadRequestException('Resale closes one hour before the event starts');
    }

    const existing = await this.resaleModel.findOne({
      ticketId: ticket._id,
      status: ResaleStatus.AVAILABLE,
    });
    if (existing) throw new BadRequestException('This ticket is already listed for resale');

    const tier = await this.ticketTierModel.findById(ticket.tierId);
    const cap = this.priceCap(event, tier);
    const price = Math.round(Number(askingPrice) * 100) / 100;
    if (!Number.isFinite(price) || price <= 0) {
      throw new BadRequestException('Enter a valid asking price');
    }
    if (price > cap) {
      throw new BadRequestException(
        `This event caps resale at ₦${cap.toLocaleString()} (${event.resalePriceCapPercent ?? 100}% of face value).`,
      );
    }

    const listing = await this.resaleModel.create({
      ticketId: ticket._id.toString(),
      eventId: ticket.eventId.toString(),
      sellerId: ctx.userId || ticket.currentOwnerId || ticket.orderId,
      askingPrice: price,
      status: ResaleStatus.AVAILABLE,
    });

    ticket.resaleListingId = listing._id.toString();
    await ticket.save();

    return {
      id: listing._id.toString(),
      askingPrice: price,
      cap,
      status: listing.status,
      message: 'Listed. Your original QR code stays valid until a buyer completes payment.',
    };
  }

  async cancelResaleListing(listingId: string, ctx: AccessContext) {
    const listing = await this.resaleModel.findById(listingId);
    if (!listing) throw new NotFoundException('Listing not found');
    const ticket = await this.ticketModel.findById(listing.ticketId);
    if (!ticket) throw new NotFoundException('Ticket not found');
    await this.assertTicketAccess(ticket, ctx);

    if (listing.status !== ResaleStatus.AVAILABLE) {
      throw new BadRequestException('This listing can no longer be cancelled');
    }
    listing.status = ResaleStatus.CANCELLED;
    await listing.save();
    ticket.resaleListingId = undefined;
    await ticket.save();
    return { success: true };
  }

  async getResaleListings(eventId: string) {
    const listings = await this.resaleModel
      .find({ eventId, status: ResaleStatus.AVAILABLE })
      .sort({ createdAt: 1 })
      .exec();

    const results: any[] = [];
    for (const listing of listings) {
      const ticket = await this.ticketModel.findById(listing.ticketId).populate('tierId').exec();
      if (!ticket || ticket.status !== TicketStatus.ISSUED) continue;
      results.push({
        id: listing._id.toString(),
        askingPrice: listing.askingPrice,
        tierName: (ticket.tierId as any)?.name || 'Standard',
        section: ticket.departmentCode || null,
        createdAt: (listing as any).createdAt,
      });
    }
    return results;
  }

  async getListingForPurchase(listingId: string) {
    const listing = await this.resaleModel.findById(listingId);
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.status !== ResaleStatus.AVAILABLE) {
      throw new BadRequestException('This ticket has already been sold');
    }
    const ticket = await this.ticketModel.findById(listing.ticketId).populate('tierId');
    if (!ticket || ticket.status !== TicketStatus.ISSUED) {
      throw new BadRequestException('This listing is no longer available');
    }
    const event = await this.eventModel.findById(listing.eventId);
    if (!event) throw new NotFoundException('Event not found');
    return { listing, ticket, event };
  }

  async initializeResaleCheckout(
    listingId: string,
    buyerName: string,
    buyerEmail: string,
    callbackUrl: string,
  ) {
    if (!buyerName?.trim() || !buyerEmail?.includes('@')) {
      throw new BadRequestException('Buyer name and email are required');
    }
    const { listing } = await this.getListingForPurchase(listingId);

    const reference = `RSL-${listing._id.toString()}-${Date.now().toString(36)}`;
    const resp = await this.paystackService.initializeTransaction({
      email: buyerEmail.toLowerCase().trim(),
      amountInKobo: Math.round(listing.askingPrice * 100),
      reference,
      callbackUrl,
      metadata: {
        type: 'RESALE',
        listingId: listing._id.toString(),
        buyerName: buyerName.trim(),
        buyerEmail: buyerEmail.toLowerCase().trim(),
      },
    });

    listing.paymentReference = reference;
    listing.paymentStatus = 'PENDING';
    listing.buyerName = buyerName.trim();
    listing.buyerEmail = buyerEmail.toLowerCase().trim();
    await listing.save();

    return {
      authorizationUrl: resp.authorization_url,
      reference,
      amount: listing.askingPrice,
      listingId: listing._id.toString(),
    };
  }

  async verifyResalePayment(reference: string) {
    const listing = await this.resaleModel.findOne({ paymentReference: reference });
    if (!listing) throw new NotFoundException('Resale checkout not found');
    if (listing.status === ResaleStatus.SOLD) {
      return { success: true, alreadyCompleted: true };
    }
    if (listing.paymentStatus === 'PAID') {
      const result = await this.completeResale(
        listing._id.toString(),
        listing.buyerName || 'Buyer',
        listing.buyerEmail || '',
      );
      return result;
    }

    const verification = await this.paystackService.verifyTransaction(reference);
    const paid = verification?.data?.status === 'success';
    const amount = Number(verification?.data?.amount || 0);
    if (!paid) {
      listing.paymentStatus = 'FAILED';
      await listing.save();
      throw new BadRequestException('Resale payment was not completed');
    }
    const isMockGateway = String(process.env.PAYSTACK_SECRET_KEY || '').startsWith('sk_test_mock');
    if (!isMockGateway && amount + 1 < Math.round(listing.askingPrice * 100)) {
      listing.paymentStatus = 'FAILED';
      await listing.save();
      throw new BadRequestException('The resale payment amount did not match the listing price');
    }

    listing.paymentStatus = 'PAID';
    await listing.save();

    const result = await this.completeResale(
      listing._id.toString(),
      listing.buyerName || 'Buyer',
      listing.buyerEmail || '',
    );
    return result;
  }

  async completeResale(listingId: string, buyerName: string, buyerEmail: string) {
    const { listing, ticket } = await this.getListingForPurchase(listingId);
    const event = await this.eventModel.findById(listing.eventId);
    if (!event) throw new NotFoundException('Event not found');

    const previousHash = ticket.qrCodeHash;
    ticket.attendeeName = buyerName;
    ticket.attendeeEmail = buyerEmail.toLowerCase();
    ticket.currentOwnerId = (listing as any).buyerId;
    ticket.qrCodeHash = crypto
      .createHash('sha256')
      .update(`${ticket.orderId}-${ticket.ticketNumber}-${Date.now()}-${Math.random()}-RESALE`)
      .digest('hex');
    ticket.qrSeed = generateQrSeed();
    ticket.passToken = generatePassToken();
    ticket.transferCount = (ticket.transferCount || 0) + 1;
    ticket.lastTransferredAt = new Date();
    ticket.resaleListingId = undefined;
    ticket.emailSent = false;
    await ticket.save();

    listing.status = ResaleStatus.SOLD;
    listing.soldAt = new Date();
    const sellerPayout = Math.round(listing.askingPrice * 0.9 * 100) / 100;
    listing.sellerPayout = sellerPayout;
    listing.platformFee = Math.round((listing.askingPrice - sellerPayout) * 100) / 100;
    await listing.save();

    try {
      await this.redisService.del(`ticket:scan:${previousHash}`);
    } catch {
      /* ignore */
    }

    const originalOrder = await this.orderModel.findById(ticket.orderId);
    const tenant = originalOrder
      ? await this.tenantModel.findById(originalOrder.tenantId)
      : null;

    // Give the buyer their own order + wallet. Without this the resale buyer
    // would only have an email and no private wallet to open the pass.
    const tier = await this.ticketTierModel.findById(ticket.tierId);
    const walletToken = crypto.randomBytes(24).toString('hex');
    const resaleOrder = await this.orderModel.create({
      tenantId: ticket.tenantId,
      eventId: ticket.eventId,
      orderNumber: `RSL-${Date.now().toString(36).toUpperCase()}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`,
      customerName: buyerName,
      customerEmail: buyerEmail.toLowerCase(),
      departmentCode: ticket.departmentCode,
      items: [
        {
          tierId: ticket.tierId,
          tierName: tier?.name || 'Resale ticket',
          unitPrice: listing.askingPrice,
          quantity: 1,
          subtotal: listing.askingPrice,
          markupAmount: 0,
          reservedUnits: 1,
          attendees: [
            {
              name: buyerName,
              email: buyerEmail,
              departmentCode: ticket.departmentCode,
            },
          ],
        },
      ],
      totalAmount: listing.askingPrice,
      platformFee: listing.platformFee,
      netToOrganizer: Math.max(0, listing.askingPrice - (listing.platformFee || 0)),
      currency: 'NGN',
      status: OrderStatus.PAID,
      paidAt: new Date(),
      paymentMethod: 'RESALE',
      walletToken,
      fulfillmentStatus: 'DONE',
      reservationState: 'NONE',
      channel: 'RESALE',
      amountPaid: listing.askingPrice,
      amountRemaining: 0,
      paymentReference: listing.paymentReference,
    });

    ticket.orderId = resaleOrder._id.toString();
    ticket.emailSent = false;
    await ticket.save();

    const frontend = publicFrontendUrl();
    const walletUrl = `${frontend}/my-tickets?token=${walletToken}`;
    await this.sendTicketEmail(ticket, event, tenant, walletUrl);

    return {
      success: true,
      ticketNumber: ticket.ticketNumber,
      sellerPayout,
      platformFee: listing.platformFee,
      walletToken,
      orderNumber: resaleOrder.orderNumber,
    };
  }
}
