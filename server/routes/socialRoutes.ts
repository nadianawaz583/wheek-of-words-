import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from '../db.ts';
import { optionalAuth, requireAuth, type AuthedRequest } from '../auth.ts';
import { pushToUser } from '../ws.ts';

export const socialRouter = Router();

function createNotification(recipientId: string, actorId: string, type: string, entityId: string | null, title: string, body: string) {
  if (recipientId === actorId) return;
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, recipientId, actorId, type, entityId, title, body);

  const actor = db.prepare('SELECT id, username, display_name, avatar_url FROM profiles WHERE id = ?').get(actorId);
  pushToUser(recipientId, {
    type: 'notification:new',
    notification: { id, recipientId, actorId, type, entityId, title, body, isRead: false, createdAt: new Date().toISOString(), actor },
  });
}

function hydratePosts(rows: any[], viewerId?: string) {
  return rows.map((p) => {
    const media = db
      .prepare('SELECT id, media_url, media_type, filter_name, aspect_ratio FROM post_media WHERE post_id = ? ORDER BY sort_order ASC')
      .all(p.id);
    const likesCount = (db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').get(p.id) as { c: number }).c;
    const commentsCount = (db.prepare('SELECT COUNT(*) as c FROM comments WHERE post_id = ?').get(p.id) as { c: number }).c;
    const repostsCount = (db.prepare('SELECT COUNT(*) as c FROM posts WHERE repost_of_id = ?').get(p.id) as { c: number }).c;
    const isLiked = viewerId
      ? Boolean(db.prepare('SELECT 1 FROM likes WHERE post_id = ? AND user_id = ?').get(p.id, viewerId))
      : false;
    const isSaved = viewerId
      ? Boolean(db.prepare('SELECT 1 FROM saved_posts WHERE post_id = ? AND user_id = ?').get(p.id, viewerId))
      : false;

    let repostOf: any = null;
    if (p.repost_of_id) {
      const orig = db
        .prepare(
          `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
           FROM posts po JOIN profiles pr ON pr.id = po.author_id WHERE po.id = ?`,
        )
        .get(p.repost_of_id) as any;
      if (orig) {
        const origMedia = db
          .prepare('SELECT id, media_url, media_type, filter_name FROM post_media WHERE post_id = ? ORDER BY sort_order ASC')
          .all(orig.id);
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
          media: origMedia,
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
      media,
      likesCount,
      commentsCount,
      repostsCount,
      isLiked,
      isSaved,
      repostOf,
    };
  });
}

// PROFILES & SETTINGS
socialRouter.get('/profiles', optionalAuth, (req: AuthedRequest, res) => {
  const viewerId = req.auth?.userId;
  const rows = db
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count,
        (SELECT COUNT(*) FROM follows f WHERE f.follower_id = p.id AND f.status = 'accepted') as following_count
       FROM profiles p
       WHERE p.is_suspended = 0
       ORDER BY followers_count DESC, p.created_at DESC
       LIMIT 30`,
    )
    .all() as any[];

  const mapped = rows.map((r) => {
    const rel = viewerId
      ? (db.prepare('SELECT status FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, r.id) as
          | { status: string }
          | undefined)
      : undefined;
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
  });
  res.json({ profiles: mapped });
});

socialRouter.get('/profiles/:username', optionalAuth, (req: AuthedRequest, res) => {
  const username = String(req.params.username || '').toLowerCase();
  const viewerId = req.auth?.userId;
  const p = db.prepare('SELECT * FROM profiles WHERE lower(username) = ? AND is_suspended = 0').get(username) as any;
  if (!p) {
    res.status(404).json({ error: 'Profile not found' });
    return;
  }

  if (viewerId) {
    const blocked = db
      .prepare('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)')
      .get(p.id, viewerId, viewerId, p.id);
    if (blocked && p.id !== viewerId) {
      res.status(403).json({ error: 'This profile is unavailable.' });
      return;
    }
  }

  const followersCount = (db.prepare("SELECT COUNT(*) as c FROM follows WHERE following_id = ? AND status = 'accepted'").get(p.id) as { c: number }).c;
  const followingCount = (db.prepare("SELECT COUNT(*) as c FROM follows WHERE follower_id = ? AND status = 'accepted'").get(p.id) as { c: number }).c;
  const likesTotal = (
    db
      .prepare('SELECT COUNT(*) as c FROM likes l JOIN posts po ON po.id = l.post_id WHERE po.author_id = ?')
      .get(p.id) as { c: number }
  ).c;

  const rel = viewerId
    ? (db.prepare('SELECT status FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, p.id) as
        | { status: string }
        | undefined)
    : undefined;

  const canViewContent = !p.is_private || viewerId === p.id || rel?.status === 'accepted';

  let posts: any[] = [];
  let reels: any[] = [];
  let savedPosts: any[] = [];
  let highlights: any[] = [];

  if (canViewContent) {
    const rawPosts = db
      .prepare(
        `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
         FROM posts po JOIN profiles pr ON pr.id = po.author_id
         WHERE po.author_id = ? AND po.is_archived = 0
         ORDER BY po.created_at DESC`,
      )
      .all(p.id) as any[];
    posts = hydratePosts(rawPosts, viewerId);

    reels = db
      .prepare(
        `SELECT r.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
         FROM reels r JOIN profiles pr ON pr.id = r.author_id
         WHERE r.author_id = ?
         ORDER BY r.created_at DESC`,
      )
      .all(p.id);

    highlights = db.prepare('SELECT * FROM story_highlights WHERE user_id = ? ORDER BY created_at DESC').all(p.id);

    if (viewerId === p.id) {
      const rawSaved = db
        .prepare(
          `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
           FROM saved_posts sp
           JOIN posts po ON po.id = sp.post_id
           JOIN profiles pr ON pr.id = po.author_id
           WHERE sp.user_id = ?
           ORDER BY sp.created_at DESC`,
        )
        .all(p.id) as any[];
      savedPosts = hydratePosts(rawSaved, viewerId);
    }
  }

  const followersList = db
    .prepare(
      `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
       FROM follows f JOIN profiles pr ON pr.id = f.follower_id
       WHERE f.following_id = ? AND f.status = 'accepted' LIMIT 50`,
    )
    .all(p.id);
  const followingList = db
    .prepare(
      `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
       FROM follows f JOIN profiles pr ON pr.id = f.following_id
       WHERE f.follower_id = ? AND f.status = 'accepted' LIMIT 50`,
    )
    .all(p.id);

  res.json({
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
      followersCount,
      followingCount,
      likesTotal,
      followStatus: rel?.status || null,
      canViewContent,
    },
    posts,
    reels,
    savedPosts,
    highlights,
    followersList,
    followingList,
  });
});

socialRouter.patch('/profiles/me', requireAuth, (req: AuthedRequest, res) => {
  const { displayName, bio, website, avatarUrl, coverUrl, isPrivate, username } = req.body || {};
  const userId = req.auth!.userId;

  if (username !== undefined) {
    const clean = String(username).trim().toLowerCase();
    if (!/^[a-z0-9_]{3,30}$/.test(clean)) {
      res.status(400).json({ error: 'Invalid username format.' });
      return;
    }
    const taken = db.prepare('SELECT id FROM profiles WHERE lower(username) = ? AND id <> ?').get(clean, userId);
    if (taken) {
      res.status(409).json({ error: 'Username already taken.' });
      return;
    }
    db.prepare('UPDATE profiles SET username = ? WHERE id = ?').run(clean, userId);
  }

  db.prepare(
    `UPDATE profiles
     SET display_name = COALESCE(?, display_name),
         bio = COALESCE(?, bio),
         website = COALESCE(?, website),
         avatar_url = COALESCE(?, avatar_url),
         cover_url = COALESCE(?, cover_url),
         is_private = COALESCE(?, is_private),
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    displayName !== undefined ? String(displayName).slice(0, 80) : null,
    bio !== undefined ? String(bio).slice(0, 400) : null,
    website !== undefined ? String(website).slice(0, 200) : null,
    avatarUrl !== undefined ? String(avatarUrl) : null,
    coverUrl !== undefined ? String(coverUrl) : null,
    isPrivate !== undefined ? (isPrivate ? 1 : 0) : null,
    userId,
  );

  const updated = db.prepare('SELECT * FROM profiles WHERE id = ?').get(userId);
  res.json({ profile: updated });
});

socialRouter.patch('/settings', requireAuth, (req: AuthedRequest, res) => {
  const { theme, showOnlineStatus, showLastSeen, allowMessageRequests, pushNotifications, storyPrivacy } = req.body || {};
  db.prepare(
    `UPDATE user_settings
     SET theme = COALESCE(?, theme),
         show_online_status = COALESCE(?, show_online_status),
         show_last_seen = COALESCE(?, show_last_seen),
         allow_message_requests = COALESCE(?, allow_message_requests),
         push_notifications = COALESCE(?, push_notifications),
         story_privacy = COALESCE(?, story_privacy),
         updated_at = datetime('now')
     WHERE user_id = ?`,
  ).run(
    theme === 'light' || theme === 'dark' ? theme : null,
    showOnlineStatus !== undefined ? (showOnlineStatus ? 1 : 0) : null,
    showLastSeen !== undefined ? (showLastSeen ? 1 : 0) : null,
    allowMessageRequests !== undefined ? (allowMessageRequests ? 1 : 0) : null,
    pushNotifications !== undefined ? (pushNotifications ? 1 : 0) : null,
    ['everyone', 'followers', 'close_friends'].includes(storyPrivacy) ? storyPrivacy : null,
    req.auth!.userId,
  );
  res.json({ ok: true });
});

socialRouter.post('/profiles/:id/follow', requireAuth, (req: AuthedRequest, res) => {
  const targetId = String(req.params.id);
  const actorId = req.auth!.userId;
  if (targetId === actorId) {
    res.status(400).json({ error: 'Cannot follow yourself.' });
    return;
  }

  const target = db.prepare('SELECT id, is_private, display_name FROM profiles WHERE id = ?').get(targetId) as any;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const existing = db.prepare('SELECT id, status FROM follows WHERE follower_id = ? AND following_id = ?').get(actorId, targetId) as
    | { id: string; status: string }
    | undefined;

  if (existing) {
    db.prepare('DELETE FROM follows WHERE id = ?').run(existing.id);
    res.json({ followStatus: null });
    return;
  }

  const status = target.is_private ? 'pending' : 'accepted';
  db.prepare('INSERT INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, ?)').run(
    crypto.randomUUID(),
    actorId,
    targetId,
    status,
  );

  createNotification(
    targetId,
    actorId,
    status === 'pending' ? 'follow_request' : 'follow',
    actorId,
    status === 'pending' ? 'Follow request' : 'New follower',
    status === 'pending' ? `${req.auth!.username} requested to follow you` : `@${req.auth!.username} started following you`,
  );

  res.json({ followStatus: status });
});

socialRouter.get('/follow-requests', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT f.id, pr.id as user_id, pr.username, pr.display_name, pr.avatar_url, f.created_at
       FROM follows f JOIN profiles pr ON pr.id = f.follower_id
       WHERE f.following_id = ? AND f.status = 'pending'
       ORDER BY f.created_at DESC`,
    )
    .all(req.auth!.userId);
  res.json({ requests: rows });
});

socialRouter.post('/follow-requests/:followerId/respond', requireAuth, (req: AuthedRequest, res) => {
  const accept = Boolean(req.body?.accept);
  const followerId = String(req.params.followerId);
  if (accept) {
    db.prepare("UPDATE follows SET status = 'accepted' WHERE follower_id = ? AND following_id = ?").run(followerId, req.auth!.userId);
    createNotification(followerId, req.auth!.userId, 'follow', req.auth!.userId, 'Request accepted', `@${req.auth!.username} accepted your follow request`);
  } else {
    db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(followerId, req.auth!.userId);
  }
  res.json({ ok: true });
});

socialRouter.post('/profiles/:id/block', requireAuth, (req: AuthedRequest, res) => {
  const targetId = String(req.params.id);
  const actorId = req.auth!.userId;
  if (targetId === actorId) {
    res.status(400).json({ error: 'Cannot block yourself.' });
    return;
  }
  const existing = db.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(actorId, targetId) as any;
  if (existing) {
    db.prepare('DELETE FROM blocks WHERE id = ?').run(existing.id);
    res.json({ blocked: false });
  } else {
    db.prepare('INSERT INTO blocks (id, blocker_id, blocked_id) VALUES (?, ?, ?)').run(crypto.randomUUID(), actorId, targetId);
    db.prepare('DELETE FROM follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)').run(
      actorId,
      targetId,
      targetId,
      actorId,
    );
    res.json({ blocked: true });
  }
});

// POSTS & FEED
socialRouter.get('/posts', optionalAuth, (req: AuthedRequest, res) => {
  const feedType = String(req.query.feed || 'for_you');
  const tag = String(req.query.tag || '').trim().toLowerCase();
  const limit = Math.min(Number(req.query.limit || 12), 50);
  const offset = Math.max(Number(req.query.offset || 0), 0);
  const viewerId = req.auth?.userId;

  let where = `po.is_archived = 0 AND pr.is_suspended = 0`;
  const params: any[] = [];

  if (viewerId) {
    where += ` AND po.author_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)`;
    params.push(viewerId);
    where += ` AND (pr.is_private = 0 OR po.author_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = po.author_id AND f.status = 'accepted'))`;
    params.push(viewerId, viewerId);
  } else {
    where += ` AND pr.is_private = 0`;
  }

  if (feedType === 'following' && viewerId) {
    where += ` AND (po.author_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = po.author_id AND f.status = 'accepted'))`;
    params.push(viewerId, viewerId);
  }

  if (tag) {
    where += ` AND EXISTS (SELECT 1 FROM post_hashtags ph JOIN hashtags h ON h.id = ph.hashtag_id WHERE ph.post_id = po.id AND lower(h.tag) = ?)`;
    params.push(tag);
  }

  const orderBy =
    feedType === 'suggested'
      ? `(SELECT COUNT(*) FROM likes l WHERE l.post_id = po.id) DESC, po.created_at DESC`
      : `po.created_at DESC`;

  const rows = db
    .prepare(
      `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
       FROM posts po
       JOIN profiles pr ON pr.id = po.author_id
       WHERE ${where}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit + 1, offset) as any[];

  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;
  res.json({ posts: hydratePosts(sliced, viewerId), hasMore });
});

socialRouter.post('/posts', requireAuth, (req: AuthedRequest, res) => {
  const { caption, location, category, media } = req.body || {};
  const cleanCaption = String(caption || '').trim().slice(0, 2200);
  const mediaList = Array.isArray(media) ? media : [];

  if (!cleanCaption && mediaList.length === 0) {
    res.status(400).json({ error: 'Add a caption or at least one photo/video.' });
    return;
  }

  const postId = `post_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO posts (id, author_id, caption, location, category)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(postId, req.auth!.userId, cleanCaption, String(location || '').slice(0, 120), String(category || 'creative').slice(0, 40));

  mediaList.forEach((m: any, idx: number) => {
    if (!m?.url) return;
    db.prepare(
      `INSERT INTO post_media (id, post_id, media_url, media_type, filter_name, aspect_ratio, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      postId,
      String(m.url),
      m.type === 'video' ? 'video' : 'image',
      String(m.filter || 'normal'),
      String(m.aspectRatio || '4:5'),
      idx,
    );
  });

  // Extract hashtags & mentions
  const tags = Array.from(new Set((cleanCaption.match(/#([a-zA-Z0-9_]+)/g) || []).map((t) => t.slice(1).toLowerCase())));
  for (const tag of tags) {
    const tagId = `tag_${tag}`;
    db.prepare(
      `INSERT INTO hashtags (id, tag, usage_count) VALUES (?, ?, 1)
       ON CONFLICT(tag) DO UPDATE SET usage_count = usage_count + 1`,
    ).run(tagId, tag);
    db.prepare('INSERT OR IGNORE INTO post_hashtags (post_id, hashtag_id) VALUES (?, ?)').run(postId, tagId);
  }

  const mentions = Array.from(new Set((cleanCaption.match(/@([a-zA-Z0-9_]+)/g) || []).map((m) => m.slice(1).toLowerCase())));
  for (const username of mentions) {
    const mentioned = db.prepare('SELECT id FROM profiles WHERE lower(username) = ?').get(username) as { id: string } | undefined;
    if (mentioned) {
      db.prepare('INSERT INTO mentions (id, mentioned_user_id, actor_id, post_id) VALUES (?, ?, ?, ?)').run(
        crypto.randomUUID(),
        mentioned.id,
        req.auth!.userId,
        postId,
      );
      createNotification(mentioned.id, req.auth!.userId, 'mention', postId, 'Mentioned you', `@${req.auth!.username} mentioned you in a post`);
    }
  }

  const created = db
    .prepare(
      `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
       FROM posts po JOIN profiles pr ON pr.id = po.author_id WHERE po.id = ?`,
    )
    .get(postId);
  res.status(201).json({ post: hydratePosts([created], req.auth!.userId)[0] });
});

socialRouter.patch('/posts/:id', requireAuth, (req: AuthedRequest, res) => {
  const postId = String(req.params.id);
  const existing = db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId) as { author_id: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  if (existing.author_id !== req.auth!.userId) {
    res.status(403).json({ error: 'Only the author can edit this post.' });
    return;
  }
  const caption = String(req.body?.caption || '').slice(0, 2200);
  const location = String(req.body?.location || '').slice(0, 120);
  db.prepare("UPDATE posts SET caption = ?, location = ?, updated_at = datetime('now') WHERE id = ?").run(caption, location, postId);
  res.json({ ok: true });
});

socialRouter.delete('/posts/:id', requireAuth, (req: AuthedRequest, res) => {
  const postId = String(req.params.id);
  const existing = db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId) as { author_id: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  if (existing.author_id !== req.auth!.userId && req.auth!.role !== 'admin') {
    res.status(403).json({ error: 'Permission denied.' });
    return;
  }
  db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
  res.json({ ok: true });
});

socialRouter.post('/posts/:id/like', requireAuth, (req: AuthedRequest, res) => {
  const postId = String(req.params.id);
  const userId = req.auth!.userId;
  const post = db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId) as { author_id: string } | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  const existing = db.prepare('SELECT id FROM likes WHERE post_id = ? AND user_id = ?').get(postId, userId) as { id: string } | undefined;
  if (existing) {
    db.prepare('DELETE FROM likes WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO likes (id, user_id, post_id) VALUES (?, ?, ?)').run(crypto.randomUUID(), userId, postId);
    createNotification(post.author_id, userId, 'like', postId, 'Post liked', `@${req.auth!.username} liked your post`);
  }
  const likesCount = (db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').get(postId) as { c: number }).c;
  res.json({ liked: !existing, likesCount });
});

socialRouter.post('/posts/:id/save', requireAuth, (req: AuthedRequest, res) => {
  const postId = String(req.params.id);
  const userId = req.auth!.userId;
  const existing = db.prepare('SELECT id FROM saved_posts WHERE post_id = ? AND user_id = ?').get(postId, userId) as { id: string } | undefined;
  if (existing) {
    db.prepare('DELETE FROM saved_posts WHERE id = ?').run(existing.id);
    res.json({ saved: false });
  } else {
    db.prepare('INSERT INTO saved_posts (id, user_id, post_id) VALUES (?, ?, ?)').run(crypto.randomUUID(), userId, postId);
    res.json({ saved: true });
  }
});

socialRouter.post('/posts/:id/repost', requireAuth, (req: AuthedRequest, res) => {
  const origId = String(req.params.id);
  const orig = db.prepare('SELECT * FROM posts WHERE id = ?').get(origId) as any;
  if (!orig) {
    res.status(404).json({ error: 'Original post not found.' });
    return;
  }
  const newId = `post_${crypto.randomUUID()}`;
  const note = String(req.body?.caption || '').trim().slice(0, 400);
  db.prepare(`INSERT INTO posts (id, author_id, caption, category, repost_of_id) VALUES (?, ?, ?, ?, ?)`).run(
    newId,
    req.auth!.userId,
    note || `Reposted from @${orig.author_id}`,
    orig.category,
    orig.id,
  );
  createNotification(orig.author_id, req.auth!.userId, 'repost', newId, 'Post reposted', `@${req.auth!.username} reposted your post`);
  res.status(201).json({ ok: true, id: newId });
});

socialRouter.get('/posts/:id/comments', (req, res) => {
  const postId = String(req.params.id);
  const rows = db
    .prepare(
      `SELECT c.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
       FROM comments c JOIN profiles pr ON pr.id = c.author_id
       WHERE c.post_id = ?
       ORDER BY c.created_at ASC`,
    )
    .all(postId) as any[];
  res.json({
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

socialRouter.post('/posts/:id/comments', requireAuth, (req: AuthedRequest, res) => {
  const postId = String(req.params.id);
  const body = String(req.body?.body || '').trim().slice(0, 1000);
  const parentId = req.body?.parentId ? String(req.body.parentId) : null;
  if (!body) {
    res.status(400).json({ error: 'Comment cannot be empty.' });
    return;
  }
  const post = db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId) as { author_id: string } | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO comments (id, author_id, post_id, parent_id, body) VALUES (?, ?, ?, ?, ?)').run(
    id,
    req.auth!.userId,
    postId,
    parentId,
    body,
  );
  createNotification(post.author_id, req.auth!.userId, 'comment', postId, 'New comment', `@${req.auth!.username}: "${body.slice(0, 80)}"`);
  res.status(201).json({ ok: true, id });
});

socialRouter.post('/reports', requireAuth, (req: AuthedRequest, res) => {
  const { targetType, targetId, reason } = req.body || {};
  if (!targetType || !targetId || !reason) {
    res.status(400).json({ error: 'Target and reason are required.' });
    return;
  }
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO reports (id, reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?, ?)').run(
    id,
    req.auth!.userId,
    String(targetType),
    String(targetId),
    String(reason).slice(0, 500),
  );
  res.status(201).json({ ok: true, id });
});

// STORIES & CLOSE FRIENDS & HIGHLIGHTS
socialRouter.get('/stories', optionalAuth, (req: AuthedRequest, res) => {
  const viewerId = req.auth?.userId;
  const rows = db
    .prepare(
      `SELECT s.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
       FROM stories s JOIN profiles pr ON pr.id = s.author_id
       WHERE s.expires_at > datetime('now') AND pr.is_suspended = 0
       ORDER BY s.created_at DESC`,
    )
    .all() as any[];

  const visible = rows.filter((s) => {
    if (s.privacy !== 'close_friends') return true;
    if (!viewerId) return false;
    if (s.author_id === viewerId) return true;
    return Boolean(db.prepare('SELECT 1 FROM close_friends WHERE user_id = ? AND friend_id = ?').get(s.author_id, viewerId));
  });

  const hydrated = visible.map((s) => {
    const viewers = db
      .prepare(
        `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url, sv.viewed_at
         FROM story_views sv JOIN profiles pr ON pr.id = sv.viewer_id
         WHERE sv.story_id = ? ORDER BY sv.viewed_at DESC`,
      )
      .all(s.id);
    const pollOptions = JSON.parse(s.poll_options_json || '[]') as string[];
    const voteRows = db
      .prepare('SELECT option_index, COUNT(*) as c FROM story_poll_votes WHERE story_id = ? GROUP BY option_index')
      .all(s.id) as { option_index: number; c: number }[];
    const pollCounts = pollOptions.map((_, idx) => voteRows.find((v) => v.option_index === idx)?.c || 0);
    const myVote = viewerId
      ? (db.prepare('SELECT option_index FROM story_poll_votes WHERE story_id = ? AND user_id = ?').get(s.id, viewerId) as
          | { option_index: number }
          | undefined)?.option_index ?? null
      : null;
    const answers = db
      .prepare(
        `SELECT sqa.id, sqa.answer_text, pr.username, pr.display_name
         FROM story_question_answers sqa JOIN profiles pr ON pr.id = sqa.user_id
         WHERE sqa.story_id = ? ORDER BY sqa.created_at DESC`,
      )
      .all(s.id);
    const viewed = viewerId ? Boolean(db.prepare('SELECT 1 FROM story_views WHERE story_id = ? AND viewer_id = ?').get(s.id, viewerId)) : false;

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
      myVote,
      questionPrompt: s.question_prompt,
      questionAnswers: answers,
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
  });

  res.json({ stories: hydrated });
});

socialRouter.post('/stories', requireAuth, (req: AuthedRequest, res) => {
  const { mediaUrl, mediaType, caption, musicTitle, overlays, pollQuestion, pollOptions, questionPrompt, privacy } = req.body || {};
  if (!mediaUrl) {
    res.status(400).json({ error: 'Story media is required.' });
    return;
  }
  const id = `story_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO stories (id, author_id, media_url, media_type, caption, music_title, overlays_json, poll_question, poll_options_json, question_prompt, privacy, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'))`,
  ).run(
    id,
    req.auth!.userId,
    String(mediaUrl),
    mediaType === 'video' ? 'video' : 'image',
    String(caption || '').slice(0, 300),
    String(musicTitle || '').slice(0, 120),
    JSON.stringify(Array.isArray(overlays) ? overlays : []),
    String(pollQuestion || '').slice(0, 160),
    JSON.stringify(Array.isArray(pollOptions) ? pollOptions.slice(0, 4) : []),
    String(questionPrompt || '').slice(0, 160),
    privacy === 'close_friends' ? 'close_friends' : 'everyone',
  );
  res.status(201).json({ ok: true, id });
});

socialRouter.post('/stories/:id/view', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('INSERT OR IGNORE INTO story_views (id, story_id, viewer_id) VALUES (?, ?, ?)').run(
    crypto.randomUUID(),
    String(req.params.id),
    req.auth!.userId,
  );
  res.json({ ok: true });
});

socialRouter.post('/stories/:id/react', requireAuth, (req: AuthedRequest, res) => {
  const storyId = String(req.params.id);
  const emoji = String(req.body?.emoji || '💜').slice(0, 8);
  const story = db.prepare('SELECT author_id FROM stories WHERE id = ?').get(storyId) as { author_id: string } | undefined;
  if (!story) {
    res.status(404).json({ error: 'Story not found' });
    return;
  }
  db.prepare('INSERT INTO story_reactions (id, story_id, user_id, emoji) VALUES (?, ?, ?, ?)').run(
    crypto.randomUUID(),
    storyId,
    req.auth!.userId,
    emoji,
  );
  createNotification(story.author_id, req.auth!.userId, 'story_reply', storyId, 'Story reaction', `@${req.auth!.username} reacted ${emoji} to your story`);
  res.json({ ok: true });
});

socialRouter.post('/stories/:id/poll', requireAuth, (req: AuthedRequest, res) => {
  const storyId = String(req.params.id);
  const optionIndex = Number(req.body?.optionIndex ?? 0);
  db.prepare(
    `INSERT INTO story_poll_votes (id, story_id, user_id, option_index) VALUES (?, ?, ?, ?)
     ON CONFLICT(story_id, user_id) DO UPDATE SET option_index = excluded.option_index`,
  ).run(crypto.randomUUID(), storyId, req.auth!.userId, optionIndex);
  res.json({ ok: true });
});

socialRouter.post('/stories/:id/question', requireAuth, (req: AuthedRequest, res) => {
  const storyId = String(req.params.id);
  const answer = String(req.body?.answer || '').trim().slice(0, 300);
  if (!answer) {
    res.status(400).json({ error: 'Answer cannot be empty.' });
    return;
  }
  db.prepare('INSERT INTO story_question_answers (id, story_id, user_id, answer_text) VALUES (?, ?, ?, ?)').run(
    crypto.randomUUID(),
    storyId,
    req.auth!.userId,
    answer,
  );
  res.status(201).json({ ok: true });
});

socialRouter.post('/highlights', requireAuth, (req: AuthedRequest, res) => {
  const { title, coverUrl, storyIds } = req.body || {};
  const cleanTitle = String(title || '').trim().slice(0, 40);
  if (!cleanTitle) {
    res.status(400).json({ error: 'Highlight title is required.' });
    return;
  }
  const id = `hl_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO story_highlights (id, user_id, title, cover_url, story_ids_json) VALUES (?, ?, ?, ?, ?)').run(
    id,
    req.auth!.userId,
    cleanTitle,
    String(coverUrl || ''),
    JSON.stringify(Array.isArray(storyIds) ? storyIds : []),
  );
  res.status(201).json({ ok: true, id });
});

socialRouter.get('/close-friends', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT pr.id, pr.username, pr.display_name, pr.avatar_url
       FROM close_friends cf JOIN profiles pr ON pr.id = cf.friend_id
       WHERE cf.user_id = ?`,
    )
    .all(req.auth!.userId);
  res.json({ closeFriends: rows });
});

socialRouter.post('/close-friends/:friendId', requireAuth, (req: AuthedRequest, res) => {
  const friendId = String(req.params.friendId);
  const existing = db.prepare('SELECT id FROM close_friends WHERE user_id = ? AND friend_id = ?').get(req.auth!.userId, friendId) as any;
  if (existing) {
    db.prepare('DELETE FROM close_friends WHERE id = ?').run(existing.id);
    res.json({ isCloseFriend: false });
  } else {
    db.prepare('INSERT INTO close_friends (id, user_id, friend_id) VALUES (?, ?, ?)').run(
      crypto.randomUUID(),
      req.auth!.userId,
      friendId,
    );
    res.json({ isCloseFriend: true });
  }
});

// SHORTS / REELS
socialRouter.get('/reels', optionalAuth, (req: AuthedRequest, res) => {
  const viewerId = req.auth?.userId;
  const rows = db
    .prepare(
      `SELECT r.*, pr.username, pr.display_name, pr.avatar_url, pr.is_verified
       FROM reels r JOIN profiles pr ON pr.id = r.author_id
       WHERE pr.is_suspended = 0
       ORDER BY r.created_at DESC`,
    )
    .all() as any[];

  const mapped = rows.map((r) => {
    const likesCount = (db.prepare('SELECT COUNT(*) as c FROM likes WHERE reel_id = ?').get(r.id) as { c: number }).c;
    const commentsCount = (db.prepare('SELECT COUNT(*) as c FROM comments WHERE reel_id = ?').get(r.id) as { c: number }).c;
    const isLiked = viewerId ? Boolean(db.prepare('SELECT 1 FROM likes WHERE reel_id = ? AND user_id = ?').get(r.id, viewerId)) : false;
    const isSaved = viewerId ? Boolean(db.prepare('SELECT 1 FROM saved_posts WHERE reel_id = ? AND user_id = ?').get(r.id, viewerId)) : false;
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
      likesCount,
      commentsCount,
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
  });
  res.json({ reels: mapped });
});

socialRouter.post('/reels', requireAuth, (req: AuthedRequest, res) => {
  const { videoUrl, posterUrl, caption, soundName, trimStart, trimEnd, durationSeconds } = req.body || {};
  if (!videoUrl && !posterUrl) {
    res.status(400).json({ error: 'Video or visual frame is required for Shorts.' });
    return;
  }
  const id = `reel_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO reels (id, author_id, video_url, poster_url, caption, sound_name, trim_start, trim_end, duration_seconds)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    req.auth!.userId,
    String(videoUrl || ''),
    String(posterUrl || ''),
    String(caption || '').slice(0, 1000),
    String(soundName || 'Original Audio').slice(0, 120),
    Number(trimStart || 0),
    Number(trimEnd || 0),
    Number(durationSeconds || 15),
  );
  res.status(201).json({ ok: true, id });
});

socialRouter.post('/reels/:id/view', optionalAuth, (req: AuthedRequest, res) => {
  const reelId = String(req.params.id);
  db.prepare('INSERT INTO reel_views (id, reel_id, viewer_id) VALUES (?, ?, ?)').run(
    crypto.randomUUID(),
    reelId,
    req.auth?.userId || null,
  );
  db.prepare('UPDATE reels SET views_count = views_count + 1 WHERE id = ?').run(reelId);
  const row = db.prepare('SELECT views_count FROM reels WHERE id = ?').get(reelId) as { views_count: number } | undefined;
  res.json({ viewsCount: row?.views_count || 0 });
});

socialRouter.post('/reels/:id/like', requireAuth, (req: AuthedRequest, res) => {
  const reelId = String(req.params.id);
  const userId = req.auth!.userId;
  const existing = db.prepare('SELECT id FROM likes WHERE reel_id = ? AND user_id = ?').get(reelId, userId) as { id: string } | undefined;
  if (existing) {
    db.prepare('DELETE FROM likes WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO likes (id, user_id, reel_id) VALUES (?, ?, ?)').run(crypto.randomUUID(), userId, reelId);
  }
  const likesCount = (db.prepare('SELECT COUNT(*) as c FROM likes WHERE reel_id = ?').get(reelId) as { c: number }).c;
  res.json({ liked: !existing, likesCount });
});

socialRouter.post('/reels/:id/save', requireAuth, (req: AuthedRequest, res) => {
  const reelId = String(req.params.id);
  const userId = req.auth!.userId;
  const existing = db.prepare('SELECT id FROM saved_posts WHERE reel_id = ? AND user_id = ?').get(reelId, userId) as { id: string } | undefined;
  if (existing) {
    db.prepare('DELETE FROM saved_posts WHERE id = ?').run(existing.id);
    res.json({ saved: false });
  } else {
    db.prepare('INSERT INTO saved_posts (id, user_id, reel_id) VALUES (?, ?, ?)').run(crypto.randomUUID(), userId, reelId);
    res.json({ saved: true });
  }
});

socialRouter.post('/reels/:id/repost', requireAuth, (req: AuthedRequest, res) => {
  const reelId = String(req.params.id);
  db.prepare('UPDATE reels SET reposts_count = reposts_count + 1 WHERE id = ?').run(reelId);
  const row = db.prepare('SELECT reposts_count FROM reels WHERE id = ?').get(reelId) as { reposts_count: number } | undefined;
  res.json({ repostsCount: row?.reposts_count || 0 });
});

socialRouter.get('/reels/:id/comments', (req, res) => {
  const reelId = String(req.params.id);
  const rows = db
    .prepare(
      `SELECT c.*, pr.username, pr.display_name, pr.avatar_url
       FROM comments c JOIN profiles pr ON pr.id = c.author_id
       WHERE c.reel_id = ? ORDER BY c.created_at ASC`,
    )
    .all(reelId);
  res.json({ comments: rows });
});

socialRouter.post('/reels/:id/comments', requireAuth, (req: AuthedRequest, res) => {
  const reelId = String(req.params.id);
  const body = String(req.body?.body || '').trim().slice(0, 600);
  if (!body) {
    res.status(400).json({ error: 'Comment cannot be empty.' });
    return;
  }
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO comments (id, author_id, reel_id, body) VALUES (?, ?, ?, ?)').run(id, req.auth!.userId, reelId, body);
  res.status(201).json({ ok: true, id });
});

// EXPLORE & SEARCH
socialRouter.get('/explore', optionalAuth, (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const category = String(req.query.category || '').trim();
  const viewerId = req.auth?.userId;

  const users = db
    .prepare(
      `SELECT p.id, p.username, p.display_name, p.bio, p.avatar_url, p.is_verified,
        (SELECT COUNT(*) FROM follows f WHERE f.following_id = p.id AND f.status = 'accepted') as followers_count
       FROM profiles p
       WHERE p.is_suspended = 0 AND (? = '' OR lower(p.username) LIKE ? OR lower(p.display_name) LIKE ?)
       ORDER BY followers_count DESC
       LIMIT 16`,
    )
    .all(q, `%${q}%`, `%${q}%`) as any[];

  const hashtags = db
    .prepare(
      `SELECT tag, usage_count FROM hashtags
       WHERE (? = '' OR lower(tag) LIKE ?)
       ORDER BY usage_count DESC LIMIT 12`,
    )
    .all(q.replace(/^#/, ''), `%${q.replace(/^#/, '')}%`);

  let postWhere = `po.is_archived = 0 AND pr.is_suspended = 0 AND pr.is_private = 0`;
  const postParams: any[] = [];
  if (q) {
    postWhere += ` AND (lower(po.caption) LIKE ? OR lower(po.location) LIKE ? OR lower(pr.username) LIKE ?)`;
    postParams.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category && category !== 'All') {
    postWhere += ` AND lower(po.category) = lower(?)`;
    postParams.push(category);
  }

  const rawPosts = db
    .prepare(
      `SELECT po.*, pr.username as author_username, pr.display_name as author_display_name, pr.avatar_url as author_avatar_url, pr.is_verified as author_verified
       FROM posts po JOIN profiles pr ON pr.id = po.author_id
       WHERE ${postWhere}
       ORDER BY (SELECT COUNT(*) FROM likes l WHERE l.post_id = po.id) DESC, po.created_at DESC
       LIMIT 24`,
    )
    .all(...postParams) as any[];

  const trendingSounds = db
    .prepare('SELECT sound_name as name, COUNT(*) as uses, SUM(views_count) as plays FROM reels GROUP BY sound_name ORDER BY plays DESC LIMIT 8')
    .all();

  res.json({
    users: users.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      bio: u.bio,
      avatarUrl: u.avatar_url,
      isVerified: Boolean(u.is_verified),
      followersCount: u.followers_count,
    })),
    hashtags,
    posts: hydratePosts(rawPosts, viewerId),
    trendingSounds,
  });
});

// NOTIFICATIONS
socialRouter.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT n.*, pr.username as actor_username, pr.display_name as actor_display_name, pr.avatar_url as actor_avatar_url
       FROM notifications n
       LEFT JOIN profiles pr ON pr.id = n.actor_id
       WHERE n.recipient_id = ?
       ORDER BY n.created_at DESC
       LIMIT 60`,
    )
    .all(req.auth!.userId) as any[];

  res.json({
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
});

socialRouter.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_id = ?').run(req.auth!.userId);
  res.json({ ok: true });
});
