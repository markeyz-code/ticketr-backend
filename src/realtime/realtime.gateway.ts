import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { RealtimeService } from './realtime.service';

@WebSocketGateway({
  namespace: '/realtime',
  cors: { origin: true, credentials: true },
  transports: ['websocket', 'polling'],
})
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly realtimeService: RealtimeService,
  ) {}

  afterInit(server: Server) {
    this.realtimeService.setServer(server);
  }

  async handleConnection(client: Socket) {
    try {
      const raw =
        client.handshake.auth?.token ||
        String(client.handshake.headers?.authorization || '').replace(/^Bearer\s+/i, '');
      if (!raw) return client.disconnect(true);
      const payload: any = await this.jwtService.verifyAsync(raw);
      if (!payload?.tenantId || !['ORGANIZER', 'STAFF', 'SUPER_ADMIN'].includes(payload?.role)) {
        return client.disconnect(true);
      }
      client.data.tenantId = String(payload.tenantId);
      client.data.role = payload.role;
      client.data.userId = payload.sub;
      client.join(`tenant:${payload.tenantId}`);
      client.emit('connected', { tenantId: String(payload.tenantId), role: payload.role });
    } catch (err) {
      this.logger.warn(`Realtime connection rejected: ${(err as Error)?.message}`);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    client.data.tenantId = undefined;
  }
}
