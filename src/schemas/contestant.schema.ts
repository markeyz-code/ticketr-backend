import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type ContestantDocument = Contestant & Document;

export enum ContestantStatus {
  ACTIVE = 'ACTIVE',
  DISQUALIFIED = 'DISQUALIFIED',
}

@Schema({ timestamps: true })
export class Contestant {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true, index: true })
  tenantId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'VotingCampaign', required: true, index: true })
  campaignId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'VoteCategory', required: true, index: true })
  categoryId: string;

  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ required: true, trim: true, lowercase: true })
  slug: string;

  @Prop({ default: '' })
  imageUrl: string;

  @Prop({ default: '' })
  bio: string;

  @Prop({ default: '' })
  tagline: string;

  @Prop({ default: '' })
  department: string;

  @Prop({ default: '' })
  level: string;

  @Prop({ default: '' })
  socialHandle: string;

  @Prop({ type: String, enum: ContestantStatus, default: ContestantStatus.ACTIVE })
  status: ContestantStatus;

  @Prop({ default: 0 })
  voteCount: number;
}

export const ContestantSchema = SchemaFactory.createForClass(Contestant);
ContestantSchema.index({ categoryId: 1, slug: 1 }, { unique: true });
ContestantSchema.index({ campaignId: 1, categoryId: 1, createdAt: 1 });
