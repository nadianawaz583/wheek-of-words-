# Wheel of Words — Architecture, Deployment & Feature Checklist

## Architecture Overview

- **Frontend (Web & Installable PWA)**: React 19, Vite, TypeScript, Tailwind CSS v4 (`@custom-variant dark`), `vite-plugin-pwa`, Lucide icons, with React Error Boundaries isolating every route, drawer, and overlay.
- **Cloudflare Workers Backend (`worker/`)**:
  - **Hono.js (`worker/index.ts` & `worker/routes/*`)**: Full-stack REST API (`/api/*`) running on Cloudflare Workers alongside Vite Static Assets (`ASSETS` binding with `not_found_handling: "single-page-application"` and `run_worker_first` for `/api/*`, `/uploads/*`, `/ws`).
  - **Cloudflare D1 (`migrations/0001_initial_schema.sql`)**: Persistent SQLite database (`DB` binding) covering all 29 core social tables plus media asset metadata tracking (`media_files`).
  - **Cloudinary Media Storage (`worker/routes/mediaRoutes.ts` & `src/lib/cloudinary.ts`)**: All uploaded images, videos, voice notes, and attachments upload to **Cloudinary** via the official two-step signed upload flow (authenticated Hono endpoint `/api/media/signature` signs SHA-1 upload parameters server-side; React uploads directly to `https://api.cloudinary.com/v1_1/{cloudName}/{resourceType}/upload`, plus server-proxied fallback at `/api/upload`), with `f_auto,q_auto` optimization on delivery URLs.
  - **Cloudflare Durable Objects (`worker/realtimeHub.ts`)**: `RealtimeHub` SQLite-backed Durable Object powering `/ws` WebSockets for presence, typing indicators, live stream viewers/reactions, direct/group messaging fanout, notifications, and WebRTC call signaling.
- **Local Node Server (`server.ts`)**: Express 4 + Node.js + `ws` + `node:sqlite` (`npm run dev` on port 3000) kept intact for local development with matching Cloudinary upload routes.
- **Cloud PostgreSQL / Supabase Migration**: Existing 29-table schema, RLS policies, and helpers in `supabase/migrations/001_initial_schema.sql` and `src/lib/supabase.ts` remain untouched.
- **Native Mobile Companion**: Expo / React Native structure in `mobile/` sharing the same REST/WebSocket contract.

## Deploying to Cloudflare (Hono + D1 + Cloudinary + Durable Objects)

### 1. Provision D1 Database & Configure Cloudinary (One-Time Setup)
1. Authenticate Wrangler with your Cloudflare account:
   `npx wrangler login`
2. Create the D1 database:
   `npx wrangler d1 create wheel-of-words-db`
3. Copy the returned `database_id` into `wrangler.jsonc` under `d1_databases[0].database_id`.
4. Add your Cloudinary account variables:
   - Placeholders `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, and `CLOUDINARY_FOLDER` are defined in `wrangler.jsonc` under `"vars"`.
   - For security in Git repositories, keep `CLOUDINARY_CLOUD_NAME` and `CLOUDINARY_FOLDER` in `wrangler.jsonc` `"vars"`, and set `CLOUDINARY_API_SECRET` (and optionally `CLOUDINARY_API_KEY`) as encrypted Worker secrets (`npx wrangler secret put CLOUDINARY_API_SECRET`, `npx wrangler secret put CLOUDINARY_API_KEY`) and in `.dev.vars` locally.
5. (Optional but recommended) Set auth/admin secrets:
   - `npx wrangler secret put SESSION_SECRET`
   - `npx wrangler secret put ADMIN_PASSCODE`
   (If omitted, `SESSION_SECRET` auto-generates and persists in D1, and an admin can be claimed once via the UI when no admin exists yet.)

### Option A: CLI Deploy
1. Apply D1 migrations remotely:
   `npm run cf:migrate:remote`
2. Build and deploy the Vite SPA + Hono Worker:
   `npm run deploy`

### Option B: Cloudflare Workers Builds (GitHub Integration)
1. Push this repository to GitHub (`git push -u origin main`).
2. In Cloudflare Dashboard -> **Workers & Pages** -> **Create application** -> **Import a repository**, connect your GitHub repository.
3. Verify the **Worker name** matches `name` in `wrangler.jsonc` (`wheel-of-words` — update `wrangler.jsonc` if your Cloudflare Worker project uses another name, e.g. `wheek-of-words`).
4. Set:
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`

### Option C: GitHub Actions (`.github/workflows/deploy-cloudflare.yml`)
Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to **GitHub Repository Settings -> Secrets and variables -> Actions** and set `database_id` in `wrangler.jsonc`. Pushing to `main` automatically runs `npm run lint`, `npm run build`, `wrangler d1 migrations apply DB --remote`, and `wrangler deploy`.

## Running Locally

1. Copy `.env.example` to `.env` for Node dev, or `.dev.vars.example` to `.dev.vars` for Wrangler local Worker dev.
2. Install dependencies: `npm install`
3. Node full-stack server (port 3000): `npm run dev`
4. Cloudflare Workers + D1 local dev:
   - Apply local D1 migration: `npm run cf:migrate:local`
   - Build SPA and start Worker dev server: `npm run cf:dev`

## Feature Implementation Checklist

- **Completed & Tested**:
  - React Error Boundaries on root app, every route/page (`Feed`, `Explore`, `Shorts`, `Camera Studio`, `Messaging`, `Live`, `Notifications`, `Profile`, `Admin`), right discovery rail, auth modal, call overlay, and individual feed posts.
  - Reusable Design System (Dark `#090B10` & Light `#F7F8FC`, Electric Violet `#8B5CF6`, Soft Lavender `#B9A5FF`, PWA manifest/install/offline).
  - Custom `scrypt` Authentication, Registration, Login, Logout, Username Availability Check, Password Reset, Email Verification flow, Two-Factor Authentication (2FA), Role & Admin Claim Bootstrap.
  - User Profiles (Avatar & Cover upload, Bio, Website, Followers/Following lists, Follow/Unfollow, Private Account Follow Requests, Edit Profile, Block & Report, Share).
  - Home Feed (Multi-image/video posts, Hashtags, Mentions, Location tags, Likes, Comments & Nested Replies, Reposts, Bookmarks, Edit, Delete, Pagination).
  - 24h Stories (Viewer, Reactions, Replies into DM, Polls, Q&A Prompts, Close Friends, Highlights, Viewer List, Drawing/Stickers/Text Composer).
  - Shorts (Vertical video feed, auto-play/pause/mute, view counter, likes, comments, reposts, saves, upload & trim).
  - Camera & Filters Studio (Live `getUserMedia` front/rear camera, timer, flash, photo capture, `MediaRecorder` video recording, real Canvas pixel filters + brightness/contrast/saturation/blur, crop, rotate, draw, text, stickers, publish).
  - Real-Time Messaging (WebSocket 1:1 & Group chats, Voice Notes, File/Media Attachments, Reactions, Replies, Forwarding, Edit/Delete, Pin/Archive/Mute/Disappearing Messages, Typing Indicators, Read Receipts, Online Status).
  - WebRTC Voice & Video Calls (WebSocket signaling, Incoming/Outgoing Call UI, Mute/Camera/Speaker controls, Call History).
  - Live Streaming (Start/End stream, Real-time WebSocket Viewer Count, Live Chat, Floating Reactions, Save Stream to Shorts).
  - Explore & Notifications (Search Users/Hashtags/Posts, Categories, Trending Sounds, Real-Time Notifications, Browser Alerts).
  - Admin & Moderation Dashboard (Protected routes, User Suspension/Verification/Roles, Reports Queue, Metrics, Audit Logs).
- **Awaiting External Configuration (Gracefully Handled with Clear Status)**:
  - Google Sign-In OAuth (`VITE_GOOGLE_CLIENT_ID`)
  - Managed Cloud Supabase Sync (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`)
  - Firebase Cloud Messaging Remote Push (`VITE_FCM_VAPID_KEY`)
  - Managed TURN Relay for symmetric corporate NAT traversal (`TURN_SERVER_URL`)
  - Native iOS/Android Expo binary builds (scaffolded in `mobile/`, awaiting EAS / Xcode / Android Studio build runner)
