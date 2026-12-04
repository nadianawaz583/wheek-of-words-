import { Hono } from 'hono';
import crypto from 'node:crypto';
import type { Env, HonoEnv } from '../types.ts';
import { isSafeMediaOrWebUrl, optionalAuth, pushRealtimeEvent, requireAuth } from '../auth.ts';

export const socialRoutes = new Hono<HonoEnv>();

async function createNotification(
  env: Env,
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

  await pushRealtimeEvent(env, {
    kind: 'push_user',
    userId: recipientId,
    payload: {
      type: 'notification:new',
      notification: {
        id,
        recipientId,
        actorId,
        type,
        entityId,
        title,
        body,
        isRead: false,
        createdAt: new Date().toISOString(),
        actor,
      },
    },
  });
}

async function hydratePosts(env: Env, rows: any[], viewerId?: string) {
  return Promise.all(
    rows.map(async (p) => {
      const mediaRes = await env.DB.prepare(
        'SELECT id, media_url, media_type, filter_name, aspect_ratio FROM post_media WHERE post_id = ? ORDER BY sort_order ASC',
      )
        .bind(p.id)
        .all();
      const likesRow = await env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').bind(p.id).first<{ c: number }>();
      const commentsRow = await env.DB.prepare('SELECT COUNT(*) as c FROM comments WHERE post_id = ?')
        .bind(p.id)
        .first<{ c: number }>();
      const repostsRow = await env.DB.prepare('SELECT COUNT(*) as c FROM posts WHERE repost_of_id = ?')
        .bind(p.id)
        .first<{ c: number }>();

      const isLiked = viewerId
        ? Boolean(await env.DB.prepare('SELECT 1 as ok FROM likes WHERE post_id = ? AND user_id = ?').bind(p.id, viewerId).first())
        : false;
      const isSaved = viewerId
        ? Boolean(
            await env.DB.prepare('SELECT 1 as ok FROM saved_posts WHERE post_id = ? AND user_id = ?').bind(p.id, viewerId).first(),
          )
        : false;

      let repostOf: any = null;
      if (p.repost_of_id) {
        const orig = await env.DB.prepare(
          `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
           FROM posts po JOIN profiles pr ON pr.id = po.author_id WHERE po.id = ?`,
        )
          .bind(p.repost_of_id)
          .first<any>();
        if (orig) {
          const origMedia = await env.DB.prepare(
            'SELECT id, media_url, media_type, filter_name FROM post_media WHERE post_id = ? ORDER BY sort_order ASC',
          )
            .bind(orig.id)
            .all();
          repostOf = {
            id: orig.id,
            caption: orig.caption,
            author: {
              id: orig.author_id,
              username: orig.author_username,
              displayName: orig.author_display_name,
              avatarUrl: orig.author_avatar_url,
              isVerified: Boolean(orig.author_verified),
            },
            media: origMedia.results || [],
          };
        }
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
        media: mediaRes.results || [],
        likesCount: Number(likesRow?.c || 0),
        commentsCount: Number(commentsRow?.c || 0),
        repostsCount: Number(repostsRow?.c || 0),
        isLiked,
        isSaved,
        repostOf,
      };
    }),
  );
}

// PROFILES & SETTINGS
socialRoutes.get('/profiles', optionalAuth, async (c) => {
  const viewerId = c.get('auth')?.userId;
  const rowsRes = await c.env.DB.prepare(
    `SELECT p.*,
      (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count,
      (SELECT COUNT(*) FROM follows f WHERE f.follower_id = p.id AND f.status = 'accepted') as following_count
     FROM profiles p
     WHERE p.is_suspended = 0
     ORDER BY followers_count DESC, p.created_at DESC
     LIMIT 30`,
  ).all<any>();

  const mapped = await Promise.all(
    (rowsRes.results || []).map(async (r) => {
      const rel = viewerId
        ? await envOrNullFollow(c.env, viewerId, r.id)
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
        followersCount: Number(r.followers_count || 0),
        followingCount: Number(r.following_count || 0),
        followStatus: rel?.status || null,
      };
    }),
  );
  return c.json({ profiles: mapped });
});

async function envOrNullFollow(env: Env, followerId: string, followingId: string) {
  return env.DB.prepare('SELECT status FROM follows WHERE follower_id = ? AND following_id = ?')
    .bind(followerId, followingId)
    .first<{ status: string }>();
}

socialRoutes.patch('/profiles/me', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { displayName, bio, website, avatarUrl, coverUrl, isPrivate, username } = body;

  if (website !== undefined && !isSafeMediaOrWebUrl(String(website))) {
    return c.json({ error: 'Website must use an http(s) URL.' }, 400);
  }
  if (avatarUrl !== undefined && !isSafeMediaOrWebUrl(String(avatarUrl))) {
    return c.json({ error: 'Invalid avatar URL.' }, 400);
  }
  if (coverUrl !== undefined && !isSafeMediaOrWebUrl(String(coverUrl))) {
    return c.json({ error: 'Invalid cover URL.' }, 400);
  }

  if (username !== undefined) {
    const clean = String(username).trim().toLowerCase();
    if (!/^[a-z0-9_]{3,30}$/.test(clean)) {
      return c.json({ error: 'Invalid username format.' }, 400);
    }
    const taken = await c.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ? AND id <> ?')
      .bind(clean, auth.userId)
      .first();
    if (taken) {
      return c.json({ error: 'Username already taken.' }, 409);
    }
    await c.env.DB.prepare('UPDATE profiles SET username = ? WHERE id = ?').bind(clean, auth.userId).run();
  }

  await c.env.DB.prepare(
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
      auth.userId,
    )
    .run();

  const updated = await c.env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(auth.userId).first();
  return c.json({ profile: updated });
});

socialRoutes.get('/profiles/:username', optionalAuth, async (c) => {
  const username = String(c.req.param('username') || '').toLowerCase();
  const viewerId = c.get('auth')?.userId;
  const p = await c.env.DB.prepare('SELECT * FROM profiles WHERE lower(username) = ? AND is_suspended = 0')
    .bind(username)
    .first<any>();
  if (!p) {
    return c.json({ error: 'Profile not found' }, 404);
  }

  if (viewerId) {
    const blocked = await c.env.DB.prepare(
      'SELECT 1 as ok FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)',
    )
      .bind(p.id, viewerId, viewerId, p.id)
      .first();
    if (blocked && p.id !== viewerId) {
      return c.json({ error: 'This profile is unavailable.' }, 403);
    }
  }

  const followersCountRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as c FROM follows WHERE following_id = ? AND status = 'accepted'",
  )
    .bind(p.id)
    .first<{ c: number }>();
  const followingCountRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as c FROM follows WHERE follower_id = ? AND status = 'accepted'",
  )
    .bind(p.id)
    .first<{ c: number }>();
  const likesTotalRow = await c.env.DB.prepare(
    'SELECT COUNT(*) as c FROM likes l JOIN posts po ON po.id = l.post_id WHERE po.author_id = ?',
  )
    .bind(p.id)
    .first<{ c: number }>();

  const rel = viewerId ? await envOrNullFollow(c.env, viewerId, p.id) : null;
  const canViewContent = !p.is_private || viewerId === p.id || rel?.status === 'accepted';

  let posts: any[] = [];
  let reels: any[] = [];
  let savedPosts: any[] = [];
  let highlights: any[] = [];

  if (canViewContent) {
    const rawPosts = await c.env.DB.prepare(
      `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
       FROM posts po JOIN profiles pr ON pr.id = po.author_id
       WHERE po.author_id = ? AND po.is_archived = 0
       ORDER BY po.created_at DESC`,
    )
      .bind(p.id)
      .all<any>();
    posts = await hydratePosts(c.env, rawPosts.results || [], viewerId);

    const reelsRes = await c.env.DB.prepare(
      `SELECT r.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
       FROM reels r JOIN profiles pr ON pr.id = r.author_id
       WHERE r.author_id = ?
       ORDER BY r.created_at DESC`,
    )
      .bind(p.id)
      .all<any>();
    reels = (reelsRes.results || []).map((r) => ({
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
      createdAt: r.created_at,
    }));

    const hlRes = await c.env.DB.prepare('SELECT * FROM story_highlights WHERE user_id = ? ORDER BY created_at DESC')
      .bind(p.id)
      .all();
    highlights = hlRes.results || [];

    if (viewerId === p.id) {
      const rawSaved = await c.env.DB.prepare(
        `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
         FROM saved_posts sp
         JOIN posts po ON po.id = sp.post_id
         JOIN profiles pr ON pr.id = po.author_id
         WHERE sp.user_id = ?
         ORDER BY sp.created_at DESC`,
      )
        .bind(p.id)
        .all<any>();
      savedPosts = await hydratePosts(c.env, rawSaved.results || [], viewerId);
    }
  }

  const followersListRes = await c.env.DB.prepare(
    `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
     FROM follows f JOIN profiles pr ON pr.id = f.follower_id
     WHERE f.following_id = ? AND f.status = 'accepted' LIMIT 50`,
  )
    .bind(p.id)
    .all();

  const followingListRes = await c.env.DB.prepare(
    `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
     FROM follows f JOIN profiles pr ON pr.id = f.following_id
     WHERE f.follower_id = ? AND f.status = 'accepted' LIMIT 50`,
  )
    .bind(p.id)
    .all();

  return c.json({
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
      followersCount: Number(followersCountRow?.c || 0),
      followingCount: Number(followingCountRow?.c || 0),
      likesTotal: Number(likesTotalRow?.c || 0),
      followStatus: rel?.status || null,
      canViewContent,
    },
    posts,
    reels,
    savedPosts,
    highlights,
    followersList: followersListRes.results || [],
    followingList: followingListRes.results || [],
  });
});

socialRoutes.patch('/settings', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { theme, showOnlineStatus, showLastSeen, allowMessageRequests, pushNotifications, storyPrivacy } = body;

  await c.env.DB.prepare(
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
      auth.userId,
    )
    .run();

  return c.json({ ok: true });
});

socialRoutes.post('/profiles/:id/follow', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const targetId = String(c.req.param('id'));
  if (targetId === auth.userId) {
    return c.json({ error: 'Cannot follow yourself.' }, 400);
  }

  const target = await c.env.DB.prepare('SELECT id, is_private, display_name FROM profiles WHERE id = ?')
    .bind(targetId)
    .first<any>();
  if (!target) {
    return c.json({ error: 'User not found.' }, 404);
  }

  const existing = await c.env.DB.prepare('SELECT id, status FROM follows WHERE follower_id = ? AND following_id = ?')
    .bind(auth.userId, targetId)
    .first<{ id: string; status: string }>();

  if (existing) {
    await c.env.DB.prepare('DELETE FROM follows WHERE id = ?').bind(existing.id).run();
    return c.json({ followStatus: null });
  }

  const status = target.is_private ? 'pending' : 'accepted';
  await c.env.DB.prepare('INSERT INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, ?)')
    .bind(crypto.randomUUID(), auth.userId, targetId, status)
    .run();

  await createNotification(
    c.env,
    targetId,
    auth.userId,
    status === 'pending' ? 'follow_request' : 'follow',
    auth.userId,
    status === 'pending' ? 'Follow request' : 'New follower',
    status === 'pending' ? `${auth.username} requested to follow you` : `@${auth.username} started following you`,
  );

  return c.json({ followStatus: status });
});

socialRoutes.get('/follow-requests', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const rowsRes = await c.env.DB.prepare(
    `SELECT f.id, pr.id as user_id, pr.username, pr.display_name, pr.avatar_url, f.created_at
     FROM follows f JOIN profiles pr ON pr.id = f.follower_id
     WHERE f.following_id = ? AND f.status = 'pending'
     ORDER BY f.created_at DESC`,
  )
    .bind(auth.userId)
    .all();
  return c.json({ requests: rowsRes.results || [] });
});

socialRoutes.post('/follow-requests/:followerId/respond', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const accept = Boolean(body.accept);
  const followerId = String(c.req.param('followerId'));
  if (accept) {
    await c.env.DB.prepare("UPDATE follows SET status = 'accepted' WHERE follower_id = ? AND following_id = ?")
      .bind(followerId, auth.userId)
      .run();
    await createNotification(
      c.env,
      followerId,
      auth.userId,
      'follow',
      auth.userId,
      'Request accepted',
      `@${auth.username} accepted your follow request`,
    );
  } else {
    await c.env.DB.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?')
      .bind(followerId, auth.userId)
      .run();
  }
  return c.json({ ok: true });
});

socialRoutes.post('/profiles/:id/block', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const targetId = String(c.req.param('id'));
  if (targetId === auth.userId) {
    return c.json({ error: 'Cannot block yourself.' }, 400);
  }
  const existing = await c.env.DB.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
    .bind(auth.userId, targetId)
    .first<{ id: string }>();
  if (existing) {
    await c.env.DB.prepare('DELETE FROM blocks WHERE id = ?').bind(existing.id).run();
    return c.json({ blocked: false });
  }
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO blocks (id, blocker_id, blocked_id) VALUES (?, ?, ?)').bind(
      crypto.randomUUID(),
      auth.userId,
      targetId,
    ),
    c.env.DB.prepare(
      'DELETE FROM follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)',
    ).bind(auth.userId, targetId, targetId, auth.userId),
  ]);
  return c.json({ blocked: true });
});

// POSTS & FEED
socialRoutes.get('/posts', optionalAuth, async (c) => {
  const feedType = String(c.req.query('feed') || 'for_you');
  const tag = String(c.req.query('tag') || '')
    .trim()
    .toLowerCase();
  const limit = Math.min(Number(c.req.query('limit') || 12), 50);
  const offset = Math.max(Number(c.req.query('offset') || 0), 0);
  const viewerId = c.get('auth')?.userId;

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

  const rowsRes = await c.env.DB.prepare(
    `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
     FROM posts po
     JOIN profiles pr ON pr.id = po.author_id
     WHERE ${where}
     ORDER BY ${orderBy}
     LIMIT ? OFFSET ?`,
  )
    .bind(...params, limit + 1, offset)
    .all<any>();

  const rows = rowsRes.results || [];
  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;
  return c.json({ posts: await hydratePosts(c.env, sliced, viewerId), hasMore });
});

socialRoutes.post('/posts', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { caption, location, category, media } = body;
  const cleanCaption = String(caption || '').trim().slice(0, 2200);
  const mediaList = Array.isArray(media) ? media : [];

  if (!cleanCaption && mediaList.length === 0) {
    return c.json({ error: 'Add a caption or at least one photo/video.' }, 400);
  }

  for (const m of mediaList) {
    if (m?.url && !isSafeMediaOrWebUrl(String(m.url))) {
      return c.json({ error: 'Invalid media URL.' }, 400);
    }
  }

  const postId = `post_${crypto.randomUUID()}`;
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO posts (id, author_id, caption, location, category)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(
      postId,
      auth.userId,
      cleanCaption,
      String(location || '').slice(0, 120),
      String(category || 'creative').slice(0, 40),
    ),
  ];

  mediaList.forEach((m: any, idx: number) => {
    if (!m?.url) return;
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO post_media (id, post_id, media_url, media_type, filter_name, aspect_ratio, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        postId,
        String(m.url),
        m.type === 'video' ? 'video' : 'image',
        String(m.filter || 'normal'),
        String(m.aspectRatio || '4:5'),
        idx,
      ),
    );
  });

  const tags = Array.from(new Set((cleanCaption.match(/#([a-zA-Z0-9_]+)/g) || []).map((t) => t.slice(1).toLowerCase())));
  for (const tag of tags) {
    const tagId = `tag_${tag}`;
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO hashtags (id, tag, usage_count) VALUES (?, ?, 1)
         ON CONFLICT(tag) DO UPDATE SET usage_count = usage_count + 1`,
      ).bind(tagId, tag),
      c.env.DB.prepare('INSERT OR IGNORE INTO post_hashtags (post_id, hashtag_id) VALUES (?, ?)').bind(postId, tagId),
    );
  }

  await c.env.DB.batch(statements);

  const mentions = Array.from(new Set((cleanCaption.match(/@([a-zA-Z0-9_]+)/g) || []).map((m) => m.slice(1).toLowerCase())));
  for (const username of mentions) {
    const mentioned = await c.env.DB.prepare('SELECT id FROM profiles WHERE lower(username) = ?')
      .bind(username)
      .first<{ id: string }>();
    if (mentioned) {
      await c.env.DB.prepare('INSERT INTO mentions (id, mentioned_user_id, actor_id, post_id) VALUES (?, ?, ?, ?)')
        .bind(crypto.randomUUID(), mentioned.id, auth.userId, postId)
        .run();
      await createNotification(
        c.env,
        mentioned.id,
        auth.userId,
        'mention',
        postId,
        'Mentioned you',
        `@${auth.username} mentioned you in a post`,
      );
    }
  }

  const created = await c.env.DB.prepare(
    `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
     FROM posts po JOIN profiles pr ON pr.id = po.author_id WHERE po.id = ?`,
  )
    .bind(postId)
    .first();

  const hydrated = await hydratePosts(c.env, [created], auth.userId);
  return c.json({ post: hydrated[0] }, 201);
});

socialRoutes.patch('/posts/:id', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const postId = String(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ author_id: string }>();
  if (!existing) {
    return c.json({ error: 'Post not found.' }, 404);
  }
  if (existing.author_id !== auth.userId) {
    return c.json({ error: 'Only the author can edit this post.' }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const caption = String(body.caption || '').slice(0, 2200);
  const location = String(body.location || '').slice(0, 120);
  await c.env.DB.prepare("UPDATE posts SET caption = ?, location = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(caption, location, postId)
    .run();
  return c.json({ ok: true });
});

socialRoutes.delete('/posts/:id', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const postId = String(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ author_id: string }>();
  if (!existing) {
    return c.json({ error: 'Post not found.' }, 404);
  }
  if (existing.author_id !== auth.userId && auth.role !== 'admin') {
    return c.json({ error: 'Permission denied.' }, 403);
  }
  await c.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(postId).run();
  return c.json({ ok: true });
});

socialRoutes.post('/posts/:id/like', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const postId = String(c.req.param('id'));
  const post = await c.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ author_id: string }>();
  if (!post) {
    return c.json({ error: 'Post not found.' }, 404);
  }
  const existing = await c.env.DB.prepare('SELECT id FROM likes WHERE post_id = ? AND user_id = ?')
    .bind(postId, auth.userId)
    .first<{ id: string }>();
  if (existing) {
    await c.env.DB.prepare('DELETE FROM likes WHERE id = ?').bind(existing.id).run();
  } else {
    await c.env.DB.prepare('INSERT INTO likes (id, user_id, post_id) VALUES (?, ?, ?)')
      .bind(crypto.randomUUID(), auth.userId, postId)
      .run();
    await createNotification(c.env, post.author_id, auth.userId, 'like', postId, 'Post liked', `@${auth.username} liked your post`);
  }
  const likesRow = await c.env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').bind(postId).first<{ c: number }>();
  return c.json({ liked: !existing, likesCount: Number(likesRow?.c || 0) });
});

socialRoutes.post('/posts/:id/save', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const postId = String(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT id FROM saved_posts WHERE post_id = ? AND user_id = ?')
    .bind(postId, auth.userId)
    .first<{ id: string }>();
  if (existing) {
    await c.env.DB.prepare('DELETE FROM saved_posts WHERE id = ?').bind(existing.id).run();
    return c.json({ saved: false });
  }
  await c.env.DB.prepare('INSERT INTO saved_posts (id, user_id, post_id) VALUES (?, ?, ?)')
    .bind(crypto.randomUUID(), auth.userId, postId)
    .run();
  return c.json({ saved: true });
});

socialRoutes.post('/posts/:id/repost', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const origId = String(c.req.param('id'));
  const orig = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(origId).first<any>();
  if (!orig) {
    return c.json({ error: 'Original post not found.' }, 404);
  }
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const newId = `post_${crypto.randomUUID()}`;
  const note = String(body.caption || '').trim().slice(0, 400);
  await c.env.DB.prepare('INSERT INTO posts (id, author_id, caption, category, repost_of_id) VALUES (?, ?, ?, ?, ?)')
    .bind(newId, auth.userId, note || `Reposted from @${orig.author_id}`, orig.category, orig.id)
    .run();
  await createNotification(c.env, orig.author_id, auth.userId, 'repost', newId, 'Post reposted', `@${auth.username} reposted your post`);
  return c.json({ ok: true, id: newId }, 201);
});

socialRoutes.get('/posts/:id/comments', async (c) => {
  const postId = String(c.req.param('id'));
  const rowsRes = await c.env.DB.prepare(
    `SELECT c.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
     FROM comments c JOIN profiles pr ON pr.id = c.author_id
     WHERE c.post_id = ?
     ORDER BY c.created_at ASC`,
  )
    .bind(postId)
    .all<any>();
  return c.json({
    comments: (rowsRes.results || []).map((cm) => ({
      id: cm.id,
      postId: cm.post_id,
      parentId: cm.parent_id,
      body: cm.body,
      createdAt: cm.created_at,
      author: {
        id: cm.author_id,
        username: cm.username,
        displayName: cm.display_name,
        avatarUrl: cm.avatar_url,
        isVerified: Boolean(cm.is_verified),
      },
    })),
  });
});

socialRoutes.post('/posts/:id/comments', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const postId = String(c.req.param('id'));
  const reqBody = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const body = String(reqBody.body || '').trim().slice(0, 1000);
  const parentId = reqBody.parentId ? String(reqBody.parentId) : null;
  if (!body) {
    return c.json({ error: 'Comment cannot be empty.' }, 400);
  }
  const post = await c.env.DB.prepare('SELECT author_id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ author_id: string }>();
  if (!post) {
    return c.json({ error: 'Post not found.' }, 404);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO comments (id, author_id, post_id, parent_id, body) VALUES (?, ?, ?, ?, ?)')
    .bind(id, auth.userId, postId, parentId, body)
    .run();
  await createNotification(c.env, post.author_id, auth.userId, 'comment', postId, 'New comment', `@${auth.username}: "${body.slice(0, 80)}"`);
  return c.json({ ok: true, id }, 201);
});

socialRoutes.post('/reports', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { targetType, targetId, reason } = body;
  if (!targetType || !targetId || !reason) {
    return c.json({ error: 'Target and reason are required.' }, 400);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO reports (id, reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?, ?)')
    .bind(id, auth.userId, String(targetType), String(targetId), String(reason).slice(0, 500))
    .run();
  return c.json({ ok: true, id }, 201);
});

// STORIES & CLOSE FRIENDS & HIGHLIGHTS
socialRoutes.get('/stories', optionalAuth, async (c) => {
  const viewerId = c.get('auth')?.userId;
  const rowsRes = await c.env.DB.prepare(
    `SELECT s.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
     FROM stories s JOIN profiles pr ON pr.id = s.author_id
     WHERE s.expires_at > datetime('now') AND pr.is_suspended = 0
     ORDER BY s.created_at DESC`,
  ).all<any>();

  const rows = rowsRes.results || [];
  const visible: any[] = [];
  for (const s of rows) {
    if (s.privacy !== 'close_friends') {
      visible.push(s);
    } else if (viewerId) {
      if (s.author_id === viewerId) {
        visible.push(s);
      } else {
        const cf = await c.env.DB.prepare('SELECT 1 as ok FROM close_friends WHERE user_id = ? AND friend_id = ?')
          .bind(s.author_id, viewerId)
          .first();
        if (cf) visible.push(s);
      }
    }
  }

  const hydrated = await Promise.all(
    visible.map(async (s) => {
      const viewersRes = await c.env.DB.prepare(
        `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, sv.viewed_at
         FROM story_views sv JOIN profiles pr ON pr.id = sv.viewer_id
         WHERE sv.story_id = ? ORDER BY sv.viewed_at DESC`,
      )
        .bind(s.id)
        .all();
      const viewers = viewersRes.results || [];
      let pollOptions: string[] = [];
      let overlays: any[] = [];
      try {
        pollOptions = JSON.parse(s.poll_options_json || '[]') as string[];
      } catch {
        pollOptions = [];
      }
      try {
        overlays = JSON.parse(s.overlays_json || '[]');
      } catch {
        overlays = [];
      }

      const voteRes = await c.env.DB.prepare(
        'SELECT option_index, COUNT(*) as c FROM story_poll_votes WHERE story_id = ? GROUP BY option_index',
      )
        .bind(s.id)
        .all<{ option_index: number; c: number }>();
      const voteRows = voteRes.results || [];
      const pollCounts = pollOptions.map((_, idx) => Number(voteRows.find((v) => v.option_index === idx)?.c || 0));

      const myVoteRow = viewerId
        ? await c.env.DB.prepare('SELECT option_index FROM story_poll_votes WHERE story_id = ? AND user_id = ?')
            .bind(s.id, viewerId)
            .first<{ option_index: number }>()
        : null;
      const myVote = myVoteRow?.option_index ?? null;

      const answersRes = await c.env.DB.prepare(
        `SELECT sqa.id, sqa.answer_text, pr.username, pr.display_name
         FROM story_question_answers sqa JOIN profiles pr ON pr.id = sqa.user_id
         WHERE sqa.story_id = ? ORDER BY sqa.created_at DESC`,
      )
        .bind(s.id)
        .all();

      const viewed = viewerId
        ? Boolean(await c.env.DB.prepare('SELECT 1 as ok FROM story_views WHERE story_id = ? AND viewer_id = ?').bind(s.id, viewerId).first())
        : false;

      return {
        id: s.id,
        mediaUrl: s.media_url,
        mediaType: s.media_type,
        caption: s.caption,
        musicTitle: s.music_title,
        overlays,
        pollQuestion: s.poll_question,
        pollOptions,
        pollCounts,
        myVote,
        questionPrompt: s.question_prompt,
        questionAnswers: answersRes.results || [],
        privacy: s.privacy,
        expiresAt: s.expires_at,
        createdAt: s.created_at,
        viewed,
        viewersCount: viewers.length,
        viewers: viewerId === s.author_id ? viewers : [],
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

  return c.json({ stories: hydrated });
});

socialRoutes.post('/stories', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { mediaUrl, mediaType, caption, musicTitle, overlays, pollQuestion, pollOptions, questionPrompt, privacy } = body;
  if (!mediaUrl || !isSafeMediaOrWebUrl(String(mediaUrl))) {
    return c.json({ error: 'Valid story media URL is required.' }, 400);
  }
  const id = `story_${crypto.randomUUID()}`;
  await c.env.DB.prepare(
    `INSERT INTO stories (id, author_id, media_url, media_type, caption, music_title, overlays_json, poll_question, poll_options_json, question_prompt, privacy, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'))`,
  )
    .bind(
      id,
      auth.userId,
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
  return c.json({ ok: true, id }, 201);
});

socialRoutes.post('/stories/:id/view', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  await c.env.DB.prepare('INSERT OR IGNORE INTO story_views (id, story_id, viewer_id) VALUES (?, ?, ?)')
    .bind(crypto.randomUUID(), String(c.req.param('id')), auth.userId)
    .run();
  return c.json({ ok: true });
});

socialRoutes.post('/stories/:id/react', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const storyId = String(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const emoji = String(body.emoji || '💜').slice(0, 8);
  const story = await c.env.DB.prepare('SELECT author_id FROM stories WHERE id = ?')
    .bind(storyId)
    .first<{ author_id: string }>();
  if (!story) {
    return c.json({ error: 'Story not found' }, 404);
  }
  await c.env.DB.prepare('INSERT INTO story_reactions (id, story_id, user_id, emoji) VALUES (?, ?, ?, ?)')
    .bind(crypto.randomUUID(), storyId, auth.userId, emoji)
    .run();
  await createNotification(
    c.env,
    story.author_id,
    auth.userId,
    'story_reply',
    storyId,
    'Story reaction',
    `@${auth.username} reacted ${emoji} to your story`,
  );
  return c.json({ ok: true });
});

socialRoutes.post('/stories/:id/poll', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const storyId = String(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const optionIndex = Number(body.optionIndex ?? 0);
  await c.env.DB.prepare(
    `INSERT INTO story_poll_votes (id, story_id, user_id, option_index) VALUES (?, ?, ?, ?)
     ON CONFLICT(story_id, user_id) DO UPDATE SET option_index = excluded.option_index`,
  )
    .bind(crypto.randomUUID(), storyId, auth.userId, optionIndex)
    .run();
  return c.json({ ok: true });
});

socialRoutes.post('/stories/:id/question', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const storyId = String(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const answer = String(body.answer || '').trim().slice(0, 300);
  if (!answer) {
    return c.json({ error: 'Answer cannot be empty.' }, 400);
  }
  await c.env.DB.prepare('INSERT INTO story_question_answers (id, story_id, user_id, answer_text) VALUES (?, ?, ?, ?)')
    .bind(crypto.randomUUID(), storyId, auth.userId, answer)
    .run();
  return c.json({ ok: true }, 201);
});

socialRoutes.post('/highlights', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const cleanTitle = String(body.title || '').trim().slice(0, 40);
  if (!cleanTitle) {
    return c.json({ error: 'Highlight title is required.' }, 400);
  }
  if (body.coverUrl && !isSafeMediaOrWebUrl(String(body.coverUrl))) {
    return c.json({ error: 'Invalid cover URL.' }, 400);
  }
  const id = `hl_${crypto.randomUUID()}`;
  await c.env.DB.prepare('INSERT INTO story_highlights (id, user_id, title, cover_url, story_ids_json) VALUES (?, ?, ?, ?, ?)')
    .bind(id, auth.userId, cleanTitle, String(body.coverUrl || ''), JSON.stringify(Array.isArray(body.storyIds) ? body.storyIds : []))
    .run();
  return c.json({ ok: true, id }, 201);
});

socialRoutes.get('/close-friends', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const rowsRes = await c.env.DB.prepare(
    `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url
     FROM close_friends cf JOIN profiles pr ON pr.id = cf.friend_id
     WHERE cf.user_id = ?`,
  )
    .bind(auth.userId)
    .all();
  return c.json({ closeFriends: rowsRes.results || [] });
});

socialRoutes.post('/close-friends/:friendId', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const friendId = String(c.req.param('friendId'));
  const existing = await c.env.DB.prepare('SELECT id FROM close_friends WHERE user_id = ? AND friend_id = ?')
    .bind(auth.userId, friendId)
    .first<{ id: string }>();
  if (existing) {
    await c.env.DB.prepare('DELETE FROM close_friends WHERE id = ?').bind(existing.id).run();
    return c.json({ isCloseFriend: false });
  }
  await c.env.DB.prepare('INSERT INTO close_friends (id, user_id, friend_id) VALUES (?, ?, ?)')
    .bind(crypto.randomUUID(), auth.userId, friendId)
    .run();
  return c.json({ isCloseFriend: true });
});

// SHORTS / REELS
socialRoutes.get('/reels', optionalAuth, async (c) => {
  const viewerId = c.get('auth')?.userId;
  const rowsRes = await c.env.DB.prepare(
    `SELECT r.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
     FROM reels r JOIN profiles pr ON pr.id = r.author_id
     WHERE pr.is_suspended = 0
     ORDER BY r.created_at DESC`,
  ).all<any>();

  const mapped = await Promise.all(
    (rowsRes.results || []).map(async (r) => {
      const likesRow = await c.env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE reel_id = ?').bind(r.id).first<{ c: number }>();
      const commentsRow = await c.env.DB.prepare('SELECT COUNT(*) as c FROM comments WHERE reel_id = ?')
        .bind(r.id)
        .first<{ c: number }>();
      const isLiked = viewerId
        ? Boolean(await c.env.DB.prepare('SELECT 1 as ok FROM likes WHERE reel_id = ? AND user_id = ?').bind(r.id, viewerId).first())
        : false;
      const isSaved = viewerId
        ? Boolean(
            await c.env.DB.prepare('SELECT 1 as ok FROM saved_posts WHERE reel_id = ? AND user_id = ?').bind(r.id, viewerId).first(),
          )
        : false;
      return {
        id: r.id,
        videoUrl: r.video_url,
        posterUrl: r.poster_url,
        caption: r.caption,
        soundName: r.sound_name,
        trimStart: r.trim_start,
        trimEnd: r.trim_end,
        durationSeconds: r.duration_seconds,
        viewsCount: Number(r.views_count || 0),
        repostsCount: Number(r.reposts_count || 0),
        likesCount: Number(likesRow?.c || 0),
        commentsCount: Number(commentsRow?.c || 0),
        isLiked,
        isSaved,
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
  return c.json({ reels: mapped });
});

socialRoutes.post('/reels', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { videoUrl, posterUrl, caption, soundName, trimStart, trimEnd, durationSeconds } = body;
  if (!videoUrl && !posterUrl) {
    return c.json({ error: 'Video or visual frame is required for Shorts.' }, 400);
  }
  if ((videoUrl && !isSafeMediaOrWebUrl(String(videoUrl))) || (posterUrl && !isSafeMediaOrWebUrl(String(posterUrl)))) {
    return c.json({ error: 'Invalid media URL.' }, 400);
  }
  const id = `reel_${crypto.randomUUID()}`;
  await c.env.DB.prepare(
    `INSERT INTO reels (id, author_id, video_url, poster_url, caption, sound_name, trim_start, trim_end, duration_seconds)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      auth.userId,
      String(videoUrl || ''),
      String(posterUrl || ''),
      String(caption || '').slice(0, 1000),
      String(soundName || 'Original Audio').slice(0, 120),
      Number(trimStart || 0),
      Number(trimEnd || 0),
      Number(durationSeconds || 15),
    )
    .run();
  return c.json({ ok: true, id }, 201);
});

socialRoutes.post('/reels/:id/view', optionalAuth, async (c) => {
  const reelId = String(c.req.param('id'));
  const viewerId = c.get('auth')?.userId || null;
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO reel_views (id, reel_id, viewer_id) VALUES (?, ?, ?)').bind(
      crypto.randomUUID(),
      reelId,
      viewerId,
    ),
    c.env.DB.prepare('UPDATE reels SET views_count = views_count + 1 WHERE id = ?').bind(reelId),
  ]);
  const row = await c.env.DB.prepare('SELECT views_count FROM reels WHERE id = ?').bind(reelId).first<{ views_count: number }>();
  return c.json({ viewsCount: Number(row?.views_count || 0) });
});

socialRoutes.post('/reels/:id/like', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const reelId = String(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT id FROM likes WHERE reel_id = ? AND user_id = ?')
    .bind(reelId, auth.userId)
    .first<{ id: string }>();
  if (existing) {
    await c.env.DB.prepare('DELETE FROM likes WHERE id = ?').bind(existing.id).run();
  } else {
    await c.env.DB.prepare('INSERT INTO likes (id, user_id, reel_id) VALUES (?, ?, ?)')
      .bind(crypto.randomUUID(), auth.userId, reelId)
      .run();
  }
  const row = await c.env.DB.prepare('SELECT COUNT(*) as c FROM likes WHERE reel_id = ?').bind(reelId).first<{ c: number }>();
  return c.json({ liked: !existing, likesCount: Number(row?.c || 0) });
});

socialRoutes.post('/reels/:id/save', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const reelId = String(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT id FROM saved_posts WHERE reel_id = ? AND user_id = ?')
    .bind(reelId, auth.userId)
    .first<{ id: string }>();
  if (existing) {
    await c.env.DB.prepare('DELETE FROM saved_posts WHERE id = ?').bind(existing.id).run();
    return c.json({ saved: false });
  }
  await c.env.DB.prepare('INSERT INTO saved_posts (id, user_id, reel_id) VALUES (?, ?, ?)')
    .bind(crypto.randomUUID(), auth.userId, reelId)
    .run();
  return c.json({ saved: true });
});

socialRoutes.post('/reels/:id/repost', requireAuth, async (c) => {
  const reelId = String(c.req.param('id'));
  await c.env.DB.prepare('UPDATE reels SET reposts_count = reposts_count + 1 WHERE id = ?').bind(reelId).run();
  const row = await c.env.DB.prepare('SELECT reposts_count FROM reels WHERE id = ?')
    .bind(reelId)
    .first<{ reposts_count: number }>();
  return c.json({ repostsCount: Number(row?.reposts_count || 0) });
});

socialRoutes.get('/reels/:id/comments', async (c) => {
  const reelId = String(c.req.param('id'));
  const rowsRes = await c.env.DB.prepare(
    `SELECT c.*, pr.username, pr.display_name, pr.avatar_url
     FROM comments c JOIN profiles pr ON pr.id = c.author_id
     WHERE c.reel_id = ? ORDER BY c.created_at ASC`,
  )
    .bind(reelId)
    .all();
  return c.json({ comments: rowsRes.results || [] });
});

socialRoutes.post('/reels/:id/comments', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const reelId = String(c.req.param('id'));
  const reqBody = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const body = String(reqBody.body || '').trim().slice(0, 600);
  if (!body) {
    return c.json({ error: 'Comment cannot be empty.' }, 400);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO comments (id, author_id, reel_id, body) VALUES (?, ?, ?, ?)')
    .bind(id, auth.userId, reelId, body)
    .run();
  return c.json({ ok: true, id }, 201);
});

// EXPLORE & SEARCH
socialRoutes.get('/explore', optionalAuth, async (c) => {
  const q = String(c.req.query('q') || '')
    .trim()
    .toLowerCase();
  const category = String(c.req.query('category') || '').trim();
  const viewerId = c.get('auth')?.userId;

  const usersRes = await c.env.DB.prepare(
    `SELECT p.id, p.username, p.display_name, p.bio, p.avatar_url, p.is_verified,
      (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count
     FROM profiles p
     WHERE p.is_suspended = 0 AND (? = '' OR lower(p.username) LIKE ? OR lower(p.display_name) LIKE ?)
     ORDER BY followers_count DESC
     LIMIT 16`,
  )
    .bind(q, `%${q}%`, `%${q}%`)
    .all<any>();

  const hashtagsRes = await c.env.DB.prepare(
    `SELECT tag, usage_count FROM hashtags
     WHERE (? = '' OR lower(tag) LIKE ?)
     ORDER BY usage_count DESC LIMIT 12`,
  )
    .bind(q.replace(/^#/, ''), `%${q.replace(/^#/, '')}%`)
    .all();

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

  const rawPostsRes = await c.env.DB.prepare(
    `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
     FROM posts po JOIN profiles pr ON pr.id = po.author_id
     WHERE ${postWhere}
     ORDER BY (SELECT COUNT(*) FROM likes l WHERE l.post_id = po.id) DESC, po.created_at DESC
     LIMIT 24`,
  )
    .bind(...postParams)
    .all<any>();

  const trendingSoundsRes = await c.env.DB.prepare(
    'SELECT sound_name as name, COUNT(*) as uses, SUM(views_count) as plays FROM reels GROUP BY sound_name ORDER BY plays DESC LIMIT 8',
  ).all();

  return c.json({
    users: (usersRes.results || []).map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      bio: u.bio,
      avatarUrl: u.avatar_url,
      isVerified: Boolean(u.is_verified),
      followersCount: Number(u.followers_count || 0),
    })),
    hashtags: hashtagsRes.results || [],
    posts: await hydratePosts(c.env, rawPostsRes.results || [], viewerId),
    trendingSounds: trendingSoundsRes.results || [],
  });
});

// NOTIFICATIONS
socialRoutes.get('/notifications', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const rowsRes = await c.env.DB.prepare(
    `SELECT n.*, pr.username as actor_username, pr.display_name as actor_display_name, pr.avatar_url as actor_avatar_url
     FROM notifications n
     LEFT JOIN profiles pr ON pr.id = n.actor_id
     WHERE n.recipient_id = ?
     ORDER BY n.created_at DESC
     LIMIT 60`,
  )
    .bind(auth.userId)
    .all<any>();

  return c.json({
    notifications: (rowsRes.results || []).map((n) => ({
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
});

socialRoutes.post('/notifications/read-all', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  await c.env.DB.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_id = ?').bind(auth.userId).run();
  return c.json({ ok: true });
});
