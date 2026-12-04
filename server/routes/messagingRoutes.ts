import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from '../db.ts';
import { optionalAuth, requireAuth, type AuthedRequest } from '../auth.ts';
import { broadcastToConversation, broadcastToLiveRoom, getOnlineUserIds, pushToUser } from '../ws.ts';

export const messagingRouter = Router();

function formatConversation(convId: string, viewerId: string) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  if (!conv) return null;

  const myMember = db
    .prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .get(convId, viewerId) as any;
  if (!myMember) return null;

  const members = db
    .prepare(
      `SELECT cm.role, cm.last_read_at, pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified, pr.last_seen_at,
              us.show_online_status, us.show_last_seen
       FROM conversation_members cm
       JOIN profiles pr ON pr.id = cm.user_id
       LEFT JOIN user_settings us ON us.user_id = pr.id
       WHERE cm.conversation_id = ?`,
    )
    .all(convId) as any[];

  const onlineIds = new Set(getOnlineUserIds());
  const mappedMembers = members.map((m) => ({
    id: m.id,
    username: m.username,
    displayName: m.display_name,
    avatarUrl: m.avatar_url,
    isVerified: Boolean(m.is_verified),
    role: m.role,
    isOnline: m.show_online_status ? onlineIds.has(m.id) : false,
    lastSeenAt: m.show_last_seen ? m.last_seen_at : null,
    lastReadAt: m.last_read_at,
  }));

  const lastMessage = db
    .prepare(
      `SELECT m.*, pr.username as sender_username
       FROM messages m JOIN profiles pr ON pr.id = m.sender_id
       WHERE m.conversation_id = ? AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
       ORDER BY m.created_at DESC LIMIT 1`,
    )
    .get(convId) as any;

  const unreadCount = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM messages
         WHERE conversation_id = ? AND sender_id <> ? AND created_at > ? AND is_deleted = 0`,
      )
      .get(convId, viewerId, myMember.last_read_at || '1970-01-01') as { c: number }
  ).c;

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
    unreadCount,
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

messagingRouter.get('/conversations', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const rows = db
    .prepare(
      `SELECT c.id FROM conversations c
       JOIN conversation_members cm ON cm.conversation_id = c.id
       WHERE cm.user_id = ?
       ORDER BY cm.is_pinned DESC, c.updated_at DESC`,
    )
    .all(userId) as { id: string }[];

  const conversations = rows.map((r) => formatConversation(r.id, userId)).filter(Boolean);
  res.json({ conversations });
});

messagingRouter.post('/conversations/direct', requireAuth, (req: AuthedRequest, res) => {
  const peerId = String(req.body?.peerId || '');
  const userId = req.auth!.userId;
  if (!peerId || peerId === userId) {
    res.status(400).json({ error: 'Select another user to message.' });
    return;
  }
  const peer = db.prepare('SELECT id, is_private FROM profiles WHERE id = ?').get(peerId) as any;
  if (!peer) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const existing = db
    .prepare(
      `SELECT c.id FROM conversations c
       JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
       JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
       WHERE c.is_group = 0 LIMIT 1`,
    )
    .get(userId, peerId) as { id: string } | undefined;

  if (existing) {
    res.json({ conversation: formatConversation(existing.id, userId) });
    return;
  }

  const convId = `conv_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO conversations (id, is_group, created_by) VALUES (?, 0, ?)').run(convId, userId);

  const peerFollowsBack = db
    .prepare("SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? AND status = 'accepted'")
    .get(peerId, userId);
  const isRequestForPeer = peer.is_private && !peerFollowsBack ? 1 : 0;

  db.prepare('INSERT INTO conversation_members (id, conversation_id, user_id, role, is_request) VALUES (?, ?, ?, ?, 0)').run(
    crypto.randomUUID(),
    convId,
    userId,
    'admin',
  );
  db.prepare('INSERT INTO conversation_members (id, conversation_id, user_id, role, is_request) VALUES (?, ?, ?, ?, ?)').run(
    crypto.randomUUID(),
    convId,
    peerId,
    'admin',
    isRequestForPeer,
  );

  res.status(201).json({ conversation: formatConversation(convId, userId) });
});

messagingRouter.post('/conversations/group', requireAuth, (req: AuthedRequest, res) => {
  const { title, avatarUrl, memberIds } = req.body || {};
  const cleanTitle = String(title || '').trim().slice(0, 80);
  const members = Array.isArray(memberIds) ? Array.from(new Set(memberIds.map(String))) : [];
  if (!cleanTitle) {
    res.status(400).json({ error: 'Group title is required.' });
    return;
  }
  const convId = `conv_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO conversations (id, is_group, title, avatar_url, created_by) VALUES (?, 1, ?, ?, ?)').run(
    convId,
    cleanTitle,
    String(avatarUrl || ''),
    req.auth!.userId,
  );

  db.prepare('INSERT INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, ?)').run(
    crypto.randomUUID(),
    convId,
    req.auth!.userId,
    'admin',
  );

  for (const mId of members) {
    if (mId === req.auth!.userId) continue;
    db.prepare('INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, ?)').run(
      crypto.randomUUID(),
      convId,
      mId,
      'member',
    );
    db.prepare(
      `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
       VALUES (?, ?, ?, 'group_invite', ?, ?, ?)`,
    ).run(crypto.randomUUID(), mId, req.auth!.userId, convId, 'Added to group', `@${req.auth!.username} added you to ${cleanTitle}`);
  }

  res.status(201).json({ conversation: formatConversation(convId, req.auth!.userId) });
});

messagingRouter.post('/conversations/:id/settings', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const userId = req.auth!.userId;
  const { isPinned, isArchived, isMuted, acceptRequest, disappearingSeconds } = req.body || {};

  db.prepare(
    `UPDATE conversation_members
     SET is_pinned = COALESCE(?, is_pinned),
         is_archived = COALESCE(?, is_archived),
         is_muted = COALESCE(?, is_muted),
         is_request = CASE WHEN ? = 1 THEN 0 ELSE is_request END
     WHERE conversation_id = ? AND user_id = ?`,
  ).run(
    isPinned !== undefined ? (isPinned ? 1 : 0) : null,
    isArchived !== undefined ? (isArchived ? 1 : 0) : null,
    isMuted !== undefined ? (isMuted ? 1 : 0) : null,
    acceptRequest ? 1 : 0,
    convId,
    userId,
  );

  if (typeof disappearingSeconds === 'number') {
    db.prepare('UPDATE conversations SET disappearing_seconds = ? WHERE id = ?').run(Math.max(0, disappearingSeconds), convId);
  }
  res.json({ conversation: formatConversation(convId, userId) });
});

messagingRouter.post('/conversations/:id/members', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const { userId: targetId, action } = req.body || {};
  const actorMember = db
    .prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .get(convId, req.auth!.userId) as { role: string } | undefined;
  if (!actorMember || actorMember.role !== 'admin') {
    res.status(403).json({ error: 'Only group admins can manage members.' });
    return;
  }
  if (action === 'remove') {
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(convId, String(targetId));
  } else if (action === 'promote') {
    db.prepare("UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?").run(convId, String(targetId));
  } else {
    db.prepare("INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')").run(
      crypto.randomUUID(),
      convId,
      String(targetId),
    );
  }
  res.json({ conversation: formatConversation(convId, req.auth!.userId) });
});

function hydrateMessages(rows: any[]) {
  return rows.map((m) => {
    const attachments = db.prepare('SELECT * FROM message_attachments WHERE message_id = ?').all(m.id);
    const reactions = db
      .prepare(
        `SELECT mr.emoji, mr.user_id, pr.username
         FROM message_reactions mr JOIN profiles pr ON pr.id = mr.user_id
         WHERE mr.message_id = ?`,
      )
      .all(m.id);
    const replyTo = m.reply_to_id
      ? (db
          .prepare(
            `SELECT m2.id, m2.body, m2.message_type, pr.username as sender_username
             FROM messages m2 JOIN profiles pr ON pr.id = m2.sender_id WHERE m2.id = ?`,
          )
          .get(m.reply_to_id) as any)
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
      attachments,
      reactions,
    };
  });
}

messagingRouter.get('/conversations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const q = String(req.query.q || '').trim().toLowerCase();
  const userId = req.auth!.userId;

  const isMember = db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId);
  if (!isMember) {
    res.status(403).json({ error: 'Not a member of this conversation.' });
    return;
  }

  db.prepare("UPDATE conversation_members SET last_read_at = datetime('now') WHERE conversation_id = ? AND user_id = ?").run(convId, userId);
  broadcastToConversation(convId, { type: 'chat:read', conversationId: convId, userId, readAt: new Date().toISOString() }, userId);

  const rows = db
    .prepare(
      `SELECT m.*, pr.username as sender_username, pr.display_name as sender_display_name, pr.avatar_url as sender_avatar_url
       FROM messages m
       JOIN profiles pr ON pr.id = m.sender_id
       WHERE m.conversation_id = ?
         AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
         AND (? = '' OR lower(m.body) LIKE ?)
       ORDER BY m.created_at ASC
       LIMIT 200`,
    )
    .all(convId, q, `%${q}%`) as any[];

  res.json({ messages: hydrateMessages(rows) });
});

messagingRouter.post('/conversations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const userId = req.auth!.userId;
  const { body, messageType, replyToId, attachments } = req.body || {};

  const isMember = db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId);
  if (!isMember) {
    res.status(403).json({ error: 'Not a member of this conversation.' });
    return;
  }

  const conv = db.prepare('SELECT disappearing_seconds FROM conversations WHERE id = ?').get(convId) as
    | { disappearing_seconds: number }
    | undefined;
  const expiresExpr =
    conv && conv.disappearing_seconds > 0
      ? new Date(Date.now() + conv.disappearing_seconds * 1000).toISOString().replace('T', ' ').slice(0, 19)
      : null;

  const msgId = `msg_${crypto.randomUUID()}`;
  const cleanBody = String(body || '').slice(0, 4000);
  const cleanType = ['text', 'image', 'video', 'voice', 'document', 'gif', 'sticker', 'forward'].includes(messageType)
    ? messageType
    : 'text';

  db.prepare(
    `INSERT INTO messages (id, conversation_id, sender_id, reply_to_id, message_type, body, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(msgId, convId, userId, replyToId ? String(replyToId) : null, cleanType, cleanBody, expiresExpr);

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att?.fileUrl) continue;
      db.prepare(
        `INSERT INTO message_attachments (id, message_id, file_url, file_name, mime_type, size_bytes, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        msgId,
        String(att.fileUrl),
        String(att.fileName || ''),
        String(att.mimeType || ''),
        Number(att.sizeBytes || 0),
        Number(att.durationMs || 0),
      );
    }
  }

  db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(convId);
  db.prepare("UPDATE conversation_members SET last_read_at = datetime('now') WHERE conversation_id = ? AND user_id = ?").run(convId, userId);

  const row = db
    .prepare(
      `SELECT m.*, pr.username as sender_username, pr.display_name as sender_display_name, pr.avatar_url as sender_avatar_url
       FROM messages m JOIN profiles pr ON pr.id = m.sender_id WHERE m.id = ?`,
    )
    .get(msgId);
  const hydrated = hydrateMessages([row])[0];

  broadcastToConversation(convId, { type: 'chat:message', conversationId: convId, message: hydrated });

  const otherMembers = db
    .prepare('SELECT user_id, is_muted FROM conversation_members WHERE conversation_id = ? AND user_id <> ?')
    .all(convId, userId) as { user_id: string; is_muted: number }[];

  for (const m of otherMembers) {
    if (!m.is_muted) {
      const notifId = crypto.randomUUID();
      const preview = cleanType === 'voice' ? 'Sent a voice note' : cleanBody.slice(0, 80) || `Sent a ${cleanType}`;
      db.prepare(
        `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
         VALUES (?, ?, ?, 'message', ?, ?, ?)`,
      ).run(notifId, m.user_id, userId, convId, 'New message', `@${req.auth!.username}: ${preview}`);
      pushToUser(m.user_id, {
        type: 'notification:new',
        notification: { id: notifId, type: 'message', entityId: convId, title: 'New message', body: `@${req.auth!.username}: ${preview}` },
      });
    }
  }

  res.status(201).json({ message: hydrated });
});

messagingRouter.patch('/messages/:id', requireAuth, (req: AuthedRequest, res) => {
  const msgId = String(req.params.id);
  const existing = db.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?').get(msgId) as any;
  if (!existing || existing.sender_id !== req.auth!.userId) {
    res.status(403).json({ error: 'Cannot edit this message.' });
    return;
  }
  const body = String(req.body?.body || '').trim().slice(0, 4000);
  db.prepare("UPDATE messages SET body = ?, is_edited = 1, updated_at = datetime('now') WHERE id = ?").run(body, msgId);
  broadcastToConversation(existing.conversation_id, { type: 'chat:message_updated', messageId: msgId, body });
  res.json({ ok: true });
});

messagingRouter.delete('/messages/:id', requireAuth, (req: AuthedRequest, res) => {
  const msgId = String(req.params.id);
  const existing = db.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?').get(msgId) as any;
  if (!existing || existing.sender_id !== req.auth!.userId) {
    res.status(403).json({ error: 'Cannot delete this message.' });
    return;
  }
  db.prepare("UPDATE messages SET is_deleted = 1, body = '' WHERE id = ?").run(msgId);
  broadcastToConversation(existing.conversation_id, { type: 'chat:message_deleted', messageId: msgId });
  res.json({ ok: true });
});

messagingRouter.post('/messages/:id/react', requireAuth, (req: AuthedRequest, res) => {
  const msgId = String(req.params.id);
  const emoji = String(req.body?.emoji || '❤️').slice(0, 8);
  const existing = db
    .prepare('SELECT id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
    .get(msgId, req.auth!.userId, emoji) as any;

  if (existing) {
    db.prepare('DELETE FROM message_reactions WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO message_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)').run(
      crypto.randomUUID(),
      msgId,
      req.auth!.userId,
      emoji,
    );
  }
  const msg = db.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(msgId) as { conversation_id: string } | undefined;
  const reactions = db
    .prepare(
      `SELECT mr.emoji, mr.user_id, pr.username FROM message_reactions mr JOIN profiles pr ON pr.id = mr.user_id WHERE mr.message_id = ?`,
    )
    .all(msgId);
  if (msg) {
    broadcastToConversation(msg.conversation_id, { type: 'chat:reaction', messageId: msgId, reactions });
  }
  res.json({ reactions });
});

// CALL HISTORY
messagingRouter.get('/calls', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const rows = db
    .prepare(
      `SELECT c.*,
              caller.username as caller_username, caller.display_name as caller_display_name, caller.avatar_url as caller_avatar_url,
              callee.username as callee_username, callee.display_name as callee_display_name, callee.avatar_url as callee_avatar_url
       FROM calls c
       JOIN profiles caller ON caller.id = c.caller_id
       LEFT JOIN profiles callee ON callee.id = c.callee_id
       WHERE c.caller_id = ? OR c.callee_id = ?
       ORDER BY c.started_at DESC LIMIT 40`,
    )
    .all(userId, userId);
  res.json({ calls: rows });
});

// LIVE STREAMS
messagingRouter.get('/live', optionalAuth, (_req, res) => {
  const streams = db
    .prepare(
      `SELECT ls.*, pr.username as host_username, pr.display_name as host_display_name, pr.avatar_url as host_avatar_url, pr.is_verified as host_verified,
              (SELECT COUNT(*) FROM live_viewers lv WHERE lv.stream_id = ls.id) as viewers_count
       FROM live_streams ls JOIN profiles pr ON pr.id = ls.host_id
       ORDER BY ls.status = 'live' DESC, ls.started_at DESC
       LIMIT 20`,
    )
    .all();
  res.json({ streams });
});

messagingRouter.post('/live', requireAuth, (req: AuthedRequest, res) => {
  const { title, category, thumbnailUrl } = req.body || {};
  const cleanTitle = String(title || '').trim().slice(0, 140);
  if (!cleanTitle) {
    res.status(400).json({ error: 'Stream title is required.' });
    return;
  }
  const id = `live_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO live_streams (id, host_id, title, category, thumbnail_url, status) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    req.auth!.userId,
    cleanTitle,
    String(category || 'Creative'),
    String(thumbnailUrl || ''),
    'live',
  );

  // Notify followers
  const followers = db
    .prepare("SELECT follower_id FROM follows WHERE following_id = ? AND status = 'accepted'")
    .all(req.auth!.userId) as { follower_id: string }[];
  for (const f of followers) {
    const notifId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
       VALUES (?, ?, ?, 'live', ?, ?, ?)`,
    ).run(notifId, f.follower_id, req.auth!.userId, id, 'Live now', `@${req.auth!.username} started streaming: ${cleanTitle}`);
    pushToUser(f.follower_id, {
      type: 'notification:new',
      notification: { id: notifId, type: 'live', entityId: id, title: 'Live now', body: `@${req.auth!.username} is live` },
    });
  }

  res.status(201).json({ id });
});

messagingRouter.post('/live/:id/end', requireAuth, (req: AuthedRequest, res) => {
  const streamId = String(req.params.id);
  const stream = db.prepare('SELECT * FROM live_streams WHERE id = ?').get(streamId) as any;
  if (!stream || stream.host_id !== req.auth!.userId) {
    res.status(403).json({ error: 'Only host can end stream.' });
    return;
  }
  let savedReelId: string | null = null;
  if (req.body?.saveAsReel && req.body?.recordingUrl) {
    savedReelId = `reel_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO reels (id, author_id, video_url, poster_url, caption, sound_name)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      savedReelId,
      req.auth!.userId,
      String(req.body.recordingUrl),
      stream.thumbnail_url || '',
      `Live Replay: ${stream.title}`,
      'Live Stream Replay',
    );
  }
  db.prepare("UPDATE live_streams SET status = 'ended', ended_at = datetime('now'), saved_reel_id = ? WHERE id = ?").run(
    savedReelId,
    streamId,
  );
  broadcastToLiveRoom(streamId, { type: 'live:ended', streamId, savedReelId });
  res.json({ ok: true, savedReelId });
});

messagingRouter.get('/live/:id/chat', (req, res) => {
  const rows = db
    .prepare(
      `SELECT lcm.*, pr.username, pr.display_name, pr.avatar_url
       FROM live_chat_messages lcm JOIN profiles pr ON pr.id = lcm.user_id
       WHERE lcm.stream_id = ? ORDER BY lcm.created_at ASC LIMIT 100`,
    )
    .all(String(req.params.id));
  res.json({ messages: rows });
});

messagingRouter.post('/live/:id/chat', requireAuth, (req: AuthedRequest, res) => {
  const streamId = String(req.params.id);
  const body = String(req.body?.body || '').trim().slice(0, 300);
  if (!body) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO live_chat_messages (id, stream_id, user_id, body) VALUES (?, ?, ?, ?)').run(
    id,
    streamId,
    req.auth!.userId,
    body,
  );
  const profile = db.prepare('SELECT username, display_name, avatar_url FROM profiles WHERE id = ?').get(req.auth!.userId) as any;
  const payload = {
    id,
    stream_id: streamId,
    user_id: req.auth!.userId,
    username: profile.username,
    display_name: profile.display_name,
    avatar_url: profile.avatar_url,
    body,
    created_at: new Date().toISOString(),
  };
  broadcastToLiveRoom(streamId, { type: 'live:chat', streamId, message: payload });
  res.status(201).json({ message: payload });
});
