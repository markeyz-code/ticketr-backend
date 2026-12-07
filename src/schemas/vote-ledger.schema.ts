import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type VoteLedgerDocument = VoteLedger & Document;

export enum VoteSource {
  FREE = 'FREE',
  PAID = 'PAID',
}

export enum VoteLedgerStatus {
  CREDITED = 'CREDITED',
  REVERSED = 'REVERSED',
}

@Schema({ timestamps: true })
export class VoteLedger {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true, index: true })
  tenantId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'VotingCampaign', required: true, index: true })
  campaignId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'VoteCategory', required: true, index: true })
  categoryId: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Contestant', required: true, index: true })
  contestantId: string;

  @Prop({ required: true })
  voterKey: string;

  @Prop({ default: 1 })
  quantity: number;

  @Prop({ type: String, enum: VoteSource, default: VoteSource.FREE })
  source: VoteSource;

  @Prop({ type: String, enum: VoteLedgerStatus, default: VoteLedgerStatus.CREDITED })
  status: VoteLedgerStatus;

  @Prop({ default: 0 })
  amountKobo: number;

  @Prop({ default: '' })
  paymentReference: string;

  @Prop({ required: true })
  idempotencyKey: string;
}

export const VoteLedgerSchema = SchemaFactory.createForClass(VoteLedger);
VoteLedgerSchema.index({ idempotencyKey: 1 }, { unique: true });
VoteLedgerSchema.index(
  { campaignId: 1, categoryId: 1, voterKey: 1, source: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: VoteLedgerStatus.CREDITED,
      source: VoteSource.FREE,
    },
  },
);
VoteLedgerSchema.index({ campaignId: 1, contestantId: 1, status: 1 });
