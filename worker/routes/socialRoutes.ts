import crypto from 'node:crypto';
import type { Env, WorkerRouter } from '../env.ts';
import { json, readJson } from '../env.ts';
import { withAuth, withOptionalAuth } from '../auth.ts';
import { pushToUser } from '../realtimeHub.ts';

async function createNotification(
  env: Env,
  ctx: ExecutionContext,
  recipientId: string,
  actorId: string,
  type: string,
  entityId: string | null,
  title: string,
  body: string,
) {
  if (recipientId === actorId) return;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, recipientId, actorId, type, entityId, title, body)
    .run();

  const actor = await env.DB.prepare('SELECT id, username, display_name, avatar_url FROM profiles WHERE id = ?')
    .bind(actorId)
    .first();
  ctx.waitUntil(
    pushToUser(env, recipientId, {
      type: 'notification:new',
      notification: { id, recipientId, actorId, type, entityId, title, body, isRead: false, createdAt: new Date().toISOString(), actor },
    }),
  );
}

async function hydratePosts(env: Env, rows: any[], viewerId?: string) {
  return Promise.all(
    rows.map(async (p) => {
      const [mediaRes, likesRow, commentsRow, repostsRow, isLikedRow, isSavedRow, repostOrig] = await Promise.all([
        env.DB.prepare('SELECT id, media_url, media_type, filter_name, aspect_ratio FROM post_media WHERE post_id = ? ORDER BY sort_order ASC')
          .bind(p.id)
          .all(),
        env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').bind(p.id).first<{ c: number }>(),
        env.DB.prepare('SELECT COUNT(*) as c FROM comments WHERE post_id = ?').bind(p.id).first<{ c: number }>(),
        env.DB.prepare('SELECT COUNT(*) as c FROM posts WHERE repost_of_id = ?').bind(p.id).first<{ c: number }>(),
        viewerId
          ? env.DB.prepare('SELECT 1 FROM likes WHERE post_id = ? AND user_id = ?').bind(p.id, viewerId).first()
          : Promise.resolve(null),
        viewerId
          ? env.DB.prepare('SELECT 1 FROM saved_posts WHERE post_id = ? AND user_id = ?').bind(p.id, viewerId).first()
          : Promise.resolve(null),
        p.repost_of_id
          ? env.DB.prepare(
              `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
               FROM posts po JOIN profiles pr ON pr.id = po.author_id WHERE po.id = ?`,
            )
              .bind(p.repost_of_id)
              .first<any>()
          : Promise.resolve(null),
      ]);

      let repostOf: any = null;
      if (repostOrig) {
        const { results: origMedia } = await env.DB.prepare(
          'SELECT id, media_url, media_type, filter_name FROM post_media WHERE post_id = ? ORDER BY sort_order ASC',
        )
          .bind(repostOrig.id)
          .all();
        repostOf = {
          id: repostOrig.id,
          caption: repostOrig.caption,
          author: {
            id: repostOrig.author_id,
            username: repostOrig.author_username,
            displayName: repostOrig.author_display_name,
            avatarUrl: repostOrig.author_avatar_url,
            isVerified: Boolean(repostOrig.author_verified),
          },
          media: origMedia,
        };
      }

      return {
        id: p.id,
        caption: p.caption,
        location: p.location,
        category: p.category,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        author: {
          id: p.author_id,
          username: p.author_username,
          displayName: p.author_display_name,
          avatarUrl: p.author_avatar_url,
          isVerified: Boolean(p.author_verified),
        },
        media: mediaRes.results,
        likesCount: likesRow?.c || 0,
        commentsCount: commentsRow?.c || 0,
        repostsCount: repostsRow?.c || 0,
        isLiked: Boolean(isLikedRow),
        isSaved: Boolean(isSavedRow),
        repostOf,
      };
    }),
  );
}

export function registerSocialRoutes(router: WorkerRouter) {
  router.get(
    '/api/profiles',
    withOptionalAuth(async (rc) => {
      const viewerId = rc.auth?.userId;
      const { results: rows } = await rc.env.DB.prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count,
          (SELECT COUNT(*) FROM follows f WHERE f.follower_id = p.id AND f.status = 'accepted') as following_count
         FROM profiles p
         WHERE p.is_suspended = 0
         ORDER BY followers_count DESC, p.created_at DESC
         LIMIT 30`,
      ).all<any>();

      const mapped = await Promise.all(
        rows.map(async (r) => {
          const rel = viewerId
            ? await rc.env.DB.prepare('SELECT status FROM follows WHERE follower_id = ? AND following_id = ?')
                .bind(viewerId, r.id)
                .first<{ status: string }>()
            : null;
          return {
            id: r.id,
            username: r.username,
            displayName: r.display_name,
            bio: r.bio,
            website: r.website,
            avatarUrl: r.avatar_url,
            coverUrl: r.cover_url,
            isPrivate: Boolean(r.is_private),
            isVerified: Boolean(r.is_verified),
            role: r.role,
            followersCount: r.followers_count,
            followingCount: r.following_count,
            followStatus: rel?.status || null,
          };
        }),
      );
      return json({ profiles: mapped });
    }),
  );

  router.get(
    '/api/profiles/:username',
    withOptionalAuth(async (rc) => {
      const username = String(rc.params.username || '').toLowerCase();
      const viewerId = rc.auth?.userId;
      const p = await rc.env.DB.prepare('SELECT * FROM profiles WHERE lower(username) = ? AND is_suspended = 0')
        .bind(username)
        .first<any>();
      if (!p) {
        return json({ error: 'Profile not found' }, 404);
      }

      if (viewerId) {
        const blocked = await rc.env.DB.prepare(
          'SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)',
        )
          .bind(p.id, viewerId, viewerId, p.id)
          .first();
        if (blocked && p.id !== viewerId) {
          return json({ error: 'This profile is unavailable.' }, 403);
        }
      }

      const [followersRow, followingRow, likesTotalRow, rel] = await Promise.all([
        rc.env.DB.prepare("SELECT COUNT(*) as c FROM follows WHERE following_id = ? AND status = 'accepted'")
          .bind(p.id)
          .first<{ c: number }>(),
        rc.env.DB.prepare("SELECT COUNT(*) as c FROM follows WHERE follower_id = ? AND status = 'accepted'")
          .bind(p.id)
          .first<{ c: number }>(),
        rc.env.DB.prepare('SELECT COUNT(*) as c FROM likes l JOIN posts po ON po.id = l.post_id WHERE po.author_id = ?')
          .bind(p.id)
          .first<{ c: number }>(),
        viewerId
          ? rc.env.DB.prepare('SELECT status FROM follows WHERE follower_id = ? AND following_id = ?')
              .bind(viewerId, p.id)
              .first<{ status: string }>()
          : Promise.resolve(null),
      ]);

      const canViewContent = !p.is_private || viewerId === p.id || rel?.status === 'accepted';

      let posts: any[] = [];
      let reels: any[] = [];
      let savedPosts: any[] = [];
      let highlights: any[] = [];

      if (canViewContent) {
        const [rawPostsRes, reelsRes, highlightsRes] = await Promise.all([
          rc.env.DB.prepare(
            `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
             FROM posts po JOIN profiles pr ON pr.id = po.author_id
             WHERE po.author_id = ? AND po.is_archived = 0
             ORDER BY po.created_at DESC`,
          )
            .bind(p.id)
            .all<any>(),
          rc.env.DB.prepare(
            `SELECT r.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
             FROM reels r JOIN profiles pr ON pr.id = r.author_id
             WHERE r.author_id = ?
             ORDER BY r.created_at DESC`,
          )
            .bind(p.id)
            .all<any>(),
          rc.env.DB.prepare('SELECT * FROM story_highlights WHERE user_id = ? ORDER BY created_at DESC').bind(p.id).all<any>(),
        ]);

        posts = await hydratePosts(rc.env, rawPostsRes.results, viewerId);
        reels = reelsRes.results;
        highlights = highlightsRes.results;

        if (viewerId === p.id) {
          const { results: rawSaved } = await rc.env.DB.prepare(
            `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
             FROM saved_posts sp
             JOIN posts po ON po.id = sp.post_id
             JOIN profiles pr ON pr.id = po.author_id
             WHERE sp.user_id = ?
             ORDER BY sp.created_at DESC`,
          )
            .bind(p.id)
            .all<any>();
          savedPosts = await hydratePosts(rc.env, rawSaved, viewerId);
        }
      }

      const [followersListRes, followingListRes] = await Promise.all([
        rc.env.DB.prepare(
          `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
           FROM follows f JOIN profiles pr ON pr.id = f.follower_id
           WHERE f.following_id = ? AND f.status = 'accepted' LIMIT 50`,
        )
          .bind(p.id)
          .all(),
        rc.env.DB.prepare(
          `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
           FROM follows f JOIN profiles pr ON pr.id = f.following_id
           WHERE f.follower_id = ? AND f.status = 'accepted' LIMIT 50`,
        )
          .bind(p.id)
          .all(),
      ]);

      return json({
        profile: {
          id: p.id,
          username: p.username,
          displayName: p.display_name,
          bio: p.bio,
          website: p.website,
          avatarUrl: p.avatar_url,
          coverUrl: p.cover_url,
          isPrivate: Boolean(p.is_private),
          isVerified: Boolean(p.is_verified),
          role: p.role,
          followersCount: followersRow?.c || 0,
          followingCount: followingRow?.c || 0,
          likesTotal: likesTotalRow?.c || 0,
          followStatus: rel?.status || null,
          canViewContent,
        },
        posts,
        reels,
        savedPosts,
        highlights,
        followersList: followersListRes.results,
        followingList: followingListRes.results,
      });
    }),
  );

  router.patch(
    '/api/profiles/me',
    withAuth(async (rc) => {
      const { displayName, bio, website, avatarUrl, coverUrl, isPrivate, username } = await readJson(rc.request);
      const userId = rc.auth!.userId;

      if (username !== undefined) {
        const clean = String(username).trim().toLowerCase();
        if (!/^[a-z0-9_]{3,30}$/.test(clean)) {
          return json({ error: 'Invalid username format.' }, 400);
        }
        const taken = await rc.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ? AND id <> ?')
          .bind(clean, userId)
          .first();
        if (taken) {
          return json({ error: 'Username already taken.' }, 409);
        }
        await rc.env.DB.prepare('UPDATE profiles SET username = ? WHERE id = ?').bind(clean, userId).run();
      }

      await rc.env.DB.prepare(
        `UPDATE profiles
         SET display_name = COALESCE(?, display_name),
             bio = COALESCE(?, bio),
             website = COALESCE(?, website),
             avatar_url = COALESCE(?, avatar_url),
             cover_url = COALESCE(?, cover_url),
             is_private = COALESCE(?, is_private),
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(
          displayName !== undefined ? String(displayName).slice(0, 80) : null,
          bio !== undefined ? String(bio).slice(0, 400) : null,
          website !== undefined ? String(website).slice(0, 200) : null,
          avatarUrl !== undefined ? String(avatarUrl) : null,
          coverUrl !== undefined ? String(coverUrl) : null,
          isPrivate !== undefined ? (isPrivate ? 1 : 0) : null,
          userId,
        )
        .run();

      const updated = await rc.env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(userId).first();
      return json({ profile: updated });
    }),
  );

  router.patch(
    '/api/settings',
    withAuth(async (rc) => {
      const { theme, showOnlineStatus, showLastSeen, allowMessageRequests, pushNotifications, storyPrivacy } = await readJson(
        rc.request,
      );
      await rc.env.DB.prepare(
        `UPDATE user_settings
         SET theme = COALESCE(?, theme),
             show_online_status = COALESCE(?, show_online_status),
             show_last_seen = COALESCE(?, show_last_seen),
             allow_message_requests = COALESCE(?, allow_message_requests),
             push_notifications = COALESCE(?, push_notifications),
             story_privacy = COALESCE(?, story_privacy),
             updated_at = datetime('now')
         WHERE user_id = ?`,
      )
        .bind(
          theme === 'light' || theme === 'dark' ? theme : null,
          showOnlineStatus !== undefined ? (showOnlineStatus ? 1 : 0) : null,
          showLastSeen !== undefined ? (showLastSeen ? 1 : 0) : null,
          allowMessageRequests !== undefined ? (allowMessageRequests ? 1 : 0) : null,
          pushNotifications !== undefined ? (pushNotifications ? 1 : 0) : null,
          ['everyone', 'followers', 'close_friends'].includes(storyPrivacy) ? storyPrivacy : null,
          rc.auth!.userId,
        )
        .run();
      return json({ ok: true });
    }),
  );

  router.post(
    '/api/profiles/:id/follow',
    withAuth(async (rc) => {
      const targetId = String(rc.params.id);
      const actorId = rc.auth!.userId;
      if (targetId === actorId) {
        return json({ error: 'Cannot follow yourself.' }, 400);
      }

      const target = await rc.env.DB.prepare('SELECT id, is_private, display_name FROM profiles WHERE id = ?')
        .bind(targetId)
        .first<any>();
      if (!target) {
        return json({ error: 'User not found.' }, 404);
      }

      const existing = await rc.env.DB.prepare('SELECT id, status FROM follows WHERE follower_id = ? AND following_id = ?')
        .bind(actorId, targetId)
        .first<{ id: string; status: string }>();

      if (existing) {
        await rc.env.DB.prepare('DELETE FROM follows WHERE id = ?').bind(existing.id).run();
        return json({ followStatus: null });
      }

      const status = target.is_private ? 'pending' : 'accepted';
      await rc.env.DB.prepare('INSERT INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, ?)')
        .bind(crypto.randomUUID(), actorId, targetId, status)
        .run();

      await createNotification(
        rc.env,
        rc.ctx,
        targetId,
        actorId,
        status === 'pending' ? 'follow_request' : 'follow',
        actorId,
        status === 'pending' ? 'Follow request' : 'New follower',
        status === 'pending' ? `${rc.auth!.username} requested to follow you` : `@${rc.auth!.username} started following you`,
      );

      return json({ followStatus: status });
    }),
  );

  router.get(
    '/api/follow-requests',
    withAuth(async (rc) => {
      const { results: requests } = await rc.env.DB.prepare(
        `SELECT f.id, pr.id as user_id, pr.username, pr.display_name, pr.avatar_url, f.created_at
         FROM follows f JOIN profiles pr ON pr.id = f.follower_id
         WHERE f.following_id = ? AND f.status = 'pending'
         ORDER BY f.created_at DESC`,
      )
        .bind(rc.auth!.userId)
        .all();
      return json({ requests });
    }),
  );

  router.post(
    '/api/follow-requests/:followerId/respond',
    withAuth(async (rc) => {
      const body = await readJson(rc.request);
      const accept = Boolean(body?.accept);
      const followerId = String(rc.params.followerId);
      if (accept) {
        await rc.env.DB.prepare("UPDATE follows SET status = 'accepted' WHERE follower_id = ? AND following_id = ?")
          .bind(followerId, rc.auth!.userId)
          .run();
        await createNotification(
          rc.env,
          rc.ctx,
          followerId,
          rc.auth!.userId,
          'follow',
          rc.auth!.userId,
          'Request accepted',
          `@${rc.auth!.username} accepted your follow request`,
        );
      } else {
        await rc.env.DB.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?')
          .bind(followerId, rc.auth!.userId)
          .run();
      }
      return json({ ok: true });
    }),
  );

  router.post(
    '/api/profiles/:id/block',
    withAuth(async (rc) => {
      const targetId = String(rc.params.id);
      const actorId = rc.auth!.userId;
      if (targetId === actorId) {
        return json({ error: 'Cannot block yourself.' }, 400);
      }
      const existing = await rc.env.DB.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
        .bind(actorId, targetId)
        .first<any>();
      if (existing) {
        await rc.env.DB.prepare('DELETE FROM blocks WHERE id = ?').bind(existing.id).run();
        return json({ blocked: false });
      }
      await rc.env.DB.batch([
        rc.env.DB.prepare('INSERT INTO blocks (id, blocker_id, blocked_id) VALUES (?, ?, ?)').bind(
          crypto.randomUUID(),
          actorId,
          targetId,
        ),
        rc.env.DB.prepare(
          'DELETE FROM follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)',
        ).bind(actorId, targetId, targetId, actorId),
      ]);
      return json({ blocked: true });
    }),
  );

  // POSTS & FEED
  router.get(
    '/api/posts',
    withOptionalAuth(async (rc) => {
      const feedType = String(rc.url.searchParams.get('feed') || 'for_you');
      const tag = String(rc.url.searchParams.get('tag') || '').trim().toLowerCase();
      const limit = Math.min(Number(rc.url.searchParams.get('limit') || 12), 50);
      const offset = Math.max(Number(rc.url.searchParams.get('offset') || 0), 0);
      const viewerId = rc.auth?.userId;

      let where = 'po.is_archived = 0 AND pr.is_suspended = 0';
      const params: any[] = [];

      if (viewerId) {
        where += ' AND po.author_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)';
        params.push(viewerId);
        where +=
          " AND (pr.is_private = 0 OR po.author_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = po.author_id AND f.status = 'accepted'))";
        params.push(viewerId, viewerId);
      } else {
        where += ' AND pr.is_private = 0';
      }

      if (feedType === 'following' && viewerId) {
        where +=
          " AND (po.author_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = po.author_id AND f.status = 'accepted'))";
        params.push(viewerId, viewerId);
      }

      if (tag) {
        where +=
          ' AND EXISTS (SELECT 1 FROM post_hashtags ph JOIN hashtags h ON h.id = ph.hashtag_id WHERE ph.post_id = po.id AND lower(h.tag) = ?)';
        params.push(tag);
      }

      const orderBy =
        feedType === 'suggested'
          ? '(SELECT COUNT(*) FROM likes l WHERE l.post_id = po.id) DESC, po.created_at DESC'
          : 'po.created_at DESC';

      const { results: rows } = await rc.env.DB.prepare(
        `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
         FROM posts po
         JOIN profiles pr ON pr.id = po.author_id
         WHERE ${where}
         ORDER BY ${orderBy}
         LIMIT ? OFFSET ?`,
      )
        .bind(...params, limit + 1, offset)
        .all<any>();

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      return json({ posts: await hydratePosts(rc.env, sliced, viewerId), hasMore });
    }),
  );

  router.post(
    '/api/posts',
    withAuth(async (rc) => {
      const { caption, location, category, media } = await readJson(rc.request);
      const cleanCaption = String(caption || '').trim().slice(0, 2200);
      const mediaList = Array.isArray(media) ? media : [];

      if (!cleanCaption && mediaList.length === 0) {
        return json({ error: 'Add a caption or at least one photo/video.' }, 400);
      }

      const postId = `post_${crypto.randomUUID()}`;
      await rc.env.DB.prepare(
        `INSERT INTO posts (id, author_id, caption, location, category)
         VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(postId, rc.auth!.userId, cleanCaption, String(location || '').slice(0, 120), String(category || 'creative').slice(0, 40))
        .run();

      for (let idx = 0; idx < mediaList.length; idx++) {
        const m = mediaList[idx];
        if (!m?.url) continue;
        await rc.env.DB.prepare(
          `INSERT INTO post_media (id, post_id, media_url, media_type, filter_name, aspect_ratio, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            crypto.randomUUID(),
            postId,
            String(m.url),
            m.type === 'video' ? 'video' : 'image',
            String(m.filter || 'normal'),
            String(m.aspectRatio || '4:5'),
            idx,
          )
          .run();
      }

      const tags = Array.from(new Set((cleanCaption.match(/#([a-zA-Z0-9_]+)/g) || []).map((t) => t.slice(1).toLowerCase())));
      for (const tag of tags) {
        const tagId = `tag_${tag}`;
        await rc.env.DB.prepare(
          `INSERT INTO hashtags (id, tag, usage_count) VALUES (?, ?, 1)
           ON CONFLICT(tag) DO UPDATE SET usage_count = usage_count + 1`,
        )
          .bind(tagId, tag)
          .run();
        await rc.env.DB.prepare('INSERT OR IGNORE INTO post_hashtags (post_id, hashtag_id) VALUES (?, ?)')
          .bind(postId, tagId)
          .run();
      }

      const mentions = Array.from(new Set((cleanCaption.match(/@([a-zA-Z0-9_]+)/g) || []).map((m) => m.slice(1).toLowerCase())));
      for (const username of mentions) {
        const mentioned = await rc.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ?')
          .bind(username)
          .first<{ id: string }>();
        if (mentioned) {
          await rc.env.DB.prepare('INSERT INTO mentions (id, mentioned_user_id, actor_id, post_id) VALUES (?, ?, ?, ?)')
            .bind(crypto.randomUUID(), mentioned.id, rc.auth!.userId, postId)
            .run();
          await createNotification(
            rc.env,
            rc.ctx,
            mentioned.id,
            rc.auth!.userId,
            'mention',
            postId,
            'Mentioned you',
            `@${rc.auth!.username} mentioned you in a post`,
          );
        }
      }

      const created = await rc.env.DB.prepare(
        `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
         FROM posts po JOIN profiles pr ON pr.id = po.author_id WHERE po.id = ?`,
      )
        .bind(postId)
        .first();
      const [post] = await hydratePosts(rc.env, [created], rc.auth!.userId);
      return json({ post }, 201);
    }),
  );

  router.patch(
    '/api/posts/:id',
    withAuth(async (rc) => {
      const postId = String(rc.params.id);
      const existing = await rc.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
        .bind(postId)
        .first<{ author_id: string }>();
      if (!existing) {
        return json({ error: 'Post not found.' }, 404);
      }
      if (existing.author_id !== rc.auth!.userId) {
        return json({ error: 'Only the author can edit this post.' }, 403);
      }
      const body = await readJson(rc.request);
      const caption = String(body?.caption || '').slice(0, 2200);
      const location = String(body?.location || '').slice(0, 120);
      await rc.env.DB.prepare("UPDATE posts SET caption = ?, location = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(caption, location, postId)
        .run();
      return json({ ok: true });
    }),
  );

  router.delete(
    '/api/posts/:id',
    withAuth(async (rc) => {
      const postId = String(rc.params.id);
      const existing = await rc.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
        .bind(postId)
        .first<{ author_id: string }>();
      if (!existing) {
        return json({ error: 'Post not found.' }, 404);
      }
      if (existing.author_id !== rc.auth!.userId && rc.auth!.role !== 'admin') {
        return json({ error: 'Permission denied.' }, 403);
      }
      await rc.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(postId).run();
      return json({ ok: true });
    }),
  );

  router.post(
    '/api/posts/:id/like',
    withAuth(async (rc) => {
      const postId = String(rc.params.id);
      const userId = rc.auth!.userId;
      const post = await rc.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
        .bind(postId)
        .first<{ author_id: string }>();
      if (!post) {
        return json({ error: 'Post not found.' }, 404);
      }
      const existing = await rc.env.DB.prepare('SELECT id FROM likes WHERE post_id = ? AND user_id = ?')
        .bind(postId, userId)
        .first<{ id: string }>();
      if (existing) {
        await rc.env.DB.prepare('DELETE FROM likes WHERE id = ?').bind(existing.id).run();
      } else {
        await rc.env.DB.prepare('INSERT INTO likes (id, user_id, post_id) VALUES (?, ?, ?)')
          .bind(crypto.randomUUID(), userId, postId)
          .run();
        await createNotification(rc.env, rc.ctx, post.author_id, userId, 'like', postId, 'Post liked', `@${rc.auth!.username} liked your post`);
      }
      const likesRow = await rc.env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?')
        .bind(postId)
        .first<{ c: number }>();
      return json({ liked: !existing, likesCount: likesRow?.c || 0 });
    }),
  );

  router.post(
    '/api/posts/:id/save',
    withAuth(async (rc) => {
      const postId = String(rc.params.id);
      const userId = rc.auth!.userId;
      const existing = await rc.env.DB.prepare('SELECT id FROM saved_posts WHERE post_id = ? AND user_id = ?')
        .bind(postId, userId)
        .first<{ id: string }>();
      if (existing) {
        await rc.env.DB.prepare('DELETE FROM saved_posts WHERE id = ?').bind(existing.id).run();
        return json({ saved: false });
      }
      await rc.env.DB.prepare('INSERT INTO saved_posts (id, user_id, post_id) VALUES (?, ?, ?)')
        .bind(crypto.randomUUID(), userId, postId)
        .run();
      return json({ saved: true });
    }),
  );

  router.post(
    '/api/posts/:id/repost',
    withAuth(async (rc) => {
      const origId = String(rc.params.id);
      const orig = await rc.env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(origId).first<any>();
      if (!orig) {
        return json({ error: 'Original post not found.' }, 404);
      }
      const body = await readJson(rc.request);
      const newId = `post_${crypto.randomUUID()}`;
      const note = String(body?.caption || '').trim().slice(0, 400);
      await rc.env.DB.prepare('INSERT INTO posts (id, author_id, caption, category, repost_of_id) VALUES (?, ?, ?, ?, ?)')
        .bind(newId, rc.auth!.userId, note || `Reposted from @${orig.author_id}`, orig.category, orig.id)
        .run();
      await createNotification(rc.env, rc.ctx, orig.author_id, rc.auth!.userId, 'repost', newId, 'Post reposted', `@${rc.auth!.username} reposted your post`);
      return json({ ok: true, id: newId }, 201);
    }),
  );

  router.get('/api/posts/:id/comments', async (rc) => {
    const postId = String(rc.params.id);
    const { results: rows } = await rc.env.DB.prepare(
      `SELECT c.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
       FROM comments c JOIN profiles pr ON pr.id = c.author_id
       WHERE c.post_id = ?
       ORDER BY c.created_at ASC`,
    )
      .bind(postId)
      .all<any>();

    return json({
      comments: rows.map((c) => ({
        id: c.id,
        postId: c.post_id,
        parentId: c.parent_id,
        body: c.body,
        createdAt: c.created_at,
        author: {
          id: c.author_id,
          username: c.username,
          displayName: c.display_name,
          avatarUrl: c.avatar_url,
          isVerified: Boolean(c.is_verified),
        },
      })),
    });
  });

  router.post(
    '/api/posts/:id/comments',
    withAuth(async (rc) => {
      const postId = String(rc.params.id);
      const reqBody = await readJson(rc.request);
      const body = String(reqBody?.body || '').trim().slice(0, 1000);
      const parentId = reqBody?.parentId ? String(reqBody.parentId) : null;
      if (!body) {
        return json({ error: 'Comment cannot be empty.' }, 400);
      }
      const post = await rc.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
        .bind(postId)
        .first<{ author_id: string }>();
      if (!post) {
        return json({ error: 'Post not found.' }, 404);
      }
      const id = crypto.randomUUID();
      await rc.env.DB.prepare('INSERT INTO comments (id, author_id, post_id, parent_id, body) VALUES (?, ?, ?, ?, ?)')
        .bind(id, rc.auth!.userId, postId, parentId, body)
        .run();
      await createNotification(
        rc.env,
        rc.ctx,
        post.author_id,
        rc.auth!.userId,
        'comment',
        postId,
        'New comment',
        `@${rc.auth!.username}: "${body.slice(0, 80)}"`,
      );
      return json({ ok: true, id }, 201);
    }),
  );

  router.post(
    '/api/reports',
    withAuth(async (rc) => {
      const { targetType, targetId, reason } = await readJson(rc.request);
      if (!targetType || !targetId || !reason) {
        return json({ error: 'Target and reason are required.' }, 400);
      }
      const id = crypto.randomUUID();
      await rc.env.DB.prepare('INSERT INTO reports (id, reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?, ?)')
        .bind(id, rc.auth!.userId, String(targetType), String(targetId), String(reason).slice(0, 500))
        .run();
      return json({ ok: true, id }, 201);
    }),
  );

  // STORIES & CLOSE FRIENDS & HIGHLIGHTS
  router.get(
    '/api/stories',
    withOptionalAuth(async (rc) => {
      const viewerId = rc.auth?.userId;
      const { results: rows } = await rc.env.DB.prepare(
        `SELECT s.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
         FROM stories s JOIN profiles pr ON pr.id = s.author_id
         WHERE s.expires_at > datetime('now') AND pr.is_suspended = 0
         ORDER BY s.created_at DESC`,
      ).all<any>();

      const visible: any[] = [];
      for (const s of rows) {
        if (s.privacy !== 'close_friends') {
          visible.push(s);
          continue;
        }
        if (!viewerId) continue;
        if (s.author_id === viewerId) {
          visible.push(s);
          continue;
        }
        const isFriend = await rc.env.DB.prepare('SELECT 1 FROM close_friends WHERE user_id = ? AND friend_id = ?')
          .bind(s.author_id, viewerId)
          .first();
        if (isFriend) visible.push(s);
      }

      const hydrated = await Promise.all(
        visible.map(async (s) => {
          const [viewersRes, voteRowsRes, myVoteRow, answersRes, viewedRow] = await Promise.all([
            rc.env.DB.prepare(
              `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, sv.viewed_at
               FROM story_views sv JOIN profiles pr ON pr.id = sv.viewer_id
               WHERE sv.story_id = ? ORDER BY sv.viewed_at DESC`,
            )
              .bind(s.id)
              .all(),
            rc.env.DB.prepare('SELECT option_index, COUNT(*) as c FROM story_poll_votes WHERE story_id = ? GROUP BY option_index')
              .bind(s.id)
              .all<{ option_index: number; c: number }>(),
            viewerId
              ? rc.env.DB.prepare('SELECT option_index FROM story_poll_votes WHERE story_id = ? AND user_id = ?')
                  .bind(s.id, viewerId)
                  .first<{ option_index: number }>()
              : Promise.resolve(null),
            rc.env.DB.prepare(
              `SELECT sqa.id, sqa.answer_text, pr.username, pr.display_name
               FROM story_question_answers sqa JOIN profiles pr ON pr.id = sqa.user_id
               WHERE sqa.story_id = ? ORDER BY sqa.created_at DESC`,
            )
              .bind(s.id)
              .all(),
            viewerId
              ? rc.env.DB.prepare('SELECT 1 FROM story_views WHERE story_id = ? AND viewer_id = ?').bind(s.id, viewerId).first()
              : Promise.resolve(null),
          ]);

          const pollOptions = JSON.parse(s.poll_options_json || '[]') as string[];
          const pollCounts = pollOptions.map((_, idx) => voteRowsRes.results.find((v) => v.option_index === idx)?.c || 0);

          return {
            id: s.id,
            mediaUrl: s.media_url,
            mediaType: s.media_type,
            caption: s.caption,
            musicTitle: s.music_title,
            overlays: JSON.parse(s.overlays_json || '[]'),
            pollQuestion: s.poll_question,
            pollOptions,
            pollCounts,
            myVote: myVoteRow?.option_index ?? null,
            questionPrompt: s.question_prompt,
            questionAnswers: answersRes.results,
            privacy: s.privacy,
            expiresAt: s.expires_at,
            createdAt: s.created_at,
            viewed: Boolean(viewedRow),
            viewersCount: viewersRes.results.length,
            viewers: viewerId === s.author_id ? viewersRes.results : [],
            author: {
              id: s.author_id,
              username: s.username,
              displayName: s.display_name,
              avatarUrl: s.avatar_url,
              isVerified: Boolean(s.is_verified),
            },
          };
        }),
      );

      return json({ stories: hydrated });
    }),
  );

  router.post(
    '/api/stories',
    withAuth(async (rc) => {
      const { mediaUrl, mediaType, caption, musicTitle, overlays, pollQuestion, pollOptions, questionPrompt, privacy } =
        await readJson(rc.request);
      if (!mediaUrl) {
        return json({ error: 'Story media is required.' }, 400);
      }
      const id = `story_${crypto.randomUUID()}`;
      await rc.env.DB.prepare(
        `INSERT INTO stories (id, author_id, media_url, media_type, caption, music_title, overlays_json, poll_question, poll_options_json, question_prompt, privacy, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'))`,
      )
        .bind(
          id,
          rc.auth!.userId,
          String(mediaUrl),
          mediaType === 'video' ? 'video' : 'image',
          String(caption || '').slice(0, 300),
          String(musicTitle || '').slice(0, 120),
          JSON.stringify(Array.isArray(overlays) ? overlays : []),
          String(pollQuestion || '').slice(0, 160),
          JSON.stringify(Array.isArray(pollOptions) ? pollOptions.slice(0, 4) : []),
          String(questionPrompt || '').slice(0, 160),
          privacy === 'close_friends' ? 'close_friends' : 'everyone',
        )
        .run();
      return json({ ok: true, id }, 201);
    }),
  );

  router.post(
    '/api/stories/:id/view',
    withAuth(async (rc) => {
      await rc.env.DB.prepare('INSERT OR IGNORE INTO story_views (id, story_id, viewer_id) VALUES (?, ?, ?)')
        .bind(crypto.randomUUID(), String(rc.params.id), rc.auth!.userId)
        .run();
      return json({ ok: true });
    }),
  );

  router.post(
    '/api/stories/:id/react',
    withAuth(async (rc) => {
      const storyId = String(rc.params.id);
      const body = await readJson(rc.request);
      const emoji = String(body?.emoji || '💜').slice(0, 8);
      const story = await rc.env.DB.prepare('SELECT author_id FROM stories WHERE id = ?')
        .bind(storyId)
        .first<{ author_id: string }>();
      if (!story) {
        return json({ error: 'Story not found' }, 404);
      }
      await rc.env.DB.prepare('INSERT INTO story_reactions (id, story_id, user_id, emoji) VALUES (?, ?, ?, ?)')
        .bind(crypto.randomUUID(), storyId, rc.auth!.userId, emoji)
        .run();
      await createNotification(
        rc.env,
        rc.ctx,
        story.author_id,
        rc.auth!.userId,
        'story_reply',
        storyId,
        'Story reaction',
        `@${rc.auth!.username} reacted ${emoji} to your story`,
      );
      return json({ ok: true });
    }),
  );

  router.post(
    '/api/stories/:id/poll',
    withAuth(async (rc) => {
      const storyId = String(rc.params.id);
      const body = await readJson(rc.request);
      const optionIndex = Number(body?.optionIndex ?? 0);
      await rc.env.DB.prepare(
        `INSERT INTO story_poll_votes (id, story_id, user_id, option_index) VALUES (?, ?, ?, ?)
         ON CONFLICT(story_id, user_id) DO UPDATE SET option_index = excluded.option_index`,
      )
        .bind(crypto.randomUUID(), storyId, rc.auth!.userId, optionIndex)
        .run();
      return json({ ok: true });
    }),
  );

  router.post(
    '/api/stories/:id/question',
    withAuth(async (rc) => {
      const storyId = String(rc.params.id);
      const body = await readJson(rc.request);
      const answer = String(body?.answer || '').trim().slice(0, 300);
      if (!answer) {
        return json({ error: 'Answer cannot be empty.' }, 400);
      }
      await rc.env.DB.prepare('INSERT INTO story_question_answers (id, story_id, user_id, answer_text) VALUES (?, ?, ?, ?)')
        .bind(crypto.randomUUID(), storyId, rc.auth!.userId, answer)
        .run();
      return json({ ok: true }, 201);
    }),
  );

  router.post(
    '/api/highlights',
    withAuth(async (rc) => {
      const { title, coverUrl, storyIds } = await readJson(rc.request);
      const cleanTitle = String(title || '').trim().slice(0, 40);
      if (!cleanTitle) {
        return json({ error: 'Highlight title is required.' }, 400);
      }
      const id = `hl_${crypto.randomUUID()}`;
      await rc.env.DB.prepare('INSERT INTO story_highlights (id, user_id, title, cover_url, story_ids_json) VALUES (?, ?, ?, ?, ?)')
        .bind(id, rc.auth!.userId, cleanTitle, String(coverUrl || ''), JSON.stringify(Array.isArray(storyIds) ? storyIds : []))
        .run();
      return json({ ok: true, id }, 201);
    }),
  );

  router.get(
    '/api/close-friends',
    withAuth(async (rc) => {
      const { results: closeFriends } = await rc.env.DB.prepare(
        `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url
         FROM close_friends cf JOIN profiles pr ON pr.id = cf.friend_id
         WHERE cf.user_id = ?`,
      )
        .bind(rc.auth!.userId)
        .all();
      return json({ closeFriends });
    }),
  );

  router.post(
    '/api/close-friends/:friendId',
    withAuth(async (rc) => {
      const friendId = String(rc.params.friendId);
      const existing = await rc.env.DB.prepare('SELECT id FROM close_friends WHERE user_id = ? AND friend_id = ?')
        .bind(rc.auth!.userId, friendId)
        .first<any>();
      if (existing) {
        await rc.env.DB.prepare('DELETE FROM close_friends WHERE id = ?').bind(existing.id).run();
        return json({ isCloseFriend: false });
      }
      await rc.env.DB.prepare('INSERT INTO close_friends (id, user_id, friend_id) VALUES (?, ?, ?)')
        .bind(crypto.randomUUID(), rc.auth!.userId, friendId)
        .run();
      return json({ isCloseFriend: true });
    }),
  );

  // SHORTS / REELS
  router.get(
    '/api/reels',
    withOptionalAuth(async (rc) => {
      const viewerId = rc.auth?.userId;
      const { results: rows } = await rc.env.DB.prepare(
        `SELECT r.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
         FROM reels r JOIN profiles pr ON pr.id = r.author_id
         WHERE pr.is_suspended = 0
         ORDER BY r.created_at DESC`,
      ).all<any>();

      const mapped = await Promise.all(
        rows.map(async (r) => {
          const [likesRow, commentsRow, likedRow, savedRow] = await Promise.all([
            rc.env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE reel_id = ?').bind(r.id).first<{ c: number }>(),
            rc.env.DB.prepare('SELECT COUNT(*) as c FROM comments WHERE reel_id = ?').bind(r.id).first<{ c: number }>(),
            viewerId
              ? rc.env.DB.prepare('SELECT 1 FROM likes WHERE reel_id = ? AND user_id = ?').bind(r.id, viewerId).first()
              : Promise.resolve(null),
            viewerId
              ? rc.env.DB.prepare('SELECT 1 FROM saved_posts WHERE reel_id = ? AND user_id = ?').bind(r.id, viewerId).first()
              : Promise.resolve(null),
          ]);
          return {
            id: r.id,
            videoUrl: r.video_url,
            posterUrl: r.poster_url,
            caption: r.caption,
            soundName: r.sound_name,
            trimStart: r.trim_start,
            trimEnd: r.trim_end,
            durationSeconds: r.duration_seconds,
            viewsCount: r.views_count,
            repostsCount: r.reposts_count,
            likesCount: likesRow?.c || 0,
            commentsCount: commentsRow?.c || 0,
            isLiked: Boolean(likedRow),
            isSaved: Boolean(savedRow),
            createdAt: r.created_at,
            author: {
              id: r.author_id,
              username: r.username,
              displayName: r.display_name,
              avatarUrl: r.avatar_url,
              isVerified: Boolean(r.is_verified),
            },
          };
        }),
      );
      return json({ reels: mapped });
    }),
  );

  router.post(
    '/api/reels',
    withAuth(async (rc) => {
      const { videoUrl, posterUrl, caption, soundName, trimStart, trimEnd, durationSeconds } = await readJson(rc.request);
      if (!videoUrl && !posterUrl) {
        return json({ error: 'Video or visual frame is required for Shorts.' }, 400);
      }
      const id = `reel_${crypto.randomUUID()}`;
      await rc.env.DB.prepare(
        `INSERT INTO reels (id, author_id, video_url, poster_url, caption, sound_name, trim_start, trim_end, duration_seconds)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          rc.auth!.userId,
          String(videoUrl || ''),
          String(posterUrl || ''),
          String(caption || '').slice(0, 1000),
          String(soundName || 'Original Audio').slice(0, 120),
          Number(trimStart || 0),
          Number(trimEnd || 0),
          Number(durationSeconds || 15),
        )
        .run();
      return json({ ok: true, id }, 201);
    }),
  );

  router.post(
    '/api/reels/:id/view',
    withOptionalAuth(async (rc) => {
      const reelId = String(rc.params.id);
      await rc.env.DB.batch([
        rc.env.DB.prepare('INSERT INTO reel_views (id, reel_id, viewer_id) VALUES (?, ?, ?)').bind(
          crypto.randomUUID(),
          reelId,
          rc.auth?.userId || null,
        ),
        rc.env.DB.prepare('UPDATE reels SET views_count = views_count + 1 WHERE id = ?').bind(reelId),
      ]);
      const row = await rc.env.DB.prepare('SELECT views_count FROM reels WHERE id = ?')
        .bind(reelId)
        .first<{ views_count: number }>();
      return json({ viewsCount: row?.views_count || 0 });
    }),
  );

  router.post(
    '/api/reels/:id/like',
    withAuth(async (rc) => {
      const reelId = String(rc.params.id);
      const userId = rc.auth!.userId;
      const existing = await rc.env.DB.prepare('SELECT id FROM likes WHERE reel_id = ? AND user_id = ?')
        .bind(reelId, userId)
        .first<{ id: string }>();
      if (existing) {
        await rc.env.DB.prepare('DELETE FROM likes WHERE id = ?').bind(existing.id).run();
      } else {
        await rc.env.DB.prepare('INSERT INTO likes (id, user_id, reel_id) VALUES (?, ?, ?)')
          .bind(crypto.randomUUID(), userId, reelId)
          .run();
      }
      const row = await rc.env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE reel_id = ?')
        .bind(reelId)
        .first<{ c: number }>();
      return json({ liked: !existing, likesCount: row?.c || 0 });
    }),
  );

  router.post(
    '/api/reels/:id/save',
    withAuth(async (rc) => {
      const reelId = String(rc.params.id);
      const userId = rc.auth!.userId;
      const existing = await rc.env.DB.prepare('SELECT id FROM saved_posts WHERE reel_id = ? AND user_id = ?')
        .bind(reelId, userId)
        .first<{ id: string }>();
      if (existing) {
        await rc.env.DB.prepare('DELETE FROM saved_posts WHERE id = ?').bind(existing.id).run();
        return json({ saved: false });
      }
      await rc.env.DB.prepare('INSERT INTO saved_posts (id, user_id, reel_id) VALUES (?, ?, ?)')
        .bind(crypto.randomUUID(), userId, reelId)
        .run();
      return json({ saved: true });
    }),
  );

  router.post(
    '/api/reels/:id/repost',
    withAuth(async (rc) => {
      const reelId = String(rc.params.id);
      await rc.env.DB.prepare('UPDATE reels SET reposts_count = reposts_count + 1 WHERE id = ?').bind(reelId).run();
      const row = await rc.env.DB.prepare('SELECT reposts_count FROM reels WHERE id = ?')
        .bind(reelId)
        .first<{ reposts_count: number }>();
      return json({ repostsCount: row?.reposts_count || 0 });
    }),
  );

  router.get('/api/reels/:id/comments', async (rc) => {
    const reelId = String(rc.params.id);
    const { results: comments } = await rc.env.DB.prepare(
      `SELECT c.*, pr.username, pr.display_name, pr.avatar_url
       FROM comments c JOIN profiles pr ON pr.id = c.author_id
       WHERE c.reel_id = ? ORDER BY c.created_at ASC`,
    )
      .bind(reelId)
      .all();
    return json({ comments });
  });

  router.post(
    '/api/reels/:id/comments',
    withAuth(async (rc) => {
      const reelId = String(rc.params.id);
      const reqBody = await readJson(rc.request);
      const body = String(reqBody?.body || '').trim().slice(0, 600);
      if (!body) {
        return json({ error: 'Comment cannot be empty.' }, 400);
      }
      const id = crypto.randomUUID();
      await rc.env.DB.prepare('INSERT INTO comments (id, author_id, reel_id, body) VALUES (?, ?, ?, ?)')
        .bind(id, rc.auth!.userId, reelId, body)
        .run();
      return json({ ok: true, id }, 201);
    }),
  );

  // EXPLORE & SEARCH
  router.get(
    '/api/explore',
    withOptionalAuth(async (rc) => {
      const q = String(rc.url.searchParams.get('q') || '').trim().toLowerCase();
      const category = String(rc.url.searchParams.get('category') || '').trim();
      const viewerId = rc.auth?.userId;
      const cleanHash = q.replace(/^#/, '');

      let postWhere = 'po.is_archived = 0 AND pr.is_suspended = 0 AND pr.is_private = 0';
      const postParams: any[] = [];
      if (q) {
        postWhere += ' AND (lower(po.caption) LIKE ? OR lower(po.location) LIKE ? OR lower(pr.username) LIKE ?)';
        postParams.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
      if (category && category !== 'All') {
        postWhere += ' AND lower(po.category) = lower(?)';
        postParams.push(category);
      }

      const [usersRes, hashtagsRes, rawPostsRes, trendingSoundsRes] = await Promise.all([
        rc.env.DB.prepare(
          `SELECT p.id, p.username, p.display_name, p.bio, p.avatar_url, p.is_verified,
            (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count
           FROM profiles p
           WHERE p.is_suspended = 0 AND (? = '' OR lower(p.username) LIKE ? OR lower(p.display_name) LIKE ?)
           ORDER BY followers_count DESC
           LIMIT 16`,
        )
          .bind(q, `%${q}%`, `%${q}%`)
          .all<any>(),
        rc.env.DB.prepare(
          `SELECT tag, usage_count FROM hashtags
           WHERE (? = '' OR lower(tag) LIKE ?)
           ORDER BY usage_count DESC LIMIT 12`,
        )
          .bind(cleanHash, `%${cleanHash}%`)
          .all(),
        rc.env.DB.prepare(
          `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
           FROM posts po JOIN profiles pr ON pr.id = po.author_id
           WHERE ${postWhere}
           ORDER BY (SELECT COUNT(*) FROM likes l WHERE l.post_id = po.id) DESC, po.created_at DESC
           LIMIT 24`,
        )
          .bind(...postParams)
          .all<any>(),
        rc.env.DB.prepare(
          'SELECT sound_name as name, COUNT(*) as uses, SUM(views_count) as plays FROM reels GROUP BY sound_name ORDER BY plays DESC LIMIT 8',
        ).all(),
      ]);

      return json({
        users: usersRes.results.map((u) => ({
          id: u.id,
          username: u.username,
          displayName: u.display_name,
          bio: u.bio,
          avatarUrl: u.avatar_url,
          isVerified: Boolean(u.is_verified),
          followersCount: u.followers_count,
        })),
        hashtags: hashtagsRes.results,
        posts: await hydratePosts(rc.env, rawPostsRes.results, viewerId),
        trendingSounds: trendingSoundsRes.results,
      });
    }),
  );

  // NOTIFICATIONS
  router.get(
    '/api/notifications',
    withAuth(async (rc) => {
      const { results: rows } = await rc.env.DB.prepare(
        `SELECT n.*, pr.username as actor_username, pr.display_name as actor_display_name, pr.avatar_url as actor_avatar_url
         FROM notifications n
         LEFT JOIN profiles pr ON pr.id = n.actor_id
         WHERE n.recipient_id = ?
         ORDER BY n.created_at DESC
         LIMIT 60`,
      )
        .bind(rc.auth!.userId)
        .all<any>();

      return json({
        notifications: rows.map((n) => ({
          id: n.id,
          type: n.type,
          entityId: n.entity_id,
          title: n.title,
          body: n.body,
          isRead: Boolean(n.is_read),
          createdAt: n.created_at,
          actor: n.actor_id
            ? {
                id: n.actor_id,
                username: n.actor_username,
                displayName: n.actor_display_name,
                avatarUrl: n.actor_avatar_url,
              }
            : null,
        })),
      });
    }),
  );

  router.post(
    '/api/notifications/read-all',
    withAuth(async (rc) => {
      await rc.env.DB.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_id = ?')
        .bind(rc.auth!.userId)
        .run();
      return json({ ok: true });
    }),
  );
}
