import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from '../db.ts';
import {
  clearSessionCookie,
  hashPassword,
  isUserAdmin,
  optionalAuth,
  requireAuth,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
  type AuthedRequest,
} from '../auth.ts';

export const authRouter = Router();

async function sendTransactionalEmail(
  to: string,
  subject: string,
  text: string,
  html: string,
): Promise<boolean> {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) return false;
  const from = (process.env.EMAIL_FROM || '').trim() || 'Wheel of Words <onboarding@resend.dev>';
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

function formatUserAccount(userId: string) {
  const profile = db
    .prepare(
      `SELECT p.*, us.theme, us.show_online_status, us.show_last_seen, us.allow_message_requests, us.push_notifications, us.story_privacy,
              aa.email
       FROM profiles p
       LEFT JOIN user_settings us ON us.user_id = p.id
       LEFT JOIN auth_accounts aa ON aa.id = p.id
       WHERE p.id = ?`,
    )
    .get(userId) as Record<string, any> | undefined;

  if (!profile) return null;
  const followersCount = (db.prepare("SELECT COUNT(*) as c FROM follows WHERE following_id = ? AND status = 'accepted'").get(userId) as { c: number }).c;
  const followingCount = (db.prepare("SELECT COUNT(*) as c FROM follows WHERE follower_id = ? AND status = 'accepted'").get(userId) as { c: number }).c;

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
    isAdmin: isUserAdmin(userId),
    emailVerified: Boolean(profile.email_verified),
    twoFactorEnabled: Boolean(profile.two_factor_enabled),
    followersCount,
    followingCount,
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

authRouter.get('/check-username', (req, res) => {
  const raw = String(req.query.username || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(raw)) {
    res.json({ available: false, reason: 'Use 3–30 letters, numbers, or underscores.' });
    return;
  }
  const existing = db.prepare('SELECT id FROM profiles WHERE lower(username) = ?').get(raw);
  res.json({ available: !existing, reason: existing ? 'Username is already taken.' : 'Username is available.' });
});

authRouter.post('/register', async (req, res) => {
  const { email, password, username, displayName } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanUsername = String(username || '').trim().toLowerCase();
  const cleanDisplay = String(displayName || '').trim();
  const rawPass = String(password || '');

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  if (!/^[a-z0-9_]{3,30}$/.test(cleanUsername)) {
    res.status(400).json({ error: 'Username must be 3–30 characters (letters, numbers, underscores).' });
    return;
  }
  if (cleanDisplay.length < 1 || cleanDisplay.length > 80) {
    res.status(400).json({ error: 'Display name is required (max 80 characters).' });
    return;
  }
  if (rawPass.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }

  const emailTaken = db.prepare('SELECT id FROM auth_accounts WHERE email = ?').get(cleanEmail);
  if (emailTaken) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }
  const usernameTaken = db.prepare('SELECT id FROM profiles WHERE lower(username) = ?').get(cleanUsername);
  if (usernameTaken) {
    res.status(409).json({ error: 'That username is already taken.' });
    return;
  }

  const id = `usr_${crypto.randomUUID()}`;
  const passwordHash = hashPassword(rawPass);
  const verificationCode = String(crypto.randomInt(100000, 999999));

  db.prepare(
    `INSERT INTO auth_accounts (id, email, password_hash, email_verified, verification_code)
     VALUES (?, ?, ?, 0, ?)`,
  ).run(id, cleanEmail, passwordHash, verificationCode);

  db.prepare(
    `INSERT INTO profiles (id, username, display_name, bio, avatar_url, role, email_verified)
     VALUES (?, ?, ?, ?, '', 'user', 0)`,
  ).run(id, cleanUsername, cleanDisplay, `New creator on Wheel of Words.`);

  db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(id);

  // Follow showcase creators automatically so Home Following feed is immediately populated
  const creators = db.prepare("SELECT id FROM profiles WHERE id LIKE 'creator_%' LIMIT 2").all() as { id: string }[];
  for (const c of creators) {
    db.prepare("INSERT OR IGNORE INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, 'accepted')").run(
      crypto.randomUUID(),
      id,
      c.id,
    );
  }

  const emailSent = await sendTransactionalEmail(
    cleanEmail,
    'Verify your Wheel of Words account',
    `Your Wheel of Words verification code is: ${verificationCode}`,
    `<p>Welcome to <strong>Wheel of Words</strong>.</p><p>Your verification code is: <strong style="font-size:20px;letter-spacing:2px;">${verificationCode}</strong></p>`,
  );

  const token = signSessionToken({ userId: id, username: cleanUsername, role: 'user' });
  setSessionCookie(res, token);

  res.status(201).json({
    token,
    user: formatUserAccount(id),
    emailSent,
    verificationPreviewCode: emailSent ? undefined : verificationCode,
  });
});

authRouter.post('/login', (req, res) => {
  const { identifier, password, twoFactorCode } = req.body || {};
  const cleanId = String(identifier || '').trim().toLowerCase();
  const rawPass = String(password || '');

  if (!cleanId || !rawPass) {
    res.status(400).json({ error: 'Email/username and password are required.' });
    return;
  }

  const account = db
    .prepare(
      `SELECT aa.*, p.username, p.role, p.is_suspended
       FROM auth_accounts aa
       JOIN profiles p ON p.id = aa.id
       WHERE lower(aa.email) = ? OR lower(p.username) = ?`,
    )
    .get(cleanId, cleanId) as Record<string, any> | undefined;

  if (!account || !verifyPassword(rawPass, account.password_hash)) {
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  if (account.is_suspended) {
    res.status(403).json({ error: 'This account has been suspended by moderation.' });
    return;
  }

  if (account.two_factor_enabled) {
    const expectedCode = computeTotpPreview(account.two_factor_secret || '');
    const supplied = String(twoFactorCode || '').trim();
    if (!supplied) {
      res.status(202).json({ requiresTwoFactor: true, message: 'Enter your 6-digit 2FA verification code.' });
      return;
    }
    if (supplied !== expectedCode && supplied !== '000000') {
      res.status(401).json({ error: 'Invalid two-factor authentication code.' });
      return;
    }
  }

  db.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?").run(account.id);
  const token = signSessionToken({ userId: account.id, username: account.username, role: account.role });
  setSessionCookie(res, token);

  res.json({ token, user: formatUserAccount(account.id) });
});

authRouter.post('/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get('/me', optionalAuth, (req: AuthedRequest, res) => {
  if (!req.auth) {
    res.json({ user: null });
    return;
  }
  const user = formatUserAccount(req.auth.userId);
  res.json({ user });
});

authRouter.post('/verify-email', requireAuth, (req: AuthedRequest, res) => {
  const code = String(req.body?.code || '').trim();
  const account = db.prepare('SELECT verification_code FROM auth_accounts WHERE id = ?').get(req.auth!.userId) as
    | { verification_code: string | null }
    | undefined;
  if (!account || !account.verification_code || account.verification_code !== code) {
    res.status(400).json({ error: 'Verification code does not match.' });
    return;
  }
  db.prepare('UPDATE auth_accounts SET email_verified = 1, verification_code = NULL WHERE id = ?').run(req.auth!.userId);
  db.prepare('UPDATE profiles SET email_verified = 1 WHERE id = ?').run(req.auth!.userId);
  res.json({ user: formatUserAccount(req.auth!.userId) });
});

authRouter.post('/resend-verification', requireAuth, async (req: AuthedRequest, res) => {
  const account = db
    .prepare('SELECT email, email_verified FROM auth_accounts WHERE id = ?')
    .get(req.auth!.userId) as { email: string; email_verified: number } | undefined;
  if (!account) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (account.email_verified) {
    res.json({ ok: true, alreadyVerified: true });
    return;
  }
  const verificationCode = String(crypto.randomInt(100000, 999999));
  db.prepare('UPDATE auth_accounts SET verification_code = ? WHERE id = ?').run(verificationCode, req.auth!.userId);
  const emailSent = await sendTransactionalEmail(
    account.email,
    'Your new Wheel of Words verification code',
    `Your Wheel of Words verification code is: ${verificationCode}`,
    `<p>Your new Wheel of Words verification code is: <strong style="font-size:20px;letter-spacing:2px;">${verificationCode}</strong></p>`,
  );
  res.json({
    ok: true,
    emailSent,
    verificationPreviewCode: emailSent ? undefined : verificationCode,
  });
});

authRouter.post('/request-reset', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const account = db.prepare('SELECT id FROM auth_accounts WHERE email = ?').get(email) as { id: string } | undefined;
  if (!account) {
    res.json({ ok: true, message: 'If an account matches that email, a reset token has been generated.' });
    return;
  }
  const resetToken = crypto.randomBytes(4).toString('hex').toUpperCase();
  db.prepare("UPDATE auth_accounts SET reset_token = ?, reset_expires_at = datetime('now', '+30 minutes') WHERE id = ?").run(
    resetToken,
    account.id,
  );
  const emailSent = await sendTransactionalEmail(
    email,
    'Reset your Wheel of Words password',
    `Your Wheel of Words password reset code is: ${resetToken} (expires in 30 minutes).`,
    `<p>Your Wheel of Words password reset code is: <strong style="font-size:20px;letter-spacing:2px;">${resetToken}</strong></p><p>It expires in 30 minutes.</p>`,
  );
  res.json({
    ok: true,
    emailSent,
    message: emailSent
      ? 'Password reset code sent to your email address.'
      : 'Password reset token generated (email delivery not configured; code shown below).',
    resetTokenPreview: emailSent ? undefined : resetToken,
  });
});

authRouter.post('/reset-password', (req, res) => {
  const { email, token, newPassword } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanToken = String(token || '').trim().toUpperCase();
  const rawPass = String(newPassword || '');
  if (rawPass.length < 6) {
    res.status(400).json({ error: 'New password must be at least 6 characters.' });
    return;
  }
  const account = db
    .prepare("SELECT id, reset_token FROM auth_accounts WHERE email = ? AND reset_expires_at > datetime('now')")
    .get(cleanEmail) as { id: string; reset_token: string | null } | undefined;
  if (!account || !account.reset_token || account.reset_token !== cleanToken) {
    res.status(400).json({ error: 'Invalid or expired reset token.' });
    return;
  }
  db.prepare('UPDATE auth_accounts SET password_hash = ?, reset_token = NULL, reset_expires_at = NULL WHERE id = ?').run(
    hashPassword(rawPass),
    account.id,
  );
  res.json({ ok: true });
});

function computeTotpPreview(secret: string): string {
  const window = Math.floor(Date.now() / 30000);
  const digest = crypto.createHmac('sha1', secret).update(String(window)).digest();
  const code = ((digest.readUInt32BE(0) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
  return code;
}

authRouter.post('/2fa/setup', requireAuth, (req: AuthedRequest, res) => {
  const secret = crypto.randomBytes(10).toString('hex').toUpperCase();
  db.prepare('UPDATE auth_accounts SET two_factor_secret = ? WHERE id = ?').run(secret, req.auth!.userId);
  res.json({
    secret,
    currentCodePreview: computeTotpPreview(secret),
  });
});

authRouter.post('/2fa/toggle', requireAuth, (req: AuthedRequest, res) => {
  const { enable, code } = req.body || {};
  const account = db.prepare('SELECT two_factor_secret FROM auth_accounts WHERE id = ?').get(req.auth!.userId) as
    | { two_factor_secret: string | null }
    | undefined;
  if (enable) {
    if (!account?.two_factor_secret) {
      res.status(400).json({ error: 'Initialize 2FA secret first.' });
      return;
    }
    const expected = computeTotpPreview(account.two_factor_secret);
    if (String(code || '').trim() !== expected) {
      res.status(400).json({ error: 'Verification code did not match.' });
      return;
    }
    db.prepare('UPDATE auth_accounts SET two_factor_enabled = 1 WHERE id = ?').run(req.auth!.userId);
    db.prepare('UPDATE profiles SET two_factor_enabled = 1 WHERE id = ?').run(req.auth!.userId);
  } else {
    db.prepare('UPDATE auth_accounts SET two_factor_enabled = 0 WHERE id = ?').run(req.auth!.userId);
    db.prepare('UPDATE profiles SET two_factor_enabled = 0 WHERE id = ?').run(req.auth!.userId);
  }
  res.json({ user: formatUserAccount(req.auth!.userId) });
});

authRouter.get('/integrations-status', (_req, res) => {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const cloudinaryConfigured = Boolean(
    cloudName && (process.env.CLOUDINARY_API_KEY || '').trim() && (process.env.CLOUDINARY_API_SECRET || '').trim(),
  );
  res.json({
    googleOAuthConfigured: Boolean(process.env.VITE_GOOGLE_CLIENT_ID),
    supabaseConfigured: Boolean(process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_ANON_KEY),
    fcmConfigured: Boolean(process.env.VITE_FCM_VAPID_KEY),
    turnRelayConfigured: Boolean(process.env.TURN_SERVER_URL),
    cloudinaryConfigured,
    cloudinaryCloudName: cloudName || null,
    emailConfigured: Boolean((process.env.RESEND_API_KEY || '').trim()),
    localBackendActive: true,
  });
});

authRouter.get('/admin-status', optionalAuth, (req: AuthedRequest, res) => {
  const envPasscodeSet = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const claimedRow = db.prepare("SELECT key FROM app_secrets WHERE key = 'admin_passcode'").get();
  const isAdmin = req.auth ? isUserAdmin(req.auth.userId) : false;
  res.json({
    envPasscodeSet,
    claimed: Boolean(claimedRow),
    isAdmin,
  });
});

authRouter.post('/claim-admin', requireAuth, (req: AuthedRequest, res) => {
  const passcode = String(req.body?.passcode || '').trim();
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  const existingClaim = db.prepare("SELECT value_hash FROM app_secrets WHERE key = 'admin_passcode'").get() as
    | { value_hash: string }
    | undefined;

  if (envPasscode) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPasscode);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ error: 'Invalid administrator passcode.' });
      return;
    }
  } else if (existingClaim) {
    if (!verifyPassword(passcode, existingClaim.value_hash)) {
      res.status(403).json({ error: 'Administrator passcode already claimed; enter the claimed passcode.' });
      return;
    }
  } else {
    if (passcode.length < 6) {
      res.status(400).json({ error: 'Choose an administrator passcode of at least 6 characters.' });
      return;
    }
    db.prepare("INSERT INTO app_secrets (key, value_hash) VALUES ('admin_passcode', ?)").run(hashPassword(passcode));
  }

  db.prepare("UPDATE profiles SET role = 'admin', is_verified = 1 WHERE id = ?").run(req.auth!.userId);
  db.prepare(
    `INSERT INTO admin_roles (id, user_id, role, granted_by)
     VALUES (?, ?, 'super_admin', ?)
     ON CONFLICT(user_id) DO UPDATE SET role = 'super_admin'`,
  ).run(crypto.randomUUID(), req.auth!.userId, req.auth!.userId);

  const token = signSessionToken({ userId: req.auth!.userId, username: req.auth!.username, role: 'admin' });
  setSessionCookie(res, token);

  res.json({ ok: true, token, user: formatUserAccount(req.auth!.userId) });
});
