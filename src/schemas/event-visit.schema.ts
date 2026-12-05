import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type EventVisitDocument = EventVisit & Document;

@Schema({ timestamps: true })
export class EventVisit {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true, index: true })
  tenantId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Event', required: true, index: true })
  eventId: string;

  @Prop({ default: '', index: true })
  visitorKey: string;

  @Prop({ default: '' })
  page: string;

  @Prop({ default: '' })
  referrer: string;

  @Prop({ default: '' })
  userAgent: string;

  @Prop({ default: '' })
  ipHash: string;
}

export const EventVisitSchema = SchemaFactory.createForClass(EventVisit);
EventVisitSchema.index({ eventId: 1, createdAt: -1 });
EventVisitSchema.index({ tenantId: 1, createdAt: -1 });
EventVisitSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60 });
