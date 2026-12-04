# Wheel of Words — Architecture, Deployment & Feature Checklist

## Architecture Overview

- **Frontend (Web & Installable PWA)**: React 19, TypeScript, Tailwind CSS v4 (`@custom-variant dark`), `vite-plugin-pwa`, Lucide icons.
- **Cloudflare Static Assets (`wrangler.jsonc`)**: Serves the built Vite React SPA (`dist/`) at the Cloudflare edge with `not_found_handling: "single-page-application"`. (Serverless D1/R2/Durable Objects migration is deferred so Supabase and the existing backend remain untouched for now.)
- **Full-Stack Server**: Express 4 + Node.js (`server.ts`) + WebSocket (`ws` on `/ws`) + persistent SQLite (`node:sqlite` at `data/wheelofwords.db`) + local media disk storage (`/uploads/`).
- **Cloud PostgreSQL / Supabase Migration**: Complete 29-table schema, RLS policies, indexes, and constraints in `supabase/migrations/001_initial_schema.sql` and `src/lib/supabase.ts`.
- **Native Mobile Companion**: Expo / React Native structure in `mobile/` sharing the exact REST/WebSocket contract.

## Deploying Frontend to Cloudflare

### Option A: CLI Deploy
1. Authenticate Wrangler with your Cloudflare account:
   `npx wrangler login`
2. Build and deploy the Vite SPA to Cloudflare Workers Static Assets:
   `npm run deploy`

### Option B: Cloudflare Workers Builds (GitHub Integration)
1. Push this repository to GitHub (`git remote add origin <repo-url> && git push -u origin main`).
2. In Cloudflare Dashboard -> **Workers & Pages** -> **Create application** -> **Import a repository**, connect your GitHub repository.
3. Set:
   - **Worker name**: `wheel-of-words` (matches `name` in `wrangler.jsonc`)
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler deploy`

### Option C: GitHub Actions (`.github/workflows/deploy-cloudflare.yml`)
Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to **GitHub Repository Settings -> Secrets and variables -> Actions**. Pushing to `main` automatically runs `npm run lint`, `npm run build`, and `wrangler deploy`.

## Running Locally

1. Copy `.env.example` to `.env` and fill in optional integration keys (`SESSION_SECRET`, `ADMIN_PASSCODE`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_GOOGLE_CLIENT_ID`, `VITE_FCM_VAPID_KEY`, `TURN_SERVER_URL`).
2. Install dependencies: `npm install`
3. Node full-stack server (port 3000): `npm run dev`
4. Cloudflare local static preview: `npm run cf:dev`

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
