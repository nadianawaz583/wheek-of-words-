import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from '../db.ts';
import { requireAdmin, type AuthedRequest } from '../auth.ts';
import { getUploadsTotalBytes } from '../media.ts';

export const adminRouter = Router();

adminRouter.use(requireAdmin);

adminRouter.get('/overview', (_req, res) => {
  const totalUsers = (db.prepare('SELECT COUNT(*) as c FROM profiles').get() as { c: number }).c;
  const totalPosts = (db.prepare('SELECT COUNT(*) as c FROM posts').get() as { c: number }).c;
  const totalReels = (db.prepare('SELECT COUNT(*) as c FROM reels').get() as { c: number }).c;
  const totalMessages = (db.prepare('SELECT COUNT(*) as c FROM messages').get() as { c: number }).c;
  const openReports = (db.prepare("SELECT COUNT(*) as c FROM reports WHERE status = 'open'").get() as { c: number }).c;
  const activeLives = (db.prepare("SELECT COUNT(*) as c FROM live_streams WHERE status = 'live'").get() as { c: number }).c;
  const totalReelViews = (db.prepare('SELECT COALESCE(SUM(views_count), 0) as c FROM reels').get() as { c: number }).c;
  const totalLikes = (db.prepare('SELECT COUNT(*) as c FROM likes').get() as { c: number }).c;
  const storageBytes = getUploadsTotalBytes();

  res.json({
    metrics: {
      totalUsers,
      totalPosts,
      totalReels,
      totalMessages,
      openReports,
      activeLives,
      totalReelViews,
      totalLikes,
      storageBytes,
    },
  });
});

adminRouter.get('/users', (_req, res) => {
  const users = db
    .prepare(
      `SELECT p.*, ar.role as admin_role,
        (SELECT COUNT(*) FROM posts po WHERE po.author_id = p.id) as posts_count,
        (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count
       FROM profiles p
       LEFT JOIN admin_roles ar ON ar.user_id = p.id
       ORDER BY p.created_at DESC`,
    )
    .all();
  res.json({ users });
});

adminRouter.post('/users/:id/moderate', (req: AuthedRequest, res) => {
  const targetId = String(req.params.id);
  const { action, role, notes } = req.body || {};

  if (action === 'suspend') {
    db.prepare('UPDATE profiles SET is_suspended = 1 WHERE id = ?').run(targetId);
  } else if (action === 'unsuspend') {
    db.prepare('UPDATE profiles SET is_suspended = 0 WHERE id = ?').run(targetId);
  } else if (action === 'verify') {
    db.prepare('UPDATE profiles SET is_verified = 1 WHERE id = ?').run(targetId);
  } else if (action === 'unverify') {
    db.prepare('UPDATE profiles SET is_verified = 0 WHERE id = ?').run(targetId);
  } else if (action === 'set_role' && ['user', 'creator', 'moderator', 'admin'].includes(role)) {
    db.prepare('UPDATE profiles SET role = ? WHERE id = ?').run(role, targetId);
    if (role === 'admin' || role === 'moderator') {
      db.prepare(
        `INSERT INTO admin_roles (id, user_id, role, granted_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET role = excluded.role`,
      ).run(crypto.randomUUID(), targetId, role, req.auth!.userId);
    } else {
      db.prepare('DELETE FROM admin_roles WHERE user_id = ?').run(targetId);
    }
  }

  db.prepare('INSERT INTO moderation_actions (id, admin_id, target_type, target_id, action, notes) VALUES (?, ?, ?, ?, ?, ?)').run(
    crypto.randomUUID(),
    req.auth!.userId,
    'user',
    targetId,
    String(action || 'update'),
    String(notes || '').slice(0, 300),
  );

  res.json({ ok: true });
});

adminRouter.get('/reports', (_req, res) => {
  const reports = db
    .prepare(
      `SELECT r.*, pr.username as reporter_username
       FROM reports r JOIN profiles pr ON pr.id = r.reporter_id
       ORDER BY r.status = 'open' DESC, r.created_at DESC`,
    )
    .all();
  res.json({ reports });
});

adminRouter.post('/reports/:id/resolve', (req: AuthedRequest, res) => {
  const reportId = String(req.params.id);
  const { decision, removeTarget } = req.body || {};
  const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId) as any;
  if (!report) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  const newStatus = decision === 'dismissed' ? 'dismissed' : 'resolved';
  db.prepare("UPDATE reports SET status = ?, updated_at = datetime('now') WHERE id = ?").run(newStatus, reportId);

  if (removeTarget && report.target_type === 'post') {
    db.prepare('DELETE FROM posts WHERE id = ?').run(report.target_id);
  } else if (removeTarget && report.target_type === 'user') {
    db.prepare('UPDATE profiles SET is_suspended = 1 WHERE id = ?').run(report.target_id);
  }

  db.prepare('INSERT INTO moderation_actions (id, admin_id, target_type, target_id, action, notes) VALUES (?, ?, ?, ?, ?, ?)').run(
    crypto.randomUUID(),
    req.auth!.userId,
    report.target_type,
    report.target_id,
    removeTarget ? `remove_${report.target_type}` : `report_${newStatus}`,
    `Report ${reportId}: ${report.reason}`,
  );

  res.json({ ok: true });
});

adminRouter.get('/logs', (_req, res) => {
  const logs = db
    .prepare(
      `SELECT ma.*, pr.username as admin_username
       FROM moderation_actions ma LEFT JOIN profiles pr ON pr.id = ma.admin_id
       ORDER BY ma.created_at DESC LIMIT 80`,
    )
    .all();
  res.json({ logs });
});
