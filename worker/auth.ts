import crypto from 'node:crypto';
import type { Context, Next } from 'hono';
import type { Env, HonoEnv, SessionPayload } from './types.ts';

export const SESSION_COOKIE_NAME = 'wow_session';

let cachedSigningSecret: string | null = null;

export async function getSessionSecret(env: Env): Promise<string> {
  if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length > 0) {
    return env.SESSION_SECRET.trim();
  }
  if (cachedSigningSecret) {
    return cachedSigningSecret;
  }
  const existing = await env.DB.prepare("SELECT value_hash FROM app_secrets WHERE key = 'worker_session_secret'").first<{
    value_hash: string;
  }>();
  if (existing?.value_hash) {
    cachedSigningSecret = existing.value_hash;
    return cachedSigningSecret;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  await env.DB.prepare("INSERT OR IGNORE INTO app_secrets (key, value_hash) VALUES ('worker_session_secret', ?)").bind(generated).run();
  const persisted = await env.DB.prepare("SELECT value_hash FROM app_secrets WHERE key = 'worker_session_secret'").first<{
    value_hash: string;
  }>();
  cachedSigningSecret = persisted?.value_hash || generated;
  return cachedSigningSecret;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, keyHex] = parts;
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

export async function signSessionToken(env: Env, payload: Omit<SessionPayload, 'exp'>): Promise<string> {
  const secret = await getSessionSecret(env);
  const fullPayload: SessionPayload = {
    ...payload,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7,
  };
  const body = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export async function verifySessionToken(env: Env, token: string): Promise<SessionPayload | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const secret = await getSessionSecret(env);
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.userId || !parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractTokenFromHeaders(headers: Headers): { token: string | null; viaCookie: boolean } {
  const authHeader = headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return { token: authHeader.slice(7).trim(), viaCookie: false };
  }
  const cookieHeader = headers.get('cookie');
  if (cookieHeader) {
    const cookies = cookieHeader.split(';').map((c) => c.trim());
    for (const cookie of cookies) {
      if (cookie.startsWith(`${SESSION_COOKIE_NAME}=`)) {
        return { token: decodeURIComponent(cookie.slice(SESSION_COOKIE_NAME.length + 1)), viaCookie: true };
      }
    }
  }
  return { token: null, viaCookie: false };
}

function checkCsrfForCookieMutation(method: string, headers: Headers): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (headers.get('x-requested-with') === 'XMLHttpRequest') return true;
  const origin = headers.get('origin');
  const host = headers.get('x-forwarded-host') || headers.get('host');
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return false;
}

export function buildSessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${60 * 60 * 24 * 7}`;
}

export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0`;
}

export async function optionalAuth(c: Context<HonoEnv>, next: Next) {
  const { token } = extractTokenFromHeaders(c.req.raw.headers);
  if (token) {
    const payload = await verifySessionToken(c.env, token);
    if (payload) {
      const profile = await c.env.DB.prepare('SELECT id, username, role, is_suspended FROM profiles WHERE id = ?')
        .bind(payload.userId)
        .first<{ id: string; username: string; role: string; is_suspended: number }>();
      if (profile && !profile.is_suspended) {
        c.set('auth', { userId: profile.id, username: profile.username, role: profile.role, exp: payload.exp });
      }
    }
  }
  await next();
}

async function verifyAndLoadAuth(c: Context<HonoEnv>): Promise<Response | null> {
  const { token, viaCookie } = extractTokenFromHeaders(c.req.raw.headers);
  if (!token) {
    return c.json({ error: 'Authentication required' }, 401);
  }
  if (viaCookie && !checkCsrfForCookieMutation(c.req.method, c.req.raw.headers)) {
    return c.json({ error: 'Invalid request origin' }, 403);
  }
  const payload = await verifySessionToken(c.env, token);
  if (!payload) {
    return c.json({ error: 'Session expired or invalid' }, 401);
  }
  const profile = await c.env.DB.prepare('SELECT id, username, role, is_suspended FROM profiles WHERE id = ?')
    .bind(payload.userId)
    .first<{ id: string; username: string; role: string; is_suspended: number }>();
  if (!profile) {
    return c.json({ error: 'Account not found' }, 401);
  }
  if (profile.is_suspended) {
    return c.json({ error: 'Account is suspended' }, 403);
  }
  c.set('auth', { userId: profile.id, username: profile.username, role: profile.role, exp: payload.exp });
  return null;
}

export async function requireAuth(c: Context<HonoEnv>, next: Next) {
  const errorRes = await verifyAndLoadAuth(c);
  if (errorRes) return errorRes;
  await next();
}

export async function isUserAdmin(env: Env, userId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT p.role as profile_role, ar.role as admin_role
     FROM profiles p
     LEFT JOIN admin_roles ar ON ar.user_id = p.id
     WHERE p.id = ?`,
  )
    .bind(userId)
    .first<{ profile_role: string; admin_role: string | null }>();
  if (!row) return false;
  return (
    row.profile_role === 'admin' ||
    row.profile_role === 'moderator' ||
    row.admin_role === 'admin' ||
    row.admin_role === 'super_admin' ||
    row.admin_role === 'moderator'
  );
}

export async function requireAdmin(c: Context<HonoEnv>, next: Next) {
  const errorRes = await verifyAndLoadAuth(c);
  if (errorRes) return errorRes;
  const auth = c.get('auth');
  if (!auth || !(await isUserAdmin(c.env, auth.userId))) {
    return c.json({ error: 'Administrator privileges required' }, 403);
  }
  await next();
}

export type RealtimePushCommand =
  | { kind: 'push_user'; userId: string; payload: Record<string, unknown> }
  | { kind: 'broadcast_conversation'; conversationId: string; payload: Record<string, unknown>; excludeUserId?: string }
  | { kind: 'broadcast_live'; streamId: string; payload: Record<string, unknown> };

export async function pushRealtimeEvent(env: Env, command: RealtimePushCommand): Promise<void> {
  try {
    const hubId = env.REALTIME_HUB.idFromName('global');
    const stub = env.REALTIME_HUB.get(hubId);
    await stub.fetch('https://realtime.internal/internal/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    });
  } catch {
    // Non-blocking realtime dispatch
  }
}

export async function getOnlineUserIdsFromHub(env: Env): Promise<string[]> {
  try {
    const hubId = env.REALTIME_HUB.idFromName('global');
    const stub = env.REALTIME_HUB.get(hubId);
    const res = await stub.fetch('https://realtime.internal/internal/online');
    if (!res.ok) return [];
    const data = (await res.json()) as { onlineUsers?: string[] };
    return Array.isArray(data.onlineUsers) ? data.onlineUsers : [];
  } catch {
    return [];
  }
}

export function isSafeMediaOrWebUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/src/assets/') || trimmed.startsWith('/assets/')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
