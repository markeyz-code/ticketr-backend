import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type VotingCampaignDocument = VotingCampaign & Document;

export enum VotingMode {
  FREE = 'FREE',
  PAID = 'PAID',
}

export enum VotingStatus {
  DRAFT = 'DRAFT',
  LIVE = 'LIVE',
  CLOSED = 'CLOSED',
  FINALISED = 'FINALISED',
}

@Schema({ timestamps: true })
export class VotingCampaign {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true, index: true })
  tenantId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Event', required: true, index: true })
  eventId: string;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ required: true, trim: true, lowercase: true })
  slug: string;

  @Prop({ trim: true, default: '' })
  description: string;

  @Prop({ default: '' })
  coverImageUrl: string;

  @Prop({ type: String, enum: VotingMode, default: VotingMode.FREE })
  mode: VotingMode;

  @Prop({ type: String, enum: VotingStatus, default: VotingStatus.DRAFT, index: true })
  status: VotingStatus;

  @Prop()
  opensAt?: Date;

  @Prop()
  closesAt?: Date;

  @Prop({ default: true })
  publicResults: boolean;

  @Prop({ default: true })
  requireEmailOtp: boolean;

  @Prop({ default: false })
  allowlistEnabled: boolean;

  @Prop({ type: [String], default: [] })
  allowlistHashes: string[];

  @Prop({ default: 1 })
  maxVotesPerVoter: number;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  createdBy?: string;
}

export const VotingCampaignSchema = SchemaFactory.createForClass(VotingCampaign);
VotingCampaignSchema.index({ tenantId: 1, slug: 1 }, { unique: true });
VotingCampaignSchema.index({ tenantId: 1, eventId: 1 }, { unique: true });
