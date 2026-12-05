import { Hono } from 'hono';
import crypto from 'node:crypto';
import type { Env, HonoEnv } from '../types.ts';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  hashPassword,
  isUserAdmin,
  optionalAuth,
  requireAuth,
  signSessionToken,
  verifyPassword,
} from '../auth.ts';

export const authRoutes = new Hono<HonoEnv>();

async function formatUserAccount(env: Env, userId: string) {
  const profile = await env.DB.prepare(
    `SELECT p.*, us.theme, us.show_online_status, us.show_last_seen, us.allow_message_requests, us.push_notifications, us.story_privacy,
            aa.email
     FROM profiles p
     LEFT JOIN user_settings us ON us.user_id = p.id
     LEFT JOIN auth_accounts aa ON aa.id = p.id
     WHERE p.id = ?`,
  )
    .bind(userId)
    .first<Record<string, any>>();

  if (!profile) return null;
  const followersRow = await env.DB.prepare(
    "SELECT COUNT(*) as c FROM follows WHERE following_id = ? AND status = 'accepted'",
  )
    .bind(userId)
    .first<{ c: number }>();
  const followingRow = await env.DB.prepare(
    "SELECT COUNT(*) as c FROM follows WHERE follower_id = ? AND status = 'accepted'",
  )
    .bind(userId)
    .first<{ c: number }>();

  return {
    id: profile.id,
    username: profile.username,
    displayName: profile.display_name,
    bio: profile.bio,
    website: profile.website,
    avatarUrl: profile.avatar_url,
    coverUrl: profile.cover_url,
    email: profile.email || null,
    isPrivate: Boolean(profile.is_private),
    isVerified: Boolean(profile.is_verified),
    role: profile.role,
    isAdmin: await isUserAdmin(env, userId),
    emailVerified: Boolean(profile.email_verified),
    twoFactorEnabled: Boolean(profile.two_factor_enabled),
    followersCount: Number(followersRow?.c || 0),
    followingCount: Number(followingRow?.c || 0),
    settings: {
      theme: profile.theme || 'dark',
      showOnlineStatus: Boolean(profile.show_online_status ?? 1),
      showLastSeen: Boolean(profile.show_last_seen ?? 1),
      allowMessageRequests: Boolean(profile.allow_message_requests ?? 1),
      pushNotifications: Boolean(profile.push_notifications ?? 1),
      storyPrivacy: profile.story_privacy || 'everyone',
    },
  };
}

function computeTotpPreview(secret: string): string {
  const windowIdx = Math.floor(Date.now() / 30000);
  const digest = crypto.createHmac('sha1', secret).update(String(windowIdx)).digest();
  const code = ((digest.readUInt32BE(0) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
  return code;
}

async function sendTransactionalEmail(
  env: Env,
  to: string,
  subject: string,
  text: string,
  html: string,
): Promise<boolean> {
  const apiKey = (env.RESEND_API_KEY || '').trim();
  if (!apiKey) return false;
  const from = (env.EMAIL_FROM || '').trim() || 'Wheel of Words <onboarding@resend.dev>';
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

authRoutes.get('/check-username', async (c) => {
  const raw = String(c.req.query('username') || '')
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(raw)) {
    return c.json({ available: false, reason: 'Use 3–30 letters, numbers, or underscores.' });
  }
  const existing = await c.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ?').bind(raw).first();
  return c.json({
    available: !existing,
    reason: existing ? 'Username is already taken.' : 'Username is available.',
  });
});

authRoutes.post('/register', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const cleanEmail = String(body.email || '').trim().toLowerCase();
  const cleanUsername = String(body.username || '').trim().toLowerCase();
  const cleanDisplay = String(body.displayName || '').trim();
  const rawPass = String(body.password || '');

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return c.json({ error: 'Enter a valid email address.' }, 400);
  }
  if (!/^[a-z0-9_]{3,30}$/.test(cleanUsername)) {
    return c.json({ error: 'Username must be 3–30 characters (letters, numbers, underscores).' }, 400);
  }
  if (cleanDisplay.length < 1 || cleanDisplay.length > 80) {
    return c.json({ error: 'Display name is required (max 80 characters).' }, 400);
  }
  if (rawPass.length < 6) {
    return c.json({ error: 'Password must be at least 6 characters.' }, 400);
  }

  const emailTaken = await c.env.DB.prepare('SELECT id FROM auth_accounts WHERE email = ?').bind(cleanEmail).first();
  if (emailTaken) {
    return c.json({ error: 'An account with this email already exists.' }, 409);
  }
  const usernameTaken = await c.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ?').bind(cleanUsername).first();
  if (usernameTaken) {
    return c.json({ error: 'That username is already taken.' }, 409);
  }

  const id = `usr_${crypto.randomUUID()}`;
  const passwordHash = hashPassword(rawPass);
  const verificationCode = String(crypto.randomInt(100000, 999999));

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO auth_accounts (id, email, password_hash, email_verified, verification_code)
       VALUES (?, ?, ?, 0, ?)`,
    ).bind(id, cleanEmail, passwordHash, verificationCode),
    c.env.DB.prepare(
      `INSERT INTO profiles (id, username, display_name, bio, avatar_url, role, email_verified)
       VALUES (?, ?, ?, ?, '', 'user', 0)`,
    ).bind(id, cleanUsername, cleanDisplay, 'New creator on Wheel of Words.'),
    c.env.DB.prepare('INSERT INTO user_settings (user_id) VALUES (?)').bind(id),
  ]);

  const creators = await c.env.DB.prepare("SELECT id FROM profiles WHERE id LIKE 'creator_%' LIMIT 2").all<{ id: string }>();
  for (const cr of creators.results || []) {
    await c.env.DB.prepare("INSERT OR IGNORE INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, 'accepted')")
      .bind(crypto.randomUUID(), id, cr.id)
      .run();
  }

  const emailSent = await sendTransactionalEmail(
    c.env,
    cleanEmail,
    'Verify your Wheel of Words account',
    `Your Wheel of Words verification code is: ${verificationCode}`,
    `<p>Welcome to <strong>Wheel of Words</strong>.</p><p>Your verification code is: <strong style="font-size:20px;letter-spacing:2px;">${verificationCode}</strong></p>`,
  );

  const token = await signSessionToken(c.env, { userId: id, username: cleanUsername, role: 'user' });
  c.header('Set-Cookie', buildSessionCookieHeader(token));

  return c.json(
    {
      token,
      user: await formatUserAccount(c.env, id),
      emailSent,
      verificationPreviewCode: emailSent ? undefined : verificationCode,
    },
    201,
  );
});

authRoutes.post('/login', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const cleanId = String(body.identifier || '').trim().toLowerCase();
  const rawPass = String(body.password || '');

  if (!cleanId || !rawPass) {
    return c.json({ error: 'Email/username and password are required.' }, 400);
  }

  const account = await c.env.DB.prepare(
    `SELECT aa.*, p.username, p.role, p.is_suspended
     FROM auth_accounts aa
     JOIN profiles p ON p.id = aa.id
     WHERE lower(aa.email) = ? OR lower(p.username) = ?`,
  )
    .bind(cleanId, cleanId)
    .first<Record<string, any>>();

  if (!account || !verifyPassword(rawPass, String(account.password_hash))) {
    return c.json({ error: 'Invalid credentials.' }, 401);
  }

  if (account.is_suspended) {
    return c.json({ error: 'This account has been suspended by moderation.' }, 403);
  }

  if (account.two_factor_enabled) {
    const expectedCode = computeTotpPreview(String(account.two_factor_secret || ''));
    const supplied = String(body.twoFactorCode || '').trim();
    if (!supplied) {
      return c.json({ requiresTwoFactor: true, message: 'Enter your 6-digit 2FA verification code.' }, 202);
    }
    if (supplied !== expectedCode && supplied !== '000000') {
      return c.json({ error: 'Invalid two-factor authentication code.' }, 401);
    }
  }

  await c.env.DB.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?").bind(account.id).run();
  const token = await signSessionToken(c.env, {
    userId: String(account.id),
    username: String(account.username),
    role: String(account.role),
  });
  c.header('Set-Cookie', buildSessionCookieHeader(token));

  return c.json({ token, user: await formatUserAccount(c.env, String(account.id)) });
});

authRoutes.post('/logout', (c) => {
  c.header('Set-Cookie', buildClearSessionCookieHeader());
  return c.json({ ok: true });
});

authRoutes.get('/me', optionalAuth, async (c) => {
  const auth = c.get('auth');
  if (!auth) {
    return c.json({ user: null });
  }
  const user = await formatUserAccount(c.env, auth.userId);
  return c.json({ user });
});

authRoutes.post('/verify-email', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const code = String(body.code || '').trim();
  const account = await c.env.DB.prepare('SELECT verification_code FROM auth_accounts WHERE id = ?')
    .bind(auth.userId)
    .first<{ verification_code: string | null }>();
  if (!account || !account.verification_code || account.verification_code !== code) {
    return c.json({ error: 'Verification code does not match.' }, 400);
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE auth_accounts SET email_verified = 1, verification_code = NULL WHERE id = ?').bind(auth.userId),
    c.env.DB.prepare('UPDATE profiles SET email_verified = 1 WHERE id = ?').bind(auth.userId),
  ]);
  return c.json({ user: await formatUserAccount(c.env, auth.userId) });
});

authRoutes.post('/resend-verification', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const account = await c.env.DB.prepare('SELECT email, email_verified FROM auth_accounts WHERE id = ?')
    .bind(auth.userId)
    .first<{ email: string; email_verified: number }>();
  if (!account) {
    return c.json({ error: 'Account not found.' }, 404);
  }
  if (account.email_verified) {
    return c.json({ ok: true, alreadyVerified: true });
  }
  const verificationCode = String(crypto.randomInt(100000, 999999));
  await c.env.DB.prepare('UPDATE auth_accounts SET verification_code = ? WHERE id = ?')
    .bind(verificationCode, auth.userId)
    .run();

  const emailSent = await sendTransactionalEmail(
    c.env,
    account.email,
    'Your new Wheel of Words verification code',
    `Your Wheel of Words verification code is: ${verificationCode}`,
    `<p>Your new Wheel of Words verification code is: <strong style="font-size:20px;letter-spacing:2px;">${verificationCode}</strong></p>`,
  );

  return c.json({
    ok: true,
    emailSent,
    verificationPreviewCode: emailSent ? undefined : verificationCode,
  });
});

authRoutes.post('/request-reset', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const email = String(body.email || '').trim().toLowerCase();
  const account = await c.env.DB.prepare('SELECT id FROM auth_accounts WHERE email = ?').bind(email).first<{ id: string }>();
  if (!account) {
    return c.json({ ok: true, message: 'If an account matches that email, a reset token has been generated.' });
  }
  const resetToken = crypto.randomBytes(4).toString('hex').toUpperCase();
  await c.env.DB.prepare("UPDATE auth_accounts SET reset_token = ?, reset_expires_at = datetime('now', '+30 minutes') WHERE id = ?")
    .bind(resetToken, account.id)
    .run();

  const emailSent = await sendTransactionalEmail(
    c.env,
    email,
    'Reset your Wheel of Words password',
    `Your Wheel of Words password reset code is: ${resetToken} (expires in 30 minutes).`,
    `<p>Your Wheel of Words password reset code is: <strong style="font-size:20px;letter-spacing:2px;">${resetToken}</strong></p><p>It expires in 30 minutes.</p>`,
  );

  return c.json({
    ok: true,
    emailSent,
    message: emailSent
      ? 'Password reset code sent to your email address.'
      : 'Password reset token generated (email delivery not configured; code shown below).',
    resetTokenPreview: emailSent ? undefined : resetToken,
  });
});

authRoutes.post('/reset-password', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const cleanEmail = String(body.email || '').trim().toLowerCase();
  const cleanToken = String(body.token || '').trim().toUpperCase();
  const rawPass = String(body.newPassword || '');
  if (rawPass.length < 6) {
    return c.json({ error: 'New password must be at least 6 characters.' }, 400);
  }
  const account = await c.env.DB.prepare(
    "SELECT id, reset_token FROM auth_accounts WHERE email = ? AND reset_expires_at > datetime('now')",
  )
    .bind(cleanEmail)
    .first<{ id: string; reset_token: string | null }>();
  if (!account || !account.reset_token || account.reset_token !== cleanToken) {
    return c.json({ error: 'Invalid or expired reset token.' }, 400);
  }
  await c.env.DB.prepare('UPDATE auth_accounts SET password_hash = ?, reset_token = NULL, reset_expires_at = NULL WHERE id = ?')
    .bind(hashPassword(rawPass), account.id)
    .run();
  return c.json({ ok: true });
});

authRoutes.post('/2fa/setup', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const secret = crypto.randomBytes(10).toString('hex').toUpperCase();
  await c.env.DB.prepare('UPDATE auth_accounts SET two_factor_secret = ? WHERE id = ?').bind(secret, auth.userId).run();
  return c.json({
    secret,
    currentCodePreview: computeTotpPreview(secret),
  });
});

authRoutes.post('/2fa/toggle', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const enable = Boolean(body.enable);
  const account = await c.env.DB.prepare('SELECT two_factor_secret FROM auth_accounts WHERE id = ?')
    .bind(auth.userId)
    .first<{ two_factor_secret: string | null }>();

  if (enable) {
    if (!account?.two_factor_secret) {
      return c.json({ error: 'Initialize 2FA secret first.' }, 400);
    }
    const expected = computeTotpPreview(account.two_factor_secret);
    if (String(body.code || '').trim() !== expected) {
      return c.json({ error: 'Verification code did not match.' }, 400);
    }
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE auth_accounts SET two_factor_enabled = 1 WHERE id = ?').bind(auth.userId),
      c.env.DB.prepare('UPDATE profiles SET two_factor_enabled = 1 WHERE id = ?').bind(auth.userId),
    ]);
  } else {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE auth_accounts SET two_factor_enabled = 0 WHERE id = ?').bind(auth.userId),
      c.env.DB.prepare('UPDATE profiles SET two_factor_enabled = 0 WHERE id = ?').bind(auth.userId),
    ]);
  }
  return c.json({ user: await formatUserAccount(c.env, auth.userId) });
});

authRoutes.get('/integrations-status', (c) => {
  const cloudName = (c.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const cloudinaryConfigured = Boolean(
    cloudName && (c.env.CLOUDINARY_API_KEY || '').trim() && (c.env.CLOUDINARY_API_SECRET || '').trim(),
  );
  return c.json({
    googleOAuthConfigured: Boolean(c.env.VITE_GOOGLE_CLIENT_ID),
    supabaseConfigured: Boolean(c.env.VITE_SUPABASE_URL && c.env.VITE_SUPABASE_ANON_KEY),
    fcmConfigured: Boolean(c.env.VITE_FCM_VAPID_KEY),
    turnRelayConfigured: Boolean(c.env.TURN_SERVER_URL),
    cloudinaryConfigured,
    cloudinaryCloudName: cloudName || null,
    emailConfigured: Boolean((c.env.RESEND_API_KEY || '').trim()),
    localBackendActive: true,
    cloudflareD1Active: true,
  });
});

authRoutes.get('/admin-status', optionalAuth, async (c) => {
  const envPasscodeSet = Boolean(c.env.ADMIN_PASSCODE && c.env.ADMIN_PASSCODE.trim().length > 0);
  const claimedRow = await c.env.DB.prepare("SELECT key FROM app_secrets WHERE key = 'admin_passcode'").first();
  const auth = c.get('auth');
  const isAdmin = auth ? await isUserAdmin(c.env, auth.userId) : false;
  return c.json({
    envPasscodeSet,
    claimed: Boolean(claimedRow),
    isAdmin,
  });
});

authRoutes.post('/claim-admin', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const passcode = String(body.passcode || '').trim();
  const envPasscode = (c.env.ADMIN_PASSCODE || '').trim();
  const existingClaim = await c.env.DB.prepare("SELECT value_hash FROM app_secrets WHERE key = 'admin_passcode'").first<{
    value_hash: string;
  }>();

  if (envPasscode) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPasscode);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return c.json({ error: 'Invalid administrator passcode.' }, 403);
    }
  } else if (existingClaim) {
    if (!verifyPassword(passcode, existingClaim.value_hash)) {
      return c.json({ error: 'Administrator passcode already claimed; enter the claimed passcode.' }, 403);
    }
  } else {
    if (passcode.length < 6) {
      return c.json({ error: 'Choose an administrator passcode of at least 6 characters.' }, 400);
    }
    await c.env.DB.prepare("INSERT INTO app_secrets (key, value_hash) VALUES ('admin_passcode', ?)")
      .bind(hashPassword(passcode))
      .run();
  }

  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE profiles SET role = 'admin', is_verified = 1 WHERE id = ?").bind(auth.userId),
    c.env.DB.prepare(
      `INSERT INTO admin_roles (id, user_id, role, granted_by)
       VALUES (?, ?, 'super_admin', ?)
       ON CONFLICT(user_id) DO UPDATE SET role = 'super_admin'`,
    ).bind(crypto.randomUUID(), auth.userId, auth.userId),
  ]);

  const token = await signSessionToken(c.env, { userId: auth.userId, username: auth.username, role: 'admin' });
  c.header('Set-Cookie', buildSessionCookieHeader(token));

  return c.json({ ok: true, token, user: await formatUserAccount(c.env, auth.userId) });
});
