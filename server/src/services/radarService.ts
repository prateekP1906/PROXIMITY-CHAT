import { Server } from 'socket.io';
import {
  getCompassOrder,
  getNeighborCompassLabels,
  getNeighborhood,
} from '../geo/h3Service';
import { IProximityStore } from '../store/types';
import {
  ClientToServerEvents,
  NeighborCell,
  RadarUpdatePayload,
  ServerToClientEvents,
  UserSession,
} from '../types';

export type TypedIO = Server<ClientToServerEvents, ServerToClientEvents>;

export class RadarService {
  constructor(
    private readonly store: IProximityStore,
    private readonly io: TypedIO
  ) {}

  private buildPayloadFromCounts(
    user: UserSession,
    counts: Map<string, number>,
    neighborhoodCache?: Map<string, string[]>
  ): RadarUpdatePayload | null {
    if (!user.physicalCell || !user.activeCell) {
      return null;
    }

    const neighborhood =
      neighborhoodCache?.get(user.physicalCell) ?? getNeighborhood(user.physicalCell);
    const compassLabels = getNeighborCompassLabels(user.physicalCell);
    const activeNeighbors: NeighborCell[] = [];

    for (const cellId of neighborhood) {
      if (cellId === user.activeCell) continue;

      const count = counts.get(cellId) ?? 0;
      const isPhysical = cellId === user.physicalCell;

      // Always keep the user's physical cell tappable when edge-locked away from it,
      // even if nobody else is currently inside it.
      if (count <= 0 && !isPhysical) continue;

      const label = isPhysical ? 'Your Zone' : (compassLabels.get(cellId) ?? 'North');
      activeNeighbors.push({
        cellId,
        label,
        count,
        isPhysical,
      });
    }

    activeNeighbors.sort((a, b) => getCompassOrder(a.label) - getCompassOrder(b.label));

    return {
      currentCell: user.activeCell,
      physicalCell: user.physicalCell,
      isEdgeLocked: user.isEdgeLocked,
      currentCount: counts.get(user.activeCell) ?? 0,
      activeNeighbors,
    };
  }

  async buildRadarPayload(user: UserSession): Promise<RadarUpdatePayload | null> {
    if (!user.physicalCell || !user.activeCell) {
      return null;
    }

    const neighborhood = getNeighborhood(user.physicalCell);
    const cellsToQuery = neighborhood.includes(user.activeCell)
      ? neighborhood
      : [...neighborhood, user.activeCell];

    const counts = await this.store.getCellCounts(cellsToQuery);
    return this.buildPayloadFromCounts(user, counts);
  }

  async emitRadarToUser(user: UserSession): Promise<void> {
    const payload = await this.buildRadarPayload(user);
    if (!payload) return;
    this.io.to(user.socketId).emit('radar:update', payload);
  }

  /**
   * Recomputes and emits personalized radar updates to every user whose
   * gridDisk(physicalCell, 1) intersects `changedCells`.
   * Batches all needed SCARD counts across all observers into ONE pipelined call.
   */
  async broadcastRadarForCells(changedCells: Iterable<string>): Promise<void> {
    const observerCells = new Set<string>();
    for (const cellId of changedCells) {
      for (const neighbor of getNeighborhood(cellId)) {
        observerCells.add(neighbor);
      }
    }

    if (observerCells.size === 0) return;

    const observers = await this.store.getUsersWithPhysicalCellIn(Array.from(observerCells));
    if (observers.length === 0) return;

    const neighborhoodCache = new Map<string, string[]>();
    const allCellsToCount = new Set<string>();

    for (const user of observers) {
      if (!user.physicalCell || !user.activeCell) continue;
      let neighborhood = neighborhoodCache.get(user.physicalCell);
      if (!neighborhood) {
        neighborhood = getNeighborhood(user.physicalCell);
        neighborhoodCache.set(user.physicalCell, neighborhood);
      }
      for (const cellId of neighborhood) {
        allCellsToCount.add(cellId);
      }
      allCellsToCount.add(user.activeCell);
    }

    const counts = await this.store.getCellCounts(Array.from(allCellsToCount));

    for (const user of observers) {
      const payload = this.buildPayloadFromCounts(user, counts, neighborhoodCache);
      if (payload) {
        this.io.to(user.socketId).emit('radar:update', payload);
      }
    }
  }
}
