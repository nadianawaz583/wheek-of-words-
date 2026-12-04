# Wheel of Words — Architecture, Deployment & Feature Checklist

## Architecture Overview

- **Frontend (Web & Installable PWA)**: React 19, TypeScript, Tailwind CSS v4 (`@custom-variant dark`), `vite-plugin-pwa`, Lucide icons.
- **Cloudflare Edge Deployment (`wrangler.jsonc` & `worker/`)**:
  - **Static Assets**: `dist/` served at edge with `not_found_handling: "single-page-application"` and `run_worker_first` for `/api/*`, `/uploads/*`, and `/ws`.
  - **Cloudflare Worker API (`worker/index.ts`)**: Pure Web-Standard fetch router with `nodejs_compat`.
  - **Cloudflare D1 Database (`DB`)**: Serverless SQLite managed via `migrations/0001_initial_schema.sql`.
  - **Cloudflare R2 Object Storage (`MEDIA_BUCKET`)**: Stores and streams uploaded photos, videos, voice notes, and documents via `/api/upload` and `/uploads/:key`.
  - **Cloudflare Durable Objects (`RealtimeHub`)**: WebSocket Hibernation server (`new_sqlite_classes`, free-plan compatible) powering real-time messaging, presence, live streams, notifications, and WebRTC signaling.
- **Node.js Preview Server**: Express 4 + Node.js (`server.ts`) + WebSocket (`ws`) + SQLite (`node:sqlite`) for local preview environments.
- **Cloud PostgreSQL / Supabase Migration**: Complete 29-table schema, RLS policies, indexes, and constraints in `supabase/migrations/001_initial_schema.sql`.
- **Native Mobile Companion**: Expo / React Native structure in `mobile/` sharing the exact REST/WebSocket contract.

## Deploying to Cloudflare Workers

### Option A: One-Command CLI Deploy (Automatic D1 & R2 Provisioning)
1. Authenticate Wrangler with your Cloudflare account:
   `npx wrangler login`
2. Build & deploy (Wrangler automatically provisions the `wheel-of-words-db` D1 database and `wheel-of-words-media` R2 bucket defined in `wrangler.jsonc`):
   `npm run deploy`
3. Apply the D1 database schema & public showcase seed:
   `npm run cf:migrate:remote`
4. Set production secrets (copy `.dev.vars.example` to `.dev.vars` for local testing):
   `npx wrangler secret put SESSION_SECRET`
   `npx wrangler secret put ADMIN_PASSCODE`

### Option B: Cloudflare Workers Builds (GitHub Integration)
1. Push this repository to GitHub (`git remote add origin <repo-url> && git push -u origin main`).
2. In Cloudflare Dashboard -> **Workers & Pages** -> **Create application** -> **Import a repository**, connect your GitHub repository.
3. Set:
   - **Worker name**: `wheel-of-words` (matches `name` in `wrangler.jsonc`)
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`
4. Add `SESSION_SECRET` and `ADMIN_PASSCODE` under **Settings -> Variables and Secrets**.

### Option C: GitHub Actions (`.github/workflows/deploy-cloudflare.yml`)
Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to **GitHub Repository Settings -> Secrets and variables -> Actions**. Pushing to `main` automatically lints, builds, applies D1 migrations, and deploys to Cloudflare Workers.

## Running Locally

1. Copy `.env.example` to `.env` (for Node server) or `.dev.vars.example` to `.dev.vars` (for Wrangler).
2. Install dependencies: `npm install`
3. Node development server (port 3000): `npm run dev`
4. Cloudflare local edge simulation:
   - `npm run cf:migrate:local`
   - `npm run cf:dev`

## Feature Implementation Checklist

- **Completed & Tested**:
  - Reusable Design System (Dark `#090B10` & Light `#F7F8FC`, Electric Violet `#8B5CF6`, Soft Lavender `#B9A5FF`, PWA manifest/install/offline)
  - Custom `scrypt` Authentication, Registration, Login, Logout, Username Availability Check, Password Reset, Email Verification flow, Two-Factor Authentication (2FA), Role & Admin Claim Bootstrap
  - User Profiles (Avatar & Cover upload, Bio, Website, Followers/Following lists, Follow/Unfollow, Private Account Follow Requests, Edit Profile, Block & Report, Share)
  - Home Feed (Multi-image/video posts, Hashtags, Mentions, Location tags, Likes, Comments & Nested Replies, Reposts, Bookmarks, Edit, Delete, Pagination)
  - 24h Stories (Viewer, Reactions, Replies into DM, Polls, Q&A Prompts, Close Friends, Highlights, Viewer List, Drawing/Stickers/Text Composer)
  - Shorts (Vertical video feed, auto-play/pause/mute, view counter, likes, comments, reposts, saves, upload & trim)
  - Camera & Filters Studio (Live `getUserMedia` front/rear camera, timer, flash, photo capture, `MediaRecorder` video recording, real Canvas pixel filters + brightness/contrast/saturation/blur, crop, rotate, draw, text, stickers, publish)
  - Real-Time Messaging (WebSocket 1:1 & Group chats, Voice Notes, File/Media Attachments, Reactions, Replies, Forwarding, Edit/Delete, Pin/Archive/Mute/Disappearing Messages, Typing Indicators, Read Receipts, Online Status)
  - WebRTC Voice & Video Calls (WebSocket signaling, Incoming/Outgoing Call UI, Mute/Camera/Speaker controls, Call History)
  - Live Streaming (Start/End stream, Real-time WebSocket Viewer Count, Live Chat, Floating Reactions, Save Stream to Shorts)
  - Explore & Notifications (Search Users/Hashtags/Posts, Categories, Trending Sounds, Real-Time Notifications, Browser Alerts)
  - Admin & Moderation Dashboard (Protected routes, User Suspension/Verification/Roles, Reports Queue, Metrics, Audit Logs)
- **Awaiting External Configuration (Gracefully Handled with Clear Status)**:
  - Google Sign-In OAuth (`VITE_GOOGLE_CLIENT_ID`)
  - Managed Cloud Supabase Sync (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`)
  - Firebase Cloud Messaging Remote Push (`VITE_FCM_VAPID_KEY`)
  - Managed TURN Relay for symmetric corporate NAT traversal (`TURN_SERVER_URL`)
  - Native iOS/Android Expo binary builds (scaffolded in `mobile/`, awaiting EAS / Xcode / Android Studio build runner)
