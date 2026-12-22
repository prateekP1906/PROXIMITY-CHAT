# Proximity Chat (Phase 3 — Redis & Cloud Ready)

Hyperlocal, anonymous mobile group chat for people within a ~40–50m radius using **H3 Resolution 10** cells, **Socket.io**, **Upstash Redis**, **Render**, and **Expo Go** (React Native + TypeScript).

## Project Structure

- `/server` — Node.js, TypeScript, Express, Socket.io, `h3-js`, `obscenity`, `ioredis` (`RedisStore` when `REDIS_URL` is set, automatic `InMemoryStore` fallback otherwise)
- `/mobile` — Expo Go SDK 58–compatible React Native app (TypeScript, `expo-location`, `expo-haptics`, `socket.io-client`)
- `render.yaml` — Render Blueprint for deploying `/server` on the free tier

---

## 1. Run Locally (`/server`)

```bash
cd server
npm install
npm run dev
```

Without `REDIS_URL`, the server falls back automatically to `InMemoryStore` on `http://0.0.0.0:3001`.

Verify health:

```bash
curl http://localhost:3001/health
```

Returns HTTP `200` with `{ status, store, redisStatus, h3Resolution, timestamp }`.

Typecheck, build, and run tests:

```bash
cd server
npm run typecheck
npm run build
npm run test:smoke   # Runs all checks against InMemoryStore
npm run test:redis   # Runs the same checks against REDIS_URL (skips cleanly if unset)
```

---

## 2. Test Live Upstash Redis (Optional Local Check)

1. Create a free Redis database at [Upstash](https://upstash.com/) and copy the `rediss://...` URL.
2. Copy `server/.env.example` to `server/.env` and set `REDIS_URL`.
3. Run:

```bash
cd server
npm run test:redis
```

`test:redis` uses an isolated temporary prefix (`prox:test:<timestamp>:`) and cleans up its keys when finished.

---

## 3. Deploy Backend to Render

1. Push this root `proximity-chat/` repository to GitHub.
2. In Render, choose **New + → Blueprint** and select the repo (`render.yaml` configures `rootDir: server`, `buildCommand: npm ci && npm run build`, `startCommand: npm start`, `healthCheckPath: /health`, and `plan: free`).
3. Set the **`REDIS_URL`** environment variable in Render to your Upstash `rediss://...` URL.
4. Once live, open `https://<your-service>.onrender.com/health` in your phone browser and confirm `"store": "redis"` and `"redisStatus": "ready"`.

---

## 4. Run the Mobile App (`/mobile`) in Expo Go

```bash
cd mobile
npm install
npx expo start
```

### Pointing to Render vs Local Wi-Fi
- **Cloud (Render)**: set `EXPO_PUBLIC_SERVER_URL=https://<your-service>.onrender.com` (in `mobile/.env` or inline when starting Expo):
  ```powershell
  $env:EXPO_PUBLIC_SERVER_URL="https://<your-service>.onrender.com"
  npx expo start
  ```
- **Local Wi-Fi dev**: leave `EXPO_PUBLIC_SERVER_URL` unset and update `DEFAULT_DEV_SERVER_URL` in [`mobile/src/config.ts`](mobile/src/config.ts) with your PC's Wi-Fi IPv4 address (`ipconfig`).

> `EntryScreen` fires a silent `/health` ping on mount to start waking Render's free tier while you pick a handle, and `ZoneChatScreen` shows a cold-start banner if connecting takes longer than 4 seconds.

---

## Testing Indoors (Two Devices or Simulator)

- **Demo Location fallback**: If GPS permission is denied or takes longer than **8 seconds**, tap **Use Demo Location** on the Entry Screen so both devices land in the same default H3 cell.
- **Built-in GPS Simulator**: Tap **Sim** in the header to step `N / S / E / W` (~55m/tap, bypassing GPS hysteresis).
- **Phase 2 Features**: Tap any other user's message to **Wave**, **Mute**, or **Report** (3 unique reports mute for 15 minutes in that zone). Mutual waves open an ephemeral 1-on-1 DM wiped immediately on leave or disconnect.
