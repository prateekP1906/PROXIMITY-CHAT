import { cellToLatLng, gridDisk, isValidCell, latLngToCell } from 'h3-js';
import { CONFIG } from '../config';
import { CompassLabel } from '../types';

export const COMPASS_LABELS: readonly CompassLabel[] = [
  'North',
  'NE',
  'SE',
  'South',
  'SW',
  'NW',
] as const;

const TARGET_BEARINGS = [0, 60, 120, 180, 240, 300] as const;

export function isValidCoords(lat: unknown, lng: unknown, accuracy: unknown): boolean {
  return (
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    typeof lng === 'number' &&
    Number.isFinite(lng) &&
    lng >= -180 &&
    lng <= 180 &&
    typeof accuracy === 'number' &&
    Number.isFinite(accuracy) &&
    accuracy >= 0
  );
}

export function coordsToCell(lat: number, lng: number): string {
  return latLngToCell(lat, lng, CONFIG.H3_RESOLUTION);
}

export function getNeighborhood(cellId: string): string[] {
  return gridDisk(cellId, 1);
}

export function isCellInNeighborhood(physicalCell: string, targetCellId: string): boolean {
  if (!targetCellId || typeof targetCellId !== 'string' || !isValidCell(targetCellId)) {
    return false;
  }
  return getNeighborhood(physicalCell).includes(targetCellId);
}

function circularAngleDiff(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export function computeBearingDegrees(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  let dLng = toLng - fromLng;
  if (dLng > 180) dLng -= 360;
  if (dLng < -180) dLng += 360;

  const meanLatRad = ((fromLat + toLat) / 2) * (Math.PI / 180);
  const x = dLng * Math.cos(meanLatRad);
  const y = toLat - fromLat;

  return ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
}

/**
 * Assigns unique compass labels (North, NE, SE, South, SW, NW) to the neighbors
 * of `physicalCell` using each neighbor center's bearing relative to the center.
 * Using an optimal cyclic shift guarantees no duplicate labels regardless of
 * local H3 icosahedral orientation.
 */
export function getNeighborCompassLabels(physicalCell: string): Map<string, CompassLabel> {
  const [centerLat, centerLng] = cellToLatLng(physicalCell);
  const neighbors = getNeighborhood(physicalCell).filter((id) => id !== physicalCell);

  const withBearings = neighbors
    .map((cellId) => {
      const [lat, lng] = cellToLatLng(cellId);
      return {
        cellId,
        bearing: computeBearingDegrees(centerLat, centerLng, lat, lng),
      };
    })
    .sort((a, b) => a.bearing - b.bearing);

  const labelMap = new Map<string, CompassLabel>();

  if (withBearings.length === COMPASS_LABELS.length) {
    let bestShift = 0;
    let bestError = Number.POSITIVE_INFINITY;

    for (let shift = 0; shift < COMPASS_LABELS.length; shift++) {
      let totalError = 0;
      for (let i = 0; i < withBearings.length; i++) {
        const target = TARGET_BEARINGS[(i + shift) % COMPASS_LABELS.length];
        const diff = circularAngleDiff(withBearings[i].bearing, target);
        totalError += diff * diff;
      }
      if (totalError < bestError) {
        bestError = totalError;
        bestShift = shift;
      }
    }

    for (let i = 0; i < withBearings.length; i++) {
      const label = COMPASS_LABELS[(i + bestShift) % COMPASS_LABELS.length];
      labelMap.set(withBearings[i].cellId, label);
    }
    return labelMap;
  }

  // Fallback for rare 5-neighbor H3 pentagon cells.
  const used = new Set<number>();
  for (const item of withBearings) {
    let bestIdx = 0;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < COMPASS_LABELS.length; i++) {
      if (used.has(i)) continue;
      const diff = circularAngleDiff(item.bearing, TARGET_BEARINGS[i]);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    used.add(bestIdx);
    labelMap.set(item.cellId, COMPASS_LABELS[bestIdx]);
  }

  return labelMap;
}

export function getCompassOrder(label: CompassLabel | 'Your Zone'): number {
  if (label === 'Your Zone') return -1;
  return COMPASS_LABELS.indexOf(label);
}
