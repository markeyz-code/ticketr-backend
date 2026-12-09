import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type TicketDocument = Ticket & Document;

export enum TicketStatus {
  ISSUED = 'ISSUED',
  CHECKED_IN = 'CHECKED_IN',
  CANCELLED = 'CANCELLED',
}

@Schema({ timestamps: true })
export class Ticket {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true, index: true })
  tenantId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Event', required: true, index: true })
  eventId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Order', required: true, index: true })
  orderId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'TicketTier', required: true })
  tierId: string;

  @Prop({ required: true, unique: true, index: true })
  ticketNumber: string; // Formatted ticket code e.g. V/T01/EDM, R/T10/TVESA, VV/T02/ULSESA

  @Prop()
  departmentCode?: string;

  @Prop({ type: Map, of: String })
  customData?: Map<string, string>;

  @Prop()
  attendeeName?: string; // Optional for group tickets until claimed

  @Prop({ lowercase: true })
  attendeeEmail?: string; // Optional for group tickets until claimed

  @Prop({ required: true, unique: true, index: true })
  qrCodeHash: string; // HMAC token encoded inside QR code image

  /** Per-ticket secret used to generate & offline-verify tq2 rotating QR codes. */
  @Prop()
  qrSeed?: string;

  /** Private bearer token for viewing/claiming just this single pass (without exposing full-order walletToken). */
  @Prop({ index: true, unique: true, sparse: true })
  passToken?: string;

  @Prop({ default: false })
  isGroupTicket: boolean;

  @Prop({ default: 1, min: 1 })
  groupSize?: number;

  @Prop({ default: 1, min: 1 })
  seatIndex?: number;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  claimedById?: string;

  @Prop()
  claimedAt?: Date;

  @Prop({ type: String, enum: TicketStatus, default: TicketStatus.ISSUED, index: true })
  status: TicketStatus;

  @Prop({ default: true })
  isResaleable: boolean;

  @Prop({ default: 0, min: 0 })
  transferCount: number;

  @Prop()
  lastTransferredAt?: Date;

  @Prop()
  originalAttendeeEmail?: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'ResaleListing' })
  resaleListingId?: string;

  @Prop({ default: 0, min: 0 })
  scanCount: number;

  @Prop({ default: 0, min: 0 })
  reentryCount: number;

  /** Last successful entry (first scan or an approved re-entry). */
  @Prop()
  lastEntryAt?: Date;

  @Prop({ default: false })
  isComplimentary: boolean;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', index: true })
  currentOwnerId?: string; // Tracks transfers/resales

  @Prop()
  checkedInAt?: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  checkedInBy?: string; // Scanner staff user ID

  @Prop({ default: false })
  emailSent: boolean;
}

export const TicketSchema = SchemaFactory.createForClass(Ticket);
