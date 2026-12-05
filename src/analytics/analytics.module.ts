import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { MongooseModule } from '@nestjs/mongoose';
import { AnalyticsService } from './analytics.service';
import { AnalyticsController } from './analytics.controller';
import { Order, OrderSchema } from '../schemas/order.schema';
import { Ticket, TicketSchema } from '../schemas/ticket.schema';
import { Event, EventSchema } from '../schemas/event.schema';
import { Tenant, TenantSchema } from '../schemas/tenant.schema';
import { TicketTier, TicketTierSchema } from '../schemas/ticket-tier.schema';
import { EventVisit, EventVisitSchema } from '../schemas/event-visit.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Ticket.name, schema: TicketSchema },
      { name: Event.name, schema: EventSchema },
      { name: Tenant.name, schema: TenantSchema },
      { name: TicketTier.name, schema: TicketTierSchema },
      { name: EventVisit.name, schema: EventVisitSchema },
    ]),
    AuditModule,
  ],
  controllers: [AnalyticsController],
  providers: [AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
