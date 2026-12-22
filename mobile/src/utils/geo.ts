import { SIM_STEP_METERS } from '../config';
import { Coords } from '../types';

export type CardinalDirection = 'N' | 'S' | 'E' | 'W';

const EARTH_RADIUS_METERS = 6_378_137;
const DEG_PER_RAD = 180 / Math.PI;
const RAD_PER_DEG = Math.PI / 180;

export function offsetCoords(
  coords: Coords,
  direction: CardinalDirection,
  meters = SIM_STEP_METERS
): Coords {
  const dLat = (meters / EARTH_RADIUS_METERS) * DEG_PER_RAD;
  const cosLat = Math.max(0.01, Math.cos(coords.lat * RAD_PER_DEG));
  const dLng = (meters / (EARTH_RADIUS_METERS * cosLat)) * DEG_PER_RAD;

  let nextLat = coords.lat;
  let nextLng = coords.lng;

  if (direction === 'N') nextLat += dLat;
  if (direction === 'S') nextLat -= dLat;
  if (direction === 'E') nextLng += dLng;
  if (direction === 'W') nextLng -= dLng;

  nextLat = Math.max(-89.99, Math.min(89.99, nextLat));
  if (nextLng > 180) nextLng -= 360;
  if (nextLng < -180) nextLng += 360;

  return {
    lat: nextLat,
    lng: nextLng,
    accuracy: 5,
  };
}

export function formatCoord(value: number): string {
  return value.toFixed(5);
}

export function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
