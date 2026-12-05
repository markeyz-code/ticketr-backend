import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type EventDocument = Event & Document;

export enum EventStatus {
  DRAFT = 'DRAFT',
  PUBLISHED = 'PUBLISHED',
  CANCELLED = 'CANCELLED',
  COMPLETED = 'COMPLETED',
}

export enum EventVisibility {
  PUBLIC = 'PUBLIC',
  UNIVERSITY_ONLY = 'UNIVERSITY_ONLY',
  PRIVATE = 'PRIVATE',
}

export enum MarkupFeeType {
  FLAT = 'FLAT',
  PERCENTAGE = 'PERCENTAGE',
}

export enum MarkupStrategy {
  ADD_TO_FEE = 'ADD_TO_FEE',
  DEDUCT_FROM_FEE = 'DEDUCT_FROM_FEE',
}

export enum QrCodeDeliveryStrategy {
  STAMP_ON_TICKET = 'STAMP_ON_TICKET',
  STANDALONE = 'STANDALONE',
  NONE = 'NONE',
}

@Schema({ timestamps: true })
export class Event {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true, index: true })
  tenantId: string;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ required: true, trim: true, index: true })
  slug: string;

  @Prop({ required: true })
  description: string;

  @Prop()
  bannerUrl?: string;

  /** Organizer-controlled cover display: pixel height and crop/focal behaviour. */
  @Prop({ default: 520, min: 200, max: 1200 })
  coverHeight: number;

  @Prop({ type: String, enum: ['cover', 'contain'], default: 'cover' })
  coverFit: 'cover' | 'contain';

  @Prop({
    type: String,
    enum: ['center', 'top', 'bottom', 'left', 'right', 'top left', 'top right', 'bottom left', 'bottom right'],
    default: 'center',
  })
  coverPosition: string;

  @Prop({ type: [String], default: [] })
  carouselImages: string[];

  @Prop({ type: [String], default: [] })
  galleryImages: string[];

  @Prop({ required: true })
  location: string; // Physical address or Virtual Meeting URL

  @Prop({ default: false })
  isVirtual: boolean;

  @Prop({ required: true })
  startDate: Date;

  @Prop({ required: true })
  endDate: Date;

  @Prop()
  checkInStart?: Date;

  @Prop()
  checkInEnd?: Date;

  @Prop({ type: String, enum: EventStatus, default: EventStatus.PUBLISHED, index: true })
  status: EventStatus;

  @Prop({ type: String, enum: EventVisibility, default: EventVisibility.PUBLIC, index: true })
  visibility: EventVisibility;

  @Prop({ required: true, default: 0 })
  capacity: number; // For Waitlists and predictive models

  @Prop({ type: [String], default: [] })
  tags: string[];

  @Prop({
    type: [{
      code: { type: String, required: true },
      type: { type: String, enum: ['PERCENTAGE', 'FLAT'], default: 'PERCENTAGE' },
      value: { type: Number, required: true },
      maxUses: { type: Number, default: null },
      usedCount: { type: Number, default: 0 },
      expiresAt: { type: Date, default: null },
      isActive: { type: Boolean, default: true },
    }],
    default: [],
  })
  promoCodes: Array<{
    code: string;
    type: 'PERCENTAGE' | 'FLAT';
    value: number;
    maxUses?: number;
    usedCount?: number;
    expiresAt?: Date;
    isActive?: boolean;
  }>;

  @Prop({
    type: {
      requireDepartment: { type: Boolean, default: true },
      departmentLabel: { type: String, default: 'Department / Association Code' },
      departmentOptions: { type: [String], default: [] },
      customFields: [{
        name: { type: String, required: true },
        label: { type: String, required: true },
        type: {
          type: String,
          enum: ['text', 'textarea', 'select', 'radio', 'checkbox', 'number', 'email', 'tel', 'date'],
          default: 'text',
        },
        required: { type: Boolean, default: false },
        options: { type: [String], default: [] },
        placeholder: { type: String, default: '' },
        helpText: { type: String, default: '' }
      }]
    },
    default: {
      requireDepartment: true,
      departmentLabel: 'Department / Association Code',
      departmentOptions: [],
      customFields: []
    }
  })
  formSettings: {
    requireDepartment: boolean;
    departmentLabel: string;
    departmentOptions: string[];
    customFields: Array<{
      name: string;
      label: string;
      type: 'text' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'number' | 'email' | 'tel' | 'date';
      required: boolean;
      options: string[];
      placeholder?: string;
      helpText?: string;
    }>;
  };

  @Prop({ type: String, enum: QrCodeDeliveryStrategy, default: QrCodeDeliveryStrategy.STAMP_ON_TICKET })
  qrCodeDelivery: QrCodeDeliveryStrategy;

  @Prop({ default: true })
  resaleEnabled: boolean;

  /** Time-based re-entry: allow a checked-in ticket back after a cooldown. */
  @Prop({ default: false })
  reentryEnabled: boolean;

  /** Require gate staff to verify a physical ID before admitting. */
  @Prop({ default: false })
  requireIdAtGate: boolean;

  @Prop({ default: 'Government-issued photo ID' })
  identityLabel: string;

  @Prop({ default: 10, min: 1, max: 180 })
  reentryCooldownMinutes: number;

  @Prop({ default: 1, min: 1, max: 10 })
  reentryMax: number;

  /** Maximum resale price as a percentage of face value. 100 = never above face value. */
  @Prop({ default: 100, min: 0, max: 100 })
  resalePriceCapPercent: number;

  @Prop({ default: 'Tickets can be transferred once to a new attendee. Transfers are verified in-platform.' })
  transferPolicy: string;

  @Prop({ default: 'All sales are final. In-platform verified resale is available while the event is upcoming.' })
  refundPolicy: string;

  @Prop()
  venueMapUrl?: string;

  @Prop({ default: 0 })
  waitlistCount: number;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  createdBy: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  updatedBy?: string;
}

export const EventSchema = SchemaFactory.createForClass(Event);
EventSchema.index({ tenantId: 1, slug: 1 }, { unique: true });
