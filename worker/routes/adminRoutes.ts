import { Hono } from 'hono';
import crypto from 'node:crypto';
import type { HonoEnv } from '../types.ts';
import { requireAdmin } from '../auth.ts';

export const adminRoutes = new Hono<HonoEnv>();

adminRoutes.use('*', requireAdmin);

adminRoutes.get('/overview', async (c) => {
  const [
    totalUsers,
    totalPosts,
    totalReels,
    totalMessages,
    openReports,
    activeLives,
    totalReelViews,
    totalLikes,
    storageRow,
  ] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) as c FROM profiles').first<{ c: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) as c FROM posts').first<{ c: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) as c FROM reels').first<{ c: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) as c FROM messages').first<{ c: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) as c FROM reports WHERE status = 'open'").first<{ c: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) as c FROM live_streams WHERE status = 'live'").first<{ c: number }>(),
    c.env.DB.prepare('SELECT COALESCE(SUM(views_count), 0) as c FROM reels').first<{ c: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) as c FROM likes').first<{ c: number }>(),
    c.env.DB.prepare('SELECT COALESCE(SUM(size_bytes), 0) as c FROM media_files').first<{ c: number }>(),
  ]);

  return c.json({
    metrics: {
      totalUsers: Number(totalUsers?.c || 0),
      totalPosts: Number(totalPosts?.c || 0),
      totalReels: Number(totalReels?.c || 0),
      totalMessages: Number(totalMessages?.c || 0),
      openReports: Number(openReports?.c || 0),
      activeLives: Number(activeLives?.c || 0),
      totalReelViews: Number(totalReelViews?.c || 0),
      totalLikes: Number(totalLikes?.c || 0),
      storageBytes: Number(storageRow?.c || 0),
    },
  });
});

adminRoutes.get('/users', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT p.*, ar.role as admin_role,
      (SELECT COUNT(*) FROM posts po WHERE po.author_id = p.id) as posts_count,
      (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count
     FROM profiles p
     LEFT JOIN admin_roles ar ON ar.user_id = p.id
     ORDER BY p.created_at DESC`,
  ).all();
  return c.json({ users: res.results || [] });
});

adminRoutes.post('/users/:id/moderate', async (c) => {
  const auth = c.get('auth')!;
  const targetId = String(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { action, role, notes } = body;

  if (action === 'suspend') {
    await c.env.DB.prepare('UPDATE profiles SET is_suspended = 1 WHERE id = ?').bind(targetId).run();
  } else if (action === 'unsuspend') {
    await c.env.DB.prepare('UPDATE profiles SET is_suspended = 0 WHERE id = ?').bind(targetId).run();
  } else if (action === 'verify') {
    await c.env.DB.prepare('UPDATE profiles SET is_verified = 1 WHERE id = ?').bind(targetId).run();
  } else if (action === 'unverify') {
    await c.env.DB.prepare('UPDATE profiles SET is_verified = 0 WHERE id = ?').bind(targetId).run();
  } else if (action === 'set_role' && ['user', 'creator', 'moderator', 'admin'].includes(String(role))) {
    await c.env.DB.prepare('UPDATE profiles SET role = ? WHERE id = ?').bind(String(role), targetId).run();
    if (role === 'admin' || role === 'moderator') {
      await c.env.DB.prepare(
        `INSERT INTO admin_roles (id, user_id, role, granted_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET role = excluded.role`,
      )
        .bind(crypto.randomUUID(), targetId, String(role), auth.userId)
        .run();
    } else {
      await c.env.DB.prepare('DELETE FROM admin_roles WHERE user_id = ?').bind(targetId).run();
    }
  }

  await c.env.DB.prepare('INSERT INTO moderation_actions (id, admin_id, target_type, target_id, action, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), auth.userId, 'user', targetId, String(action || 'update'), String(notes || '').slice(0, 300))
    .run();

  return c.json({ ok: true });
});

adminRoutes.get('/reports', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT r.*, pr.username as reporter_username
     FROM reports r JOIN profiles pr ON pr.id = r.reporter_id
     ORDER BY r.status = 'open' DESC, r.created_at DESC`,
  ).all();
  return c.json({ reports: res.results || [] });
});

adminRoutes.post('/reports/:id/resolve', async (c) => {
  const auth = c.get('auth')!;
  const reportId = String(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { decision, removeTarget } = body;

  const report = await c.env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(reportId).first<any>();
  if (!report) {
    return c.json({ error: 'Report not found.' }, 404);
  }
  const newStatus = decision === 'dismissed' ? 'dismissed' : 'resolved';
  await c.env.DB.prepare("UPDATE reports SET status = ?, updated_at = datetime('now') WHERE id = ?").bind(newStatus, reportId).run();

  if (removeTarget && report.target_type === 'post') {
    await c.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(report.target_id).run();
  } else if (removeTarget && report.target_type === 'user') {
    await c.env.DB.prepare('UPDATE profiles SET is_suspended = 1 WHERE id = ?').bind(report.target_id).run();
  }

  await c.env.DB.prepare('INSERT INTO moderation_actions (id, admin_id, target_type, target_id, action, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(
      crypto.randomUUID(),
      auth.userId,
      report.target_type,
      report.target_id,
      removeTarget ? `remove_${report.target_type}` : `report_${newStatus}`,
      `Report ${reportId}: ${report.reason}`,
    )
    .run();

  return c.json({ ok: true });
});

adminRoutes.get('/logs', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT ma.*, pr.username as admin_username
     FROM moderation_actions ma LEFT JOIN profiles pr ON pr.id = ma.admin_id
     ORDER BY ma.created_at DESC LIMIT 80`,
  ).all();
  return c.json({ logs: res.results || [] });
});
