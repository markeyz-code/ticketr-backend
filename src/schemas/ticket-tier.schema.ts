import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';
import { MarkupFeeType, MarkupStrategy } from './event.schema';

export type TicketTierDocument = TicketTier & Document;

@Schema({ timestamps: true })
export class TicketTier {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Event', required: true, index: true })
  eventId: string;

  @Prop({ required: true, trim: true })
  name: string; // VIP, Regular, Early Bird, Student Tier

  @Prop({ default: '' })
  description: string;

  @Prop({ required: true, min: 0 })
  price: number; // In base currency units e.g., 5000 NGN

  @Prop({ required: true, min: 1 })
  capacity: number;

  @Prop({ default: 0, min: 0 })
  soldCount: number;

  /**
   * Units held by checkout sessions that have not been paid yet.
   * capacity - soldCount - reservedCount is the honest "available now" number.
   */
  @Prop({ default: 0, min: 0 })
  reservedCount: number;

  @Prop()
  salesStartAt?: Date;

  @Prop()
  salesEndAt?: Date;

  @Prop()
  templateImageUrl?: string;

  @Prop({ default: 5, min: 1 })
  maxPerPurchase: number;

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ default: 0 })
  markupFee: number;

  @Prop({ type: String, enum: MarkupFeeType, default: MarkupFeeType.FLAT })
  markupFeeType: MarkupFeeType;

  @Prop({ type: String, enum: MarkupStrategy, default: MarkupStrategy.ADD_TO_FEE })
  markupStrategy: MarkupStrategy;

  @Prop({ default: false })
  isCoupleTicket: boolean;

  /** Number of individual passes/tickets generated per purchased unit (1=Single, 2=Couple, 5=Group of 5, etc.). */
  @Prop({ min: 1 })
  passesPerUnit?: number;
}

export const TicketTierSchema = SchemaFactory.createForClass(TicketTier);
