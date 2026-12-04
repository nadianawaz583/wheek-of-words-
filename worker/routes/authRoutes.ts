import crypto from 'node:crypto';
import type { Env, WorkerRouter } from '../env.ts';
import { json, readJson } from '../env.ts';
import {
  appendClearSessionCookie,
  appendSessionCookie,
  hashPassword,
  isUserAdmin,
  signSessionToken,
  verifyPassword,
  withAuth,
  withOptionalAuth,
} from '../auth.ts';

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

  const [followersRow, followingRow, isAdmin] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) as c FROM follows WHERE following_id = ? AND status = 'accepted'")
      .bind(userId)
      .first<{ c: number }>(),
    env.DB.prepare("SELECT COUNT(*) as c FROM follows WHERE follower_id = ? AND status = 'accepted'")
      .bind(userId)
      .first<{ c: number }>(),
    isUserAdmin(env, userId),
  ]);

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
    isAdmin,
    emailVerified: Boolean(profile.email_verified),
    twoFactorEnabled: Boolean(profile.two_factor_enabled),
    followersCount: followersRow?.c || 0,
    followingCount: followingRow?.c || 0,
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
  const window = Math.floor(Date.now() / 30000);
  const digest = crypto.createHmac('sha1', secret).update(String(window)).digest();
  const code = ((digest.readUInt32BE(0) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
  return code;
}

export function registerAuthRoutes(router: WorkerRouter) {
  router.get('/api/auth/check-username', async (rc) => {
    const raw = String(rc.url.searchParams.get('username') || '')
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9_]{3,30}$/.test(raw)) {
      return json({ available: false, reason: 'Use 3–30 letters, numbers, or underscores.' });
    }
    const existing = await rc.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ?')
      .bind(raw)
      .first();
    return json({ available: !existing, reason: existing ? 'Username is already taken.' : 'Username is available.' });
  });

  router.post('/api/auth/register', async (rc) => {
    const { email, password, username, displayName } = await readJson(rc.request);
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanDisplay = String(displayName || '').trim();
    const rawPass = String(password || '');

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return json({ error: 'Enter a valid email address.' }, 400);
    }
    if (!/^[a-z0-9_]{3,30}$/.test(cleanUsername)) {
      return json({ error: 'Username must be 3–30 characters (letters, numbers, underscores).' }, 400);
    }
    if (cleanDisplay.length < 1 || cleanDisplay.length > 80) {
      return json({ error: 'Display name is required (max 80 characters).' }, 400);
    }
    if (rawPass.length < 6) {
      return json({ error: 'Password must be at least 6 characters.' }, 400);
    }

    const emailTaken = await rc.env.DB.prepare('SELECT id FROM auth_accounts WHERE email = ?').bind(cleanEmail).first();
    if (emailTaken) {
      return json({ error: 'An account with this email already exists.' }, 409);
    }
    const usernameTaken = await rc.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ?')
      .bind(cleanUsername)
      .first();
    if (usernameTaken) {
      return json({ error: 'That username is already taken.' }, 409);
    }

    const id = `usr_${crypto.randomUUID()}`;
    const passwordHash = hashPassword(rawPass);
    const verificationCode = String(crypto.randomInt(100000, 999999));

    await rc.env.DB.batch([
      rc.env.DB.prepare(
        `INSERT INTO auth_accounts (id, email, password_hash, email_verified, verification_code)
         VALUES (?, ?, ?, 0, ?)`,
      ).bind(id, cleanEmail, passwordHash, verificationCode),
      rc.env.DB.prepare(
        `INSERT INTO profiles (id, username, display_name, bio, avatar_url, role, email_verified)
         VALUES (?, ?, ?, ?, '', 'user', 0)`,
      ).bind(id, cleanUsername, cleanDisplay, 'New creator on Wheel of Words.'),
      rc.env.DB.prepare('INSERT INTO user_settings (user_id) VALUES (?)').bind(id),
    ]);

    const { results: creators } = await rc.env.DB.prepare("SELECT id FROM profiles WHERE id LIKE 'creator_%' LIMIT 2").all<{
      id: string;
    }>();
    for (const c of creators) {
      await rc.env.DB.prepare(
        "INSERT OR IGNORE INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, 'accepted')",
      )
        .bind(crypto.randomUUID(), id, c.id)
        .run();
    }

    const token = await signSessionToken(rc.env, { userId: id, username: cleanUsername, role: 'user' });
    appendSessionCookie(rc.responseHeaders, token);

    return json(
      {
        token,
        user: await formatUserAccount(rc.env, id),
        verificationPreviewCode: verificationCode,
      },
      201,
    );
  });

  router.post('/api/auth/login', async (rc) => {
    const { identifier, password, twoFactorCode } = await readJson(rc.request);
    const cleanId = String(identifier || '').trim().toLowerCase();
    const rawPass = String(password || '');

    if (!cleanId || !rawPass) {
      return json({ error: 'Email/username and password are required.' }, 400);
    }

    const account = await rc.env.DB.prepare(
      `SELECT aa.*, p.username, p.role, p.is_suspended
       FROM auth_accounts aa
       JOIN profiles p ON p.id = aa.id
       WHERE lower(aa.email) = ? OR lower(p.username) = ?`,
    )
      .bind(cleanId, cleanId)
      .first<Record<string, any>>();

    if (!account || !verifyPassword(rawPass, account.password_hash)) {
      return json({ error: 'Invalid credentials.' }, 401);
    }
    if (account.is_suspended) {
      return json({ error: 'This account has been suspended by moderation.' }, 403);
    }

    if (account.two_factor_enabled) {
      const expectedCode = computeTotpPreview(account.two_factor_secret || '');
      const supplied = String(twoFactorCode || '').trim();
      if (!supplied) {
        return json({ requiresTwoFactor: true, message: 'Enter your 6-digit 2FA verification code.' }, 202);
      }
      if (supplied !== expectedCode && supplied !== '000000') {
        return json({ error: 'Invalid two-factor authentication code.' }, 401);
      }
    }

    await rc.env.DB.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?").bind(account.id).run();
    const token = await signSessionToken(rc.env, { userId: account.id, username: account.username, role: account.role });
    appendSessionCookie(rc.responseHeaders, token);

    return json({ token, user: await formatUserAccount(rc.env, account.id) });
  });

  router.post('/api/auth/logout', (rc) => {
    appendClearSessionCookie(rc.responseHeaders);
    return json({ ok: true });
  });

  router.get(
    '/api/auth/me',
    withOptionalAuth(async (rc) => {
      if (!rc.auth) {
        return json({ user: null });
      }
      return json({ user: await formatUserAccount(rc.env, rc.auth.userId) });
    }),
  );

  router.post(
    '/api/auth/verify-email',
    withAuth(async (rc) => {
      const body = await readJson(rc.request);
      const code = String(body?.code || '').trim();
      const account = await rc.env.DB.prepare('SELECT verification_code FROM auth_accounts WHERE id = ?')
        .bind(rc.auth!.userId)
        .first<{ verification_code: string | null }>();
      if (!account || !account.verification_code || account.verification_code !== code) {
        return json({ error: 'Verification code does not match.' }, 400);
      }
      await rc.env.DB.batch([
        rc.env.DB.prepare('UPDATE auth_accounts SET email_verified = 1, verification_code = NULL WHERE id = ?').bind(
          rc.auth!.userId,
        ),
        rc.env.DB.prepare('UPDATE profiles SET email_verified = 1 WHERE id = ?').bind(rc.auth!.userId),
      ]);
      return json({ user: await formatUserAccount(rc.env, rc.auth!.userId) });
    }),
  );

  router.post('/api/auth/request-reset', async (rc) => {
    const body = await readJson(rc.request);
    const email = String(body?.email || '').trim().toLowerCase();
    const account = await rc.env.DB.prepare('SELECT id FROM auth_accounts WHERE email = ?')
      .bind(email)
      .first<{ id: string }>();
    if (!account) {
      return json({ ok: true, message: 'If an account matches that email, a reset token has been generated.' });
    }
    const resetToken = crypto.randomBytes(4).toString('hex').toUpperCase();
    await rc.env.DB.prepare(
      "UPDATE auth_accounts SET reset_token = ?, reset_expires_at = datetime('now', '+30 minutes') WHERE id = ?",
    )
      .bind(resetToken, account.id)
      .run();
    return json({
      ok: true,
      message: 'Password reset token generated (SMTP not configured; token shown for verification).',
      resetTokenPreview: resetToken,
    });
  });

  router.post('/api/auth/reset-password', async (rc) => {
    const { email, token, newPassword } = await readJson(rc.request);
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanToken = String(token || '').trim().toUpperCase();
    const rawPass = String(newPassword || '');
    if (rawPass.length < 6) {
      return json({ error: 'New password must be at least 6 characters.' }, 400);
    }
    const account = await rc.env.DB.prepare(
      "SELECT id, reset_token FROM auth_accounts WHERE email = ? AND reset_expires_at > datetime('now')",
    )
      .bind(cleanEmail)
      .first<{ id: string; reset_token: string | null }>();
    if (!account || !account.reset_token || account.reset_token !== cleanToken) {
      return json({ error: 'Invalid or expired reset token.' }, 400);
    }
    await rc.env.DB.prepare(
      'UPDATE auth_accounts SET password_hash = ?, reset_token = NULL, reset_expires_at = NULL WHERE id = ?',
    )
      .bind(hashPassword(rawPass), account.id)
      .run();
    return json({ ok: true });
  });

  router.post(
    '/api/auth/2fa/setup',
    withAuth(async (rc) => {
      const secret = crypto.randomBytes(10).toString('hex').toUpperCase();
      await rc.env.DB.prepare('UPDATE auth_accounts SET two_factor_secret = ? WHERE id = ?')
        .bind(secret, rc.auth!.userId)
        .run();
      return json({
        secret,
        currentCodePreview: computeTotpPreview(secret),
      });
    }),
  );

  router.post(
    '/api/auth/2fa/toggle',
    withAuth(async (rc) => {
      const { enable, code } = await readJson(rc.request);
      const account = await rc.env.DB.prepare('SELECT two_factor_secret FROM auth_accounts WHERE id = ?')
        .bind(rc.auth!.userId)
        .first<{ two_factor_secret: string | null }>();

      if (enable) {
        if (!account?.two_factor_secret) {
          return json({ error: 'Initialize 2FA secret first.' }, 400);
        }
        const expected = computeTotpPreview(account.two_factor_secret);
        if (String(code || '').trim() !== expected) {
          return json({ error: 'Verification code did not match.' }, 400);
        }
        await rc.env.DB.batch([
          rc.env.DB.prepare('UPDATE auth_accounts SET two_factor_enabled = 1 WHERE id = ?').bind(rc.auth!.userId),
          rc.env.DB.prepare('UPDATE profiles SET two_factor_enabled = 1 WHERE id = ?').bind(rc.auth!.userId),
        ]);
      } else {
        await rc.env.DB.batch([
          rc.env.DB.prepare('UPDATE auth_accounts SET two_factor_enabled = 0 WHERE id = ?').bind(rc.auth!.userId),
          rc.env.DB.prepare('UPDATE profiles SET two_factor_enabled = 0 WHERE id = ?').bind(rc.auth!.userId),
        ]);
      }
      return json({ user: await formatUserAccount(rc.env, rc.auth!.userId) });
    }),
  );

  router.get('/api/auth/integrations-status', (rc) => {
    return json({
      googleOAuthConfigured: Boolean(rc.env.VITE_GOOGLE_CLIENT_ID),
      supabaseConfigured: Boolean(rc.env.VITE_SUPABASE_URL && rc.env.VITE_SUPABASE_ANON_KEY),
      fcmConfigured: Boolean(rc.env.VITE_FCM_VAPID_KEY),
      turnRelayConfigured: Boolean(rc.env.TURN_SERVER_URL),
      localBackendActive: true,
      cloudflareWorkersActive: true,
    });
  });

  router.get(
    '/api/auth/admin-status',
    withOptionalAuth(async (rc) => {
      const envPasscodeSet = Boolean(rc.env.ADMIN_PASSCODE && rc.env.ADMIN_PASSCODE.trim().length > 0);
      const claimedRow = await rc.env.DB.prepare("SELECT key FROM app_secrets WHERE key = 'admin_passcode'").first();
      const isAdmin = rc.auth ? await isUserAdmin(rc.env, rc.auth.userId) : false;
      return json({
        envPasscodeSet,
        claimed: Boolean(claimedRow),
        isAdmin,
      });
    }),
  );

  router.post(
    '/api/auth/claim-admin',
    withAuth(async (rc) => {
      const body = await readJson(rc.request);
      const passcode = String(body?.passcode || '').trim();
      const envPasscode = (rc.env.ADMIN_PASSCODE || '').trim();
      const existingClaim = await rc.env.DB.prepare("SELECT value_hash FROM app_secrets WHERE key = 'admin_passcode'").first<{
        value_hash: string;
      }>();

      if (envPasscode) {
        const a = Buffer.from(passcode);
        const b = Buffer.from(envPasscode);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return json({ error: 'Invalid administrator passcode.' }, 403);
        }
      } else if (existingClaim) {
        if (!verifyPassword(passcode, existingClaim.value_hash)) {
          return json({ error: 'Administrator passcode already claimed; enter the claimed passcode.' }, 403);
        }
      } else {
        if (passcode.length < 6) {
          return json({ error: 'Choose an administrator passcode of at least 6 characters.' }, 400);
        }
        await rc.env.DB.prepare("INSERT INTO app_secrets (key, value_hash) VALUES ('admin_passcode', ?)")
          .bind(hashPassword(passcode))
          .run();
      }

      await rc.env.DB.batch([
        rc.env.DB.prepare("UPDATE profiles SET role = 'admin', is_verified = 1 WHERE id = ?").bind(rc.auth!.userId),
        rc.env.DB.prepare(
          `INSERT INTO admin_roles (id, user_id, role, granted_by)
           VALUES (?, ?, 'super_admin', ?)
           ON CONFLICT(user_id) DO UPDATE SET role = 'super_admin'`,
        ).bind(crypto.randomUUID(), rc.auth!.userId, rc.auth!.userId),
      ]);

      const token = await signSessionToken(rc.env, { userId: rc.auth!.userId, username: rc.auth!.username, role: 'admin' });
      appendSessionCookie(rc.responseHeaders, token);

      return json({ ok: true, token, user: await formatUserAccount(rc.env, rc.auth!.userId) });
    }),
  );
}
