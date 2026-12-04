import crypto from 'node:crypto';
import type { Env, RouteContext, RouteHandler } from './env.ts';
import { json } from './env.ts';

export const SESSION_COOKIE_NAME = 'wow_session';

export interface SessionPayload {
  userId: string;
  username: string;
  role: string;
  exp: number;
}

let cachedFallbackSecret: string | null = null;

async function getSessionSecret(env: Env): Promise<string> {
  if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length > 0) {
    return env.SESSION_SECRET.trim();
  }
  if (cachedFallbackSecret) {
    return cachedFallbackSecret;
  }
  const existing = await env.DB.prepare("SELECT value_hash FROM app_secrets WHERE key = 'worker_session_secret'").first<{
    value_hash: string;
  }>();
  if (existing?.value_hash) {
    cachedFallbackSecret = existing.value_hash;
    return cachedFallbackSecret;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  await env.DB.prepare("INSERT OR IGNORE INTO app_secrets (key, value_hash) VALUES ('worker_session_secret', ?)")
    .bind(generated)
    .run();
  const row = await env.DB.prepare("SELECT value_hash FROM app_secrets WHERE key = 'worker_session_secret'").first<{
    value_hash: string;
  }>();
  cachedFallbackSecret = row?.value_hash || generated;
  return cachedFallbackSecret;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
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

export function extractTokenFromRequest(request: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return { token: authHeader.slice(7).trim(), viaCookie: false };
  }
  const cookieHeader = request.headers.get('cookie');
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

function checkCsrfForCookieMutation(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (request.headers.get('x-requested-with') === 'XMLHttpRequest') return true;
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }
  return false;
}

export function appendSessionCookie(headers: Headers, token: string) {
  headers.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${60 * 60 * 24 * 7}`,
  );
}

export function appendClearSessionCookie(headers: Headers) {
  headers.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0`,
  );
}

export async function resolveOptionalAuth(rc: RouteContext): Promise<void> {
  const { token, viaCookie } = extractTokenFromRequest(rc.request);
  rc.viaCookie = viaCookie;
  if (!token) return;
  const payload = await verifySessionToken(rc.env, token);
  if (!payload) return;
  const profile = await rc.env.DB.prepare('SELECT id, username, role, is_suspended FROM profiles WHERE id = ?')
    .bind(payload.userId)
    .first<{ id: string; username: string; role: string; is_suspended: number }>();
  if (profile && !profile.is_suspended) {
    rc.auth = { userId: profile.id, username: profile.username, role: profile.role, exp: payload.exp };
  }
}

export function withOptionalAuth(handler: RouteHandler): RouteHandler {
  return async (rc) => {
    await resolveOptionalAuth(rc);
    return handler(rc);
  };
}

export function withAuth(handler: RouteHandler): RouteHandler {
  return async (rc) => {
    const { token, viaCookie } = extractTokenFromRequest(rc.request);
    rc.viaCookie = viaCookie;
    if (!token) {
      return json({ error: 'Authentication required' }, 401);
    }
    if (viaCookie && !checkCsrfForCookieMutation(rc.request)) {
      return json({ error: 'Invalid request origin' }, 403);
    }
    const payload = await verifySessionToken(rc.env, token);
    if (!payload) {
      return json({ error: 'Session expired or invalid' }, 401);
    }
    const profile = await rc.env.DB.prepare('SELECT id, username, role, is_suspended FROM profiles WHERE id = ?')
      .bind(payload.userId)
      .first<{ id: string; username: string; role: string; is_suspended: number }>();
    if (!profile) {
      return json({ error: 'Account not found' }, 401);
    }
    if (profile.is_suspended) {
      return json({ error: 'Account is suspended' }, 403);
    }
    rc.auth = { userId: profile.id, username: profile.username, role: profile.role, exp: payload.exp };
    return handler(rc);
  };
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

export function withAdmin(handler: RouteHandler): RouteHandler {
  return withAuth(async (rc) => {
    if (!rc.auth || !(await isUserAdmin(rc.env, rc.auth.userId))) {
      return json({ error: 'Administrator privileges required' }, 403);
    }
    return handler(rc);
  });
}
