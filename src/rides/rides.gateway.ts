import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';

interface RideOfferPayload {
  rideId: string;
  attempt: number;
  pickupLat: number;
  pickupLng: number;
  distanceKm: number;
  expiresInMs: number;
}

interface RideAssignedPayload {
  rideId: string;
  driverId: string;
}

interface RideExpiredPayload {
  rideId: string;
  attempt: number;
  reason: 'RETRY' | 'TIMEOUT' | 'NO_DRIVERS_AVAILABLE';
}

const driverRoom = (driverId: string) => `driver:${driverId}`;
const riderRoom = (riderId: string) => `rider:${riderId}`;

/**
 * Real-time push layer on top of the REST API. Purely a notification
 * convenience for demo/UX purposes — the concurrency guarantee lives entirely
 * in AcceptRideService's Lua CAS, independent of this transport. A client that
 * never connects here can still discover offers via GET /rides/:id/offers and
 * accept over REST.
 */
@WebSocketGateway({ namespace: 'drivers', cors: { origin: '*' } })
export class RidesGateway implements OnGatewayConnection {
  private readonly logger = new Logger(RidesGateway.name);

  @WebSocketServer()
  server: Server;

  handleConnection(client: Socket) {
    this.logger.debug(`socket connected: ${client.id}`);
  }

  @SubscribeMessage('driver:join')
  handleDriverJoin(
    @MessageBody() data: { driverId: string },
    @ConnectedSocket() client: Socket,
  ) {
    void client.join(driverRoom(data.driverId));
    return { joined: driverRoom(data.driverId) };
  }

  @SubscribeMessage('rider:join')
  handleRiderJoin(
    @MessageBody() data: { riderId: string },
    @ConnectedSocket() client: Socket,
  ) {
    void client.join(riderRoom(data.riderId));
    return { joined: riderRoom(data.riderId) };
  }

  emitOfferToDriver(driverId: string, payload: RideOfferPayload) {
    this.server?.to(driverRoom(driverId)).emit('ride:offer', payload);
  }

  emitAssigned(
    driverIds: string[],
    riderId: string,
    payload: RideAssignedPayload,
  ) {
    for (const driverId of driverIds) {
      this.server?.to(driverRoom(driverId)).emit('ride:assigned', payload);
    }
    this.server?.to(riderRoom(riderId)).emit('ride:assigned', payload);
  }

  emitExpired(driverIds: string[], payload: RideExpiredPayload) {
    for (const driverId of driverIds) {
      this.server?.to(driverRoom(driverId)).emit('ride:expired', payload);
    }
  }
}
