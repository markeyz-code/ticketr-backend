import { Injectable } from '@nestjs/common';
import { Server } from 'socket.io';

@Injectable()
export class RealtimeService {
  private server: Server | null = null;

  setServer(server: Server) {
    this.server = server;
  }

  ticketCheckedIn(payload: {
    tenantId: string;
    eventId: string;
    ticketId: string;
    ticketNumber: string;
    attendeeName?: string;
    checkedInAt?: Date | string;
    reentry?: boolean;
    reentryCount?: number;
  }) {
    if (!this.server || !payload.tenantId) return;
    this.server.to(`tenant:${payload.tenantId}`).emit('ticket.checked_in', {
      ...payload,
      at: new Date().toISOString(),
    });
  }

  emitToTenant(tenantId: string, event: string, payload: any) {
    if (!this.server || !tenantId) return;
    this.server.to(`tenant:${tenantId}`).emit(event, payload);
  }
}
