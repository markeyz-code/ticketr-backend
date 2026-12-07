import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type VoteCategoryDocument = VoteCategory & Document;

@Schema({ timestamps: true })
export class VoteCategory {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true, index: true })
  tenantId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'VotingCampaign', required: true, index: true })
  campaignId: string;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ trim: true, default: '' })
  description: string;

  @Prop({ default: 0 })
  order: number;

  @Prop({ default: true })
  isActive: boolean;
}

export const VoteCategorySchema = SchemaFactory.createForClass(VoteCategory);
VoteCategorySchema.index({ campaignId: 1, order: 1 });
