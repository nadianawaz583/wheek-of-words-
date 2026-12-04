import { WorkerRouter, json, type Env } from './env.ts';
import { extractTokenFromRequest, verifySessionToken } from './auth.ts';
import { RealtimeHub } from './realtimeHub.ts';
import { registerAuthRoutes } from './routes/authRoutes.ts';
import { registerMediaRoutes } from './routes/mediaRoutes.ts';
import { registerSocialRoutes } from './routes/socialRoutes.ts';
import { registerMessagingRoutes } from './routes/messagingRoutes.ts';
import { registerAdminRoutes } from './routes/adminRoutes.ts';

export { RealtimeHub };

const router = new WorkerRouter();
router.get('/api/health', () => json({ status: 'ok', app: 'Wheel of Words', runtime: 'cloudflare-workers' }));
registerMediaRoutes(router);
registerAuthRoutes(router);
registerSocialRoutes(router);
registerMessagingRoutes(router);
registerAdminRoutes(router);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Real-time WebSocket endpoint backed by Hibernating Durable Object
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }

      const queryToken = url.searchParams.get('token');
      const extracted = queryToken ? { token: queryToken } : extractTokenFromRequest(request);
      const session = extracted.token ? await verifySessionToken(env, extracted.token) : null;

      let verifiedUserId = '';
      let verifiedUsername = '';
      if (session) {
        const profile = await env.DB.prepare('SELECT id, username, is_suspended FROM profiles WHERE id = ?')
          .bind(session.userId)
          .first<{ id: string; username: string; is_suspended: number }>();
        if (profile && !profile.is_suspended) {
          verifiedUserId = profile.id;
          verifiedUsername = profile.username;
        }
      }

      // Rebuild headers so untrusted clients cannot spoof X-User-Id / X-Username
      const hubHeaders = new Headers(request.headers);
      hubHeaders.delete('X-User-Id');
      hubHeaders.delete('X-Username');
      if (verifiedUserId) {
        hubHeaders.set('X-User-Id', verifiedUserId);
        hubHeaders.set('X-Username', verifiedUsername);
      }

      const hubStub = env.REALTIME_HUB.get(env.REALTIME_HUB.idFromName('global-hub'));
      return hubStub.fetch(new Request(request.url, { method: request.method, headers: hubHeaders }));
    }

    try {
      const matched = await router.handle(request, env, ctx);
      if (matched) return matched;
    } catch (err) {
      console.error('Worker API error:', err);
      return json({ error: 'Internal server error' }, 500);
    }

    if (url.pathname.startsWith('/api/')) {
      return json({ error: 'API endpoint not found' }, 404);
    }

    // Serve Vite SPA build assets & index.html fallback via Cloudflare Static Assets
    return env.ASSETS.fetch(request);
  },
};
