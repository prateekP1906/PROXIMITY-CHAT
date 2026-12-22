/**
 * Single source of truth for connecting Expo Go on your phone to the backend.
 *
 * - Production / cloud (Render): set `EXPO_PUBLIC_SERVER_URL=https://<your-app>.onrender.com`
 *   in `mobile/.env` or inline when launching Expo.
 * - Local Wi-Fi dev: leave `EXPO_PUBLIC_SERVER_URL` unset to use `DEFAULT_DEV_SERVER_URL`.
 */
const DEFAULT_DEV_SERVER_URL = 'http://10.106.187.92:3001';
const rawEnvUrl = process.env.EXPO_PUBLIC_SERVER_URL?.trim();

export const SERVER_URL = (
  rawEnvUrl && rawEnvUrl.length > 0 ? rawEnvUrl : DEFAULT_DEV_SERVER_URL
).replace(/\/+$/, '');

export const COLD_START_BANNER_MS = 4_000;

/**
 * Fixed fallback coordinates so two devices using "Use Demo Location"
 * automatically land in the exact same H3 Resolution 10 cell.
 */
export const DEMO_COORDS = {
  lat: 37.7749,
  lng: -122.4194,
  accuracy: 5,
} as const;

export const GPS_TIMEOUT_MS = 8_000;
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const SIM_STEP_METERS = 55;
export const MAX_MESSAGE_LENGTH = 500;
export const CHAT_COOLDOWN_MS = 1_500;
export const DM_COOLDOWN_MS = 750;
export const TYPING_IDLE_MS = 3_000;
export const TYPING_THROTTLE_MS = 2_000;
export const TYPING_SAFETY_CLEAR_MS = 4_500;
export const MESSAGE_GROUP_WINDOW_MS = 2 * 60 * 1000;
export const ICEBREAKER_IDLE_MS = 15 * 60 * 1000;

export const ICEBREAKER_PROMPTS = [
  'Anyone else waiting around here?',
  "What's the vibe here today?",
  'Coffee or tea right now?',
] as const;
