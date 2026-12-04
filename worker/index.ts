import { Hono } from 'hono';
import type { HonoEnv } from './types.ts';
import { authRoutes } from './routes/authRoutes.ts';
import { mediaRoutes } from './routes/mediaRoutes.ts';
import { socialRoutes } from './routes/socialRoutes.ts';
import { messagingRoutes } from './routes/messagingRoutes.ts';
import { adminRoutes } from './routes/adminRoutes.ts';

export { RealtimeHub } from './realtimeHub.ts';

const app = new Hono<HonoEnv>();

app.onError((err, c) => {
  console.error('Worker API error:', err);
  if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/uploads/')) {
    return c.json({ error: err?.message || 'Internal server error' }, 500);
  }
  return c.text('Something went wrong. Please refresh the page.', 500);
});

app.get('/api/health', async (c) => {
  try {
    await c.env.DB.prepare('SELECT 1 as ok').first();
    return c.json({
      ok: true,
      runtime: 'cloudflare-workers-hono-d1',
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Database check failed' }, 500);
  }
});

// Mount API & D1 Media Routes
app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api', socialRoutes);
app.route('/api', messagingRoutes);
app.route('/', mediaRoutes);

// WebSocket endpoint -> RealtimeHub Durable Object (never exposes /internal/* routes externally)
app.get('/ws', (c) => {
  const hubId = c.env.REALTIME_HUB.idFromName('global');
  const stub = c.env.REALTIME_HUB.get(hubId);
  const cleanHeaders = new Headers(c.req.raw.headers);
  cleanHeaders.delete('X-Internal-User-Id');
  cleanHeaders.delete('X-Internal-User-Role');
  const forwardUrl = new URL(c.req.url);
  forwardUrl.pathname = '/ws';
  return stub.fetch(new Request(forwardUrl.toString(), { headers: cleanHeaders, method: 'GET' }));
});

app.all('/api/*', (c) => c.json({ error: 'API endpoint not found' }, 404));

// Fall back to Cloudflare Workers Static Assets (Vite SPA with single-page-application fallback)
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
