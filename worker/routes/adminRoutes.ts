import crypto from 'node:crypto';
import type { WorkerRouter } from '../env.ts';
import { json, readJson } from '../env.ts';
import { withAdmin } from '../auth.ts';

async function getR2StorageBytes(bucket: R2Bucket): Promise<number> {
  let total = 0;
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ cursor, limit: 1000 });
    for (const obj of listed.objects) {
      total += obj.size;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return total;
}

export function registerAdminRoutes(router: WorkerRouter) {
  router.get(
    '/api/admin/overview',
    withAdmin(async (rc) => {
      const [
        totalUsers,
        totalPosts,
        totalReels,
        totalMessages,
        openReports,
        activeLives,
        totalReelViews,
        totalLikes,
        storageBytes,
      ] = await Promise.all([
        rc.env.DB.prepare('SELECT COUNT(*) as c FROM profiles').first<{ c: number }>(),
        rc.env.DB.prepare('SELECT COUNT(*) as c FROM posts').first<{ c: number }>(),
        rc.env.DB.prepare('SELECT COUNT(*) as c FROM reels').first<{ c: number }>(),
        rc.env.DB.prepare('SELECT COUNT(*) as c FROM messages').first<{ c: number }>(),
        rc.env.DB.prepare("SELECT COUNT(*) as c FROM reports WHERE status = 'open'").first<{ c: number }>(),
        rc.env.DB.prepare("SELECT COUNT(*) as c FROM live_streams WHERE status = 'live'").first<{ c: number }>(),
        rc.env.DB.prepare('SELECT COALESCE(SUM(views_count), 0) as c FROM reels').first<{ c: number }>(),
        rc.env.DB.prepare('SELECT COUNT(*) as c FROM likes').first<{ c: number }>(),
        getR2StorageBytes(rc.env.MEDIA_BUCKET),
      ]);

      return json({
        metrics: {
          totalUsers: totalUsers?.c || 0,
          totalPosts: totalPosts?.c || 0,
          totalReels: totalReels?.c || 0,
          totalMessages: totalMessages?.c || 0,
          openReports: openReports?.c || 0,
          activeLives: activeLives?.c || 0,
          totalReelViews: totalReelViews?.c || 0,
          totalLikes: totalLikes?.c || 0,
          storageBytes,
        },
      });
    }),
  );

  router.get(
    '/api/admin/users',
    withAdmin(async (rc) => {
      const { results: users } = await rc.env.DB.prepare(
        `SELECT p.*, ar.role as admin_role,
          (SELECT COUNT(*) FROM posts po WHERE po.author_id = p.id) as posts_count,
          (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count
         FROM profiles p
         LEFT JOIN admin_roles ar ON ar.user_id = p.id
         ORDER BY p.created_at DESC`,
      ).all();
      return json({ users });
    }),
  );

  router.post(
    '/api/admin/users/:id/moderate',
    withAdmin(async (rc) => {
      const targetId = String(rc.params.id);
      const { action, role, notes } = await readJson(rc.request);

      if (action === 'suspend') {
        await rc.env.DB.prepare('UPDATE profiles SET is_suspended = 1 WHERE id = ?').bind(targetId).run();
      } else if (action === 'unsuspend') {
        await rc.env.DB.prepare('UPDATE profiles SET is_suspended = 0 WHERE id = ?').bind(targetId).run();
      } else if (action === 'verify') {
        await rc.env.DB.prepare('UPDATE profiles SET is_verified = 1 WHERE id = ?').bind(targetId).run();
      } else if (action === 'unverify') {
        await rc.env.DB.prepare('UPDATE profiles SET is_verified = 0 WHERE id = ?').bind(targetId).run();
      } else if (action === 'set_role' && ['user', 'creator', 'moderator', 'admin'].includes(role)) {
        await rc.env.DB.prepare('UPDATE profiles SET role = ? WHERE id = ?').bind(role, targetId).run();
        if (role === 'admin' || role === 'moderator') {
          await rc.env.DB.prepare(
            `INSERT INTO admin_roles (id, user_id, role, granted_by) VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET role = excluded.role`,
          )
            .bind(crypto.randomUUID(), targetId, role, rc.auth!.userId)
            .run();
        } else {
          await rc.env.DB.prepare('DELETE FROM admin_roles WHERE user_id = ?').bind(targetId).run();
        }
      }

      await rc.env.DB.prepare(
        'INSERT INTO moderation_actions (id, admin_id, target_type, target_id, action, notes) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), rc.auth!.userId, 'user', targetId, String(action || 'update'), String(notes || '').slice(0, 300))
        .run();

      return json({ ok: true });
    }),
  );

  router.get(
    '/api/admin/reports',
    withAdmin(async (rc) => {
      const { results: reports } = await rc.env.DB.prepare(
        `SELECT r.*, pr.username as reporter_username
         FROM reports r JOIN profiles pr ON pr.id = r.reporter_id
         ORDER BY r.status = 'open' DESC, r.created_at DESC`,
      ).all();
      return json({ reports });
    }),
  );

  router.post(
    '/api/admin/reports/:id/resolve',
    withAdmin(async (rc) => {
      const reportId = String(rc.params.id);
      const { decision, removeTarget } = await readJson(rc.request);
      const report = await rc.env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(reportId).first<any>();
      if (!report) {
        return json({ error: 'Report not found.' }, 404);
      }

      const newStatus = decision === 'dismissed' ? 'dismissed' : 'resolved';
      await rc.env.DB.prepare("UPDATE reports SET status = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(newStatus, reportId)
        .run();

      if (removeTarget && report.target_type === 'post') {
        await rc.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(report.target_id).run();
      } else if (removeTarget && report.target_type === 'user') {
        await rc.env.DB.prepare('UPDATE profiles SET is_suspended = 1 WHERE id = ?').bind(report.target_id).run();
      }

      await rc.env.DB.prepare(
        'INSERT INTO moderation_actions (id, admin_id, target_type, target_id, action, notes) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(
          crypto.randomUUID(),
          rc.auth!.userId,
          report.target_type,
          report.target_id,
          removeTarget ? `remove_${report.target_type}` : `report_${newStatus}`,
          `Report ${reportId}: ${report.reason}`,
        )
        .run();

      return json({ ok: true });
    }),
  );

  router.get(
    '/api/admin/logs',
    withAdmin(async (rc) => {
      const { results: logs } = await rc.env.DB.prepare(
        `SELECT ma.*, pr.username as admin_username
         FROM moderation_actions ma LEFT JOIN profiles pr ON pr.id = ma.admin_id
         ORDER BY ma.created_at DESC LIMIT 80`,
      ).all();
      return json({ logs });
    }),
  );
}
