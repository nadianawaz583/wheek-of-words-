import { Hono } from 'hono';
import crypto from 'node:crypto';
import type { Env, HonoEnv } from '../types.ts';
import { getOnlineUserIdsFromHub, isSafeMediaOrWebUrl, optionalAuth, pushRealtimeEvent, requireAuth } from '../auth.ts';

export const messagingRoutes = new Hono<HonoEnv>();

async function formatConversation(env: Env, convId: string, viewerId: string, onlineIds?: Set<string>) {
  const conv = await env.DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(convId).first<any>();
  if (!conv) return null;

  const myMember = await env.DB.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, viewerId)
    .first<any>();
  if (!myMember) return null;

  const membersRes = await env.DB.prepare(
    `SELECT cm.role, cm.last_read_at, pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified, pr.last_seen_at,
            us.show_online_status, us.show_last_seen
     FROM conversation_members cm
     JOIN profiles pr ON pr.id = cm.user_id
     LEFT JOIN user_settings us ON us.user_id = pr.id
     WHERE cm.conversation_id = ?`,
  )
    .bind(convId)
    .all<any>();

  const onlineSet = onlineIds ?? new Set(await getOnlineUserIdsFromHub(env));
  const mappedMembers = (membersRes.results || []).map((m) => ({
    id: m.id,
    username: m.username,
    displayName: m.display_name,
    avatarUrl: m.avatar_url,
    isVerified: Boolean(m.is_verified),
    role: m.role,
    isOnline: m.show_online_status ? onlineSet.has(m.id) : false,
    lastSeenAt: m.show_last_seen ? m.last_seen_at : null,
    lastReadAt: m.last_read_at,
  }));

  const lastMessage = await env.DB.prepare(
    `SELECT m.*, pr.username as sender_username
     FROM messages m JOIN profiles pr ON pr.id = m.sender_id
     WHERE m.conversation_id = ? AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
     ORDER BY m.created_at DESC LIMIT 1`,
  )
    .bind(convId)
    .first<any>();

  const unreadRow = await env.DB.prepare(
    `SELECT COUNT(*) as c FROM messages
     WHERE conversation_id = ? AND sender_id <> ? AND created_at > ? AND is_deleted = 0`,
  )
    .bind(convId, viewerId, myMember.last_read_at || '1970-01-01')
    .first<{ c: number }>();

  const peer = !conv.is_group ? mappedMembers.find((m) => m.id !== viewerId) || mappedMembers[0] : null;

  return {
    id: conv.id,
    isGroup: Boolean(conv.is_group),
    title: conv.is_group ? conv.title : peer?.displayName || 'Direct Chat',
    avatarUrl: conv.is_group ? conv.avatar_url : peer?.avatarUrl || '',
    disappearingSeconds: conv.disappearing_seconds,
    isPinned: Boolean(myMember.is_pinned),
    isArchived: Boolean(myMember.is_archived),
    isMuted: Boolean(myMember.is_muted),
    isRequest: Boolean(myMember.is_request),
    myRole: myMember.role,
    unreadCount: Number(unreadRow?.c || 0),
    members: mappedMembers,
    peer,
    lastMessage: lastMessage
      ? {
          id: lastMessage.id,
          body: lastMessage.is_deleted ? 'Message deleted' : lastMessage.body,
          messageType: lastMessage.message_type,
          senderUsername: lastMessage.sender_username,
          createdAt: lastMessage.created_at,
        }
      : null,
    updatedAt: conv.updated_at,
  };
}

async function hydrateMessages(env: Env, rows: any[]) {
  return Promise.all(
    rows.map(async (m) => {
      const attachmentsRes = await env.DB.prepare('SELECT * FROM message_attachments WHERE message_id = ?').bind(m.id).all();
      const reactionsRes = await env.DB.prepare(
        `SELECT mr.emoji, mr.user_id, pr.username
         FROM message_reactions mr JOIN profiles pr ON pr.id = mr.user_id
         WHERE mr.message_id = ?`,
      )
        .bind(m.id)
        .all();
      const replyTo = m.reply_to_id
        ? await env.DB.prepare(
            `SELECT m2.id, m2.body, m2.message_type, pr.username as sender_username
             FROM messages m2 JOIN profiles pr ON pr.id = m2.sender_id WHERE m2.id = ?`,
          )
            .bind(m.reply_to_id)
            .first<any>()
        : null;

      return {
        id: m.id,
        conversationId: m.conversation_id,
        senderId: m.sender_id,
        sender: {
          id: m.sender_id,
          username: m.sender_username,
          displayName: m.sender_display_name,
          avatarUrl: m.sender_avatar_url,
        },
        replyTo,
        messageType: m.message_type,
        body: m.is_deleted ? 'This message was deleted' : m.body,
        isEdited: Boolean(m.is_edited),
        isDeleted: Boolean(m.is_deleted),
        deliveredAt: m.delivered_at,
        expiresAt: m.expires_at,
        createdAt: m.created_at,
        attachments: attachmentsRes.results || [],
        reactions: reactionsRes.results || [],
      };
    }),
  );
}

messagingRoutes.get('/conversations', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const rowsRes = await c.env.DB.prepare(
    `SELECT c.id FROM conversations c
     JOIN conversation_members cm ON cm.conversation_id = c.id
     WHERE cm.user_id = ?
     ORDER BY cm.is_pinned DESC, c.updated_at DESC`,
  )
    .bind(auth.userId)
    .all<{ id: string }>();

  const onlineIds = new Set(await getOnlineUserIdsFromHub(c.env));
  const formatted = await Promise.all((rowsRes.results || []).map((r) => formatConversation(c.env, r.id, auth.userId, onlineIds)));
  return c.json({ conversations: formatted.filter(Boolean) });
});

messagingRoutes.post('/conversations/direct', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const peerId = String(body.peerId || '');
  if (!peerId || peerId === auth.userId) {
    return c.json({ error: 'Select another user to message.' }, 400);
  }
  const peer = await c.env.DB.prepare('SELECT id, is_private FROM profiles WHERE id = ?').bind(peerId).first<any>();
  if (!peer) {
    return c.json({ error: 'User not found.' }, 404);
  }

  const existing = await c.env.DB.prepare(
    `SELECT c.id FROM conversations c
     JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
     JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
     WHERE c.is_group = 0 LIMIT 1`,
  )
    .bind(auth.userId, peerId)
    .first<{ id: string }>();

  if (existing) {
    return c.json({ conversation: await formatConversation(c.env, existing.id, auth.userId) });
  }

  const convId = `conv_${crypto.randomUUID()}`;
  const peerFollowsBack = await c.env.DB.prepare(
    "SELECT 1 as ok FROM follows WHERE follower_id = ? AND following_id = ? AND status = 'accepted'",
  )
    .bind(peerId, auth.userId)
    .first();
  const isRequestForPeer = peer.is_private && !peerFollowsBack ? 1 : 0;

  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO conversations (id, is_group, created_by) VALUES (?, 0, ?)').bind(convId, auth.userId),
    c.env.DB.prepare('INSERT INTO conversation_members (id, conversation_id, user_id, role, is_request) VALUES (?, ?, ?, ?, 0)').bind(
      crypto.randomUUID(),
      convId,
      auth.userId,
      'admin',
    ),
    c.env.DB.prepare('INSERT INTO conversation_members (id, conversation_id, user_id, role, is_request) VALUES (?, ?, ?, ?, ?)').bind(
      crypto.randomUUID(),
      convId,
      peerId,
      'admin',
      isRequestForPeer,
    ),
  ]);

  return c.json({ conversation: await formatConversation(c.env, convId, auth.userId) }, 201);
});

messagingRoutes.post('/conversations/group', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { title, avatarUrl, memberIds } = body;
  const cleanTitle = String(title || '').trim().slice(0, 80);
  const members = Array.isArray(memberIds) ? Array.from(new Set(memberIds.map(String))) : [];
  if (!cleanTitle) {
    return c.json({ error: 'Group title is required.' }, 400);
  }
  if (avatarUrl && !isSafeMediaOrWebUrl(String(avatarUrl))) {
    return c.json({ error: 'Invalid avatar URL.' }, 400);
  }

  const convId = `conv_${crypto.randomUUID()}`;
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare('INSERT INTO conversations (id, is_group, title, avatar_url, created_by) VALUES (?, 1, ?, ?, ?)').bind(
      convId,
      cleanTitle,
      String(avatarUrl || ''),
      auth.userId,
    ),
    c.env.DB.prepare('INSERT INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, ?)').bind(
      crypto.randomUUID(),
      convId,
      auth.userId,
      'admin',
    ),
  ];

  for (const mId of members) {
    if (mId === auth.userId) continue;
    statements.push(
      c.env.DB.prepare('INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, ?)').bind(
        crypto.randomUUID(),
        convId,
        mId,
        'member',
      ),
      c.env.DB.prepare(
        `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
         VALUES (?, ?, ?, 'group_invite', ?, ?, ?)`,
      ).bind(crypto.randomUUID(), mId, auth.userId, convId, 'Added to group', `@${auth.username} added you to ${cleanTitle}`),
    );
  }

  await c.env.DB.batch(statements);
  return c.json({ conversation: await formatConversation(c.env, convId, auth.userId) }, 201);
});

messagingRoutes.post('/conversations/:id/settings', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const convId = String(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { isPinned, isArchived, isMuted, acceptRequest, disappearingSeconds } = body;

  const isMember = await c.env.DB.prepare('SELECT 1 as ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, auth.userId)
    .first();
  if (!isMember) {
    return c.json({ error: 'Not a member of this conversation.' }, 403);
  }

  await c.env.DB.prepare(
    `UPDATE conversation_members
     SET is_pinned = COALESCE(?, is_pinned),
         is_archived = COALESCE(?, is_archived),
         is_muted = COALESCE(?, is_muted),
         is_request = CASE WHEN ? = 1 THEN 0 ELSE is_request END
     WHERE conversation_id = ? AND user_id = ?`,
  )
    .bind(
      isPinned !== undefined ? (isPinned ? 1 : 0) : null,
      isArchived !== undefined ? (isArchived ? 1 : 0) : null,
      isMuted !== undefined ? (isMuted ? 1 : 0) : null,
      acceptRequest ? 1 : 0,
      convId,
      auth.userId,
    )
    .run();

  if (typeof disappearingSeconds === 'number') {
    await c.env.DB.prepare('UPDATE conversations SET disappearing_seconds = ? WHERE id = ?')
      .bind(Math.max(0, disappearingSeconds), convId)
      .run();
  }
  return c.json({ conversation: await formatConversation(c.env, convId, auth.userId) });
});

messagingRoutes.post('/conversations/:id/members', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const convId = String(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const targetId = String(body.userId || '');
  const action = String(body.action || '');

  const actorMember = await c.env.DB.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, auth.userId)
    .first<{ role: string }>();
  if (!actorMember || actorMember.role !== 'admin') {
    return c.json({ error: 'Only group admins can manage members.' }, 403);
  }
  if (action === 'remove') {
    await c.env.DB.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .bind(convId, targetId)
      .run();
  } else if (action === 'promote') {
    await c.env.DB.prepare("UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?")
      .bind(convId, targetId)
      .run();
  } else {
    await c.env.DB.prepare("INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')")
      .bind(crypto.randomUUID(), convId, targetId)
      .run();
  }
  return c.json({ conversation: await formatConversation(c.env, convId, auth.userId) });
});

messagingRoutes.get('/conversations/:id/messages', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const convId = String(c.req.param('id'));
  const q = String(c.req.query('q') || '')
    .trim()
    .toLowerCase();

  const isMember = await c.env.DB.prepare('SELECT 1 as ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, auth.userId)
    .first();
  if (!isMember) {
    return c.json({ error: 'Not a member of this conversation.' }, 403);
  }

  await c.env.DB.prepare("UPDATE conversation_members SET last_read_at = datetime('now') WHERE conversation_id = ? AND user_id = ?")
    .bind(convId, auth.userId)
    .run();

  await pushRealtimeEvent(c.env, {
    kind: 'broadcast_conversation',
    conversationId: convId,
    excludeUserId: auth.userId,
    payload: { type: 'chat:read', conversationId: convId, userId: auth.userId, readAt: new Date().toISOString() },
  });

  const rowsRes = await c.env.DB.prepare(
    `SELECT m.*, pr.username as sender_username, pr.display_name as sender_display_name, pr.avatar_url as sender_avatar_url
     FROM messages m
     JOIN profiles pr ON pr.id = m.sender_id
     WHERE m.conversation_id = ?
       AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
       AND (? = '' OR lower(m.body) LIKE ?)
     ORDER BY m.created_at ASC
     LIMIT 200`,
  )
    .bind(convId, q, `%${q}%`)
    .all<any>();

  return c.json({ messages: await hydrateMessages(c.env, rowsRes.results || []) });
});

messagingRoutes.post('/conversations/:id/messages', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const convId = String(c.req.param('id'));
  const reqBody = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const { body, messageType, replyToId, attachments } = reqBody;

  const isMember = await c.env.DB.prepare('SELECT 1 as ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, auth.userId)
    .first();
  if (!isMember) {
    return c.json({ error: 'Not a member of this conversation.' }, 403);
  }

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (att?.fileUrl && !isSafeMediaOrWebUrl(String(att.fileUrl))) {
        return c.json({ error: 'Invalid attachment URL.' }, 400);
      }
    }
  }

  const conv = await c.env.DB.prepare('SELECT disappearing_seconds FROM conversations WHERE id = ?')
    .bind(convId)
    .first<{ disappearing_seconds: number }>();
  const expiresExpr =
    conv && conv.disappearing_seconds > 0
      ? new Date(Date.now() + conv.disappearing_seconds * 1000).toISOString().replace('T', ' ').slice(0, 19)
      : null;

  const msgId = `msg_${crypto.randomUUID()}`;
  const cleanBody = String(body || '').slice(0, 4000);
  const cleanType = ['text', 'image', 'video', 'voice', 'document', 'gif', 'sticker', 'forward'].includes(String(messageType))
    ? String(messageType)
    : 'text';

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO messages (id, conversation_id, sender_id, reply_to_id, message_type, body, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(msgId, convId, auth.userId, replyToId ? String(replyToId) : null, cleanType, cleanBody, expiresExpr),
    c.env.DB.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").bind(convId),
    c.env.DB.prepare("UPDATE conversation_members SET last_read_at = datetime('now') WHERE conversation_id = ? AND user_id = ?").bind(
      convId,
      auth.userId,
    ),
  ];

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att?.fileUrl) continue;
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO message_attachments (id, message_id, file_url, file_name, mime_type, size_bytes, duration_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          crypto.randomUUID(),
          msgId,
          String(att.fileUrl),
          String(att.fileName || ''),
          String(att.mimeType || ''),
          Number(att.sizeBytes || 0),
          Number(att.durationMs || 0),
        ),
      );
    }
  }

  await c.env.DB.batch(statements);

  const row = await c.env.DB.prepare(
    `SELECT m.*, pr.username as sender_username, pr.display_name as sender_display_name, pr.avatar_url as sender_avatar_url
     FROM messages m JOIN profiles pr ON pr.id = m.sender_id WHERE m.id = ?`,
  )
    .bind(msgId)
    .first();
  const hydrated = (await hydrateMessages(c.env, [row]))[0];

  await pushRealtimeEvent(c.env, {
    kind: 'broadcast_conversation',
    conversationId: convId,
    payload: { type: 'chat:message', conversationId: convId, message: hydrated },
  });

  const otherRes = await c.env.DB.prepare('SELECT user_id, is_muted FROM conversation_members WHERE conversation_id = ? AND user_id <> ?')
    .bind(convId, auth.userId)
    .all<{ user_id: string; is_muted: number }>();

  for (const m of otherRes.results || []) {
    if (!m.is_muted) {
      const notifId = crypto.randomUUID();
      const preview = cleanType === 'voice' ? 'Sent a voice note' : cleanBody.slice(0, 80) || `Sent a ${cleanType}`;
      await c.env.DB.prepare(
        `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
         VALUES (?, ?, ?, 'message', ?, ?, ?)`,
      )
        .bind(notifId, m.user_id, auth.userId, convId, 'New message', `@${auth.username}: ${preview}`)
        .run();
      await pushRealtimeEvent(c.env, {
        kind: 'push_user',
        userId: m.user_id,
        payload: {
          type: 'notification:new',
          notification: { id: notifId, type: 'message', entityId: convId, title: 'New message', body: `@${auth.username}: ${preview}` },
        },
      });
    }
  }

  return c.json({ message: hydrated }, 201);
});

messagingRoutes.patch('/messages/:id', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const msgId = String(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?')
    .bind(msgId)
    .first<{ sender_id: string; conversation_id: string }>();
  if (!existing || existing.sender_id !== auth.userId) {
    return c.json({ error: 'Cannot edit this message.' }, 403);
  }
  const reqBody = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const body = String(reqBody.body || '').trim().slice(0, 4000);
  await c.env.DB.prepare("UPDATE messages SET body = ?, is_edited = 1, updated_at = datetime('now') WHERE id = ?")
    .bind(body, msgId)
    .run();
  await pushRealtimeEvent(c.env, {
    kind: 'broadcast_conversation',
    conversationId: existing.conversation_id,
    payload: { type: 'chat:message_updated', messageId: msgId, body },
  });
  return c.json({ ok: true });
});

messagingRoutes.delete('/messages/:id', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const msgId = String(c.req.param('id'));
  const existing = await c.env.DB.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?')
    .bind(msgId)
    .first<{ sender_id: string; conversation_id: string }>();
  if (!existing || existing.sender_id !== auth.userId) {
    return c.json({ error: 'Cannot delete this message.' }, 403);
  }
  await c.env.DB.prepare("UPDATE messages SET is_deleted = 1, body = '' WHERE id = ?").bind(msgId).run();
  await pushRealtimeEvent(c.env, {
    kind: 'broadcast_conversation',
    conversationId: existing.conversation_id,
    payload: { type: 'chat:message_deleted', messageId: msgId },
  });
  return c.json({ ok: true });
});

messagingRoutes.post('/messages/:id/react', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const msgId = String(c.req.param('id'));
  const reqBody = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const emoji = String(reqBody.emoji || '❤️').slice(0, 8);
  const msg = await c.env.DB.prepare('SELECT conversation_id FROM messages WHERE id = ?')
    .bind(msgId)
    .first<{ conversation_id: string }>();
  if (!msg) {
    return c.json({ error: 'Message not found' }, 404);
  }
  const isMember = await c.env.DB.prepare('SELECT 1 as ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .bind(msg.conversation_id, auth.userId)
    .first();
  if (!isMember) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const existing = await c.env.DB.prepare('SELECT id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
    .bind(msgId, auth.userId, emoji)
    .first<{ id: string }>();

  if (existing) {
    await c.env.DB.prepare('DELETE FROM message_reactions WHERE id = ?').bind(existing.id).run();
  } else {
    await c.env.DB.prepare('INSERT INTO message_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)')
      .bind(crypto.randomUUID(), msgId, auth.userId, emoji)
      .run();
  }

  const reactionsRes = await c.env.DB.prepare(
    'SELECT mr.emoji, mr.user_id, pr.username FROM message_reactions mr JOIN profiles pr ON pr.id = mr.user_id WHERE mr.message_id = ?',
  )
    .bind(msgId)
    .all();
  const reactions = reactionsRes.results || [];
  await pushRealtimeEvent(c.env, {
    kind: 'broadcast_conversation',
    conversationId: msg.conversation_id,
    payload: { type: 'chat:reaction', messageId: msgId, reactions },
  });
  return c.json({ reactions });
});

// CALL HISTORY
messagingRoutes.get('/calls', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const rowsRes = await c.env.DB.prepare(
    `SELECT c.*,
            caller.username as caller_username, caller.display_name as caller_display_name, caller.avatar_url as caller_avatar_url,
            callee.username as callee_username, callee.display_name as callee_display_name, callee.avatar_url as callee_avatar_url
     FROM calls c
     JOIN profiles caller ON caller.id = c.caller_id
     LEFT JOIN profiles callee ON callee.id = c.callee_id
     WHERE c.caller_id = ? OR c.callee_id = ?
     ORDER BY c.started_at DESC LIMIT 40`,
  )
    .bind(auth.userId, auth.userId)
    .all();
  return c.json({ calls: rowsRes.results || [] });
});

// LIVE STREAMS
messagingRoutes.get('/live', optionalAuth, async (c) => {
  const streamsRes = await c.env.DB.prepare(
    `SELECT ls.*, pr.username as host_username, pr.display_name as host_display_name, pr.avatar_url as host_avatar_url, pr.is_verified as host_verified,
            (SELECT COUNT(*) FROM live_viewers lv WHERE lv.stream_id = ls.id) as viewers_count
     FROM live_streams ls JOIN profiles pr ON pr.id = ls.host_id
     ORDER BY ls.status = 'live' DESC, ls.started_at DESC
     LIMIT 20`,
  ).all();
  return c.json({ streams: streamsRes.results || [] });
});

messagingRoutes.post('/live', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const cleanTitle = String(body.title || '').trim().slice(0, 140);
  if (!cleanTitle) {
    return c.json({ error: 'Stream title is required.' }, 400);
  }
  if (body.thumbnailUrl && !isSafeMediaOrWebUrl(String(body.thumbnailUrl))) {
    return c.json({ error: 'Invalid thumbnail URL.' }, 400);
  }
  const id = `live_${crypto.randomUUID()}`;
  await c.env.DB.prepare('INSERT INTO live_streams (id, host_id, title, category, thumbnail_url, status) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, auth.userId, cleanTitle, String(body.category || 'Creative'), String(body.thumbnailUrl || ''), 'live')
    .run();

  const followersRes = await c.env.DB.prepare("SELECT follower_id FROM follows WHERE following_id = ? AND status = 'accepted'")
    .bind(auth.userId)
    .all<{ follower_id: string }>();

  for (const f of followersRes.results || []) {
    const notifId = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
       VALUES (?, ?, ?, 'live', ?, ?, ?)`,
    )
      .bind(notifId, f.follower_id, auth.userId, id, 'Live now', `@${auth.username} started streaming: ${cleanTitle}`)
      .run();
    await pushRealtimeEvent(c.env, {
      kind: 'push_user',
      userId: f.follower_id,
      payload: {
        type: 'notification:new',
        notification: { id: notifId, type: 'live', entityId: id, title: 'Live now', body: `@${auth.username} is live` },
      },
    });
  }

  return c.json({ id }, 201);
});

messagingRoutes.post('/live/:id/end', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const streamId = String(c.req.param('id'));
  const stream = await c.env.DB.prepare('SELECT * FROM live_streams WHERE id = ?').bind(streamId).first<any>();
  if (!stream || stream.host_id !== auth.userId) {
    return c.json({ error: 'Only host can end stream.' }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  let savedReelId: string | null = null;
  if (body.saveAsReel && body.recordingUrl && isSafeMediaOrWebUrl(String(body.recordingUrl))) {
    savedReelId = `reel_${crypto.randomUUID()}`;
    await c.env.DB.prepare(
      `INSERT INTO reels (id, author_id, video_url, poster_url, caption, sound_name)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(savedReelId, auth.userId, String(body.recordingUrl), stream.thumbnail_url || '', `Live Replay: ${stream.title}`, 'Live Stream Replay')
      .run();
  }
  await c.env.DB.prepare("UPDATE live_streams SET status = 'ended', ended_at = datetime('now'), saved_reel_id = ? WHERE id = ?")
    .bind(savedReelId, streamId)
    .run();
  await pushRealtimeEvent(c.env, {
    kind: 'broadcast_live',
    streamId,
    payload: { type: 'live:ended', streamId, savedReelId },
  });
  return c.json({ ok: true, savedReelId });
});

messagingRoutes.get('/live/:id/chat', async (c) => {
  const rowsRes = await c.env.DB.prepare(
    `SELECT lcm.*, pr.username, pr.display_name, pr.avatar_url
     FROM live_chat_messages lcm JOIN profiles pr ON pr.id = lcm.user_id
     WHERE lcm.stream_id = ? ORDER BY lcm.created_at ASC LIMIT 100`,
  )
    .bind(String(c.req.param('id')))
    .all();
  return c.json({ messages: rowsRes.results || [] });
});

messagingRoutes.post('/live/:id/chat', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const streamId = String(c.req.param('id'));
  const reqBody = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const body = String(reqBody.body || '').trim().slice(0, 300);
  if (!body) {
    return c.json({ error: 'Message cannot be empty.' }, 400);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO live_chat_messages (id, stream_id, user_id, body) VALUES (?, ?, ?, ?)')
    .bind(id, streamId, auth.userId, body)
    .run();
  const profile = await c.env.DB.prepare('SELECT username, display_name, avatar_url FROM profiles WHERE id = ?')
    .bind(auth.userId)
    .first<any>();
  const payload = {
    id,
    stream_id: streamId,
    user_id: auth.userId,
    username: profile?.username || auth.username,
    display_name: profile?.display_name || auth.username,
    avatar_url: profile?.avatar_url || '',
    body,
    created_at: new Date().toISOString(),
  };
  await pushRealtimeEvent(c.env, {
    kind: 'broadcast_live',
    streamId,
    payload: { type: 'live:chat', streamId, message: payload },
  });
  return c.json({ message: payload }, 201);
});
