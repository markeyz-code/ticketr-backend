import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { VotingController } from './voting.controller';
import { VotingService } from './voting.service';
import { VotingCampaign, VotingCampaignSchema } from '../schemas/voting-campaign.schema';
import { VoteCategory, VoteCategorySchema } from '../schemas/vote-category.schema';
import { Contestant, ContestantSchema } from '../schemas/contestant.schema';
import { VoteLedger, VoteLedgerSchema } from '../schemas/vote-ledger.schema';
import { VoteOtp, VoteOtpSchema } from '../schemas/vote-otp.schema';
import { Event, EventSchema } from '../schemas/event.schema';
import { Tenant, TenantSchema } from '../schemas/tenant.schema';
import { ResendModule } from '../resend/resend.module';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: VotingCampaign.name, schema: VotingCampaignSchema },
      { name: VoteCategory.name, schema: VoteCategorySchema },
      { name: Contestant.name, schema: ContestantSchema },
      { name: VoteLedger.name, schema: VoteLedgerSchema },
      { name: VoteOtp.name, schema: VoteOtpSchema },
      { name: Event.name, schema: EventSchema },
      { name: Tenant.name, schema: TenantSchema },
    ]),
    ResendModule,
    CloudinaryModule,
  ],
  controllers: [VotingController],
  providers: [VotingService],
  exports: [VotingService],
})
export class VotingModule {}
