import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type VoteOtpDocument = VoteOtp & Document;

@Schema({ timestamps: true })
export class VoteOtp {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'VotingCampaign', required: true, index: true })
  campaignId: string;

  @Prop({ required: true, index: true })
  emailHash: string;

  @Prop({ required: true })
  codeHash: string;

  @Prop({ required: true })
  expiresAt: Date;

  @Prop()
  usedAt?: Date;

  @Prop({ default: 0 })
  attempts: number;
}

export const VoteOtpSchema = SchemaFactory.createForClass(VoteOtp);
VoteOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
VoteOtpSchema.index({ campaignId: 1, emailHash: 1, createdAt: -1 });
