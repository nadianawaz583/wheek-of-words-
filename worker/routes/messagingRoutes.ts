import crypto from 'node:crypto';
import type { Env, WorkerRouter } from '../env.ts';
import { json, readJson } from '../env.ts';
import { withAuth, withOptionalAuth } from '../auth.ts';
import { broadcastToConversation, broadcastToLiveRoom, getOnlineUserIds, pushToUser } from '../realtimeHub.ts';

async function formatConversation(env: Env, convId: string, viewerId: string) {
  const conv = await env.DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(convId).first<any>();
  if (!conv) return null;

  const myMember = await env.DB.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, viewerId)
    .first<any>();
  if (!myMember) return null;

  const [membersRes, onlineUserIds, lastMessage, unreadRow] = await Promise.all([
    env.DB.prepare(
      `SELECT cm.role, cm.last_read_at, pr.id, pr.username, pr.display_name, pr.avatar_url, pr.is_verified, pr.last_seen_at,
              us.show_online_status, us.show_last_seen
       FROM conversation_members cm
       JOIN profiles pr ON pr.id = cm.user_id
       LEFT JOIN user_settings us ON us.user_id = pr.id
       WHERE cm.conversation_id = ?`,
    )
      .bind(convId)
      .all<any>(),
    getOnlineUserIds(env),
    env.DB.prepare(
      `SELECT m.*, pr.username as sender_username
       FROM messages m JOIN profiles pr ON pr.id = m.sender_id
       WHERE m.conversation_id = ? AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
       ORDER BY m.created_at DESC LIMIT 1`,
    )
      .bind(convId)
      .first<any>(),
    env.DB.prepare(
      `SELECT COUNT(*) as c FROM messages
       WHERE conversation_id = ? AND sender_id <> ? AND created_at > ? AND is_deleted = 0`,
    )
      .bind(convId, viewerId, myMember.last_read_at || '1970-01-01')
      .first<{ c: number }>(),
  ]);

  const onlineIds = new Set(onlineUserIds);
  const mappedMembers = membersRes.results.map((m) => ({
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
    unreadCount: unreadRow?.c || 0,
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
      const [attachmentsRes, reactionsRes, replyTo] = await Promise.all([
        env.DB.prepare('SELECT * FROM message_attachments WHERE message_id = ?').bind(m.id).all(),
        env.DB.prepare(
          `SELECT mr.emoji, mr.user_id, pr.username
           FROM message_reactions mr JOIN profiles pr ON pr.id = mr.user_id
           WHERE mr.message_id = ?`,
        )
          .bind(m.id)
          .all(),
        m.reply_to_id
          ? env.DB.prepare(
              `SELECT m2.id, m2.body, m2.message_type, pr.username as sender_username
               FROM messages m2 JOIN profiles pr ON pr.id = m2.sender_id WHERE m2.id = ?`,
            )
              .bind(m.reply_to_id)
              .first<any>()
          : Promise.resolve(null),
      ]);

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
        attachments: attachmentsRes.results,
        reactions: reactionsRes.results,
      };
    }),
  );
}

export function registerMessagingRoutes(router: WorkerRouter) {
  router.get(
    '/api/conversations',
    withAuth(async (rc) => {
      const userId = rc.auth!.userId;
      const { results: rows } = await rc.env.DB.prepare(
        `SELECT c.id FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE cm.user_id = ?
         ORDER BY cm.is_pinned DESC, c.updated_at DESC`,
      )
        .bind(userId)
        .all<{ id: string }>();

      const formatted = await Promise.all(rows.map((r) => formatConversation(rc.env, r.id, userId)));
      return json({ conversations: formatted.filter(Boolean) });
    }),
  );

  router.post(
    '/api/conversations/direct',
    withAuth(async (rc) => {
      const body = await readJson(rc.request);
      const peerId = String(body?.peerId || '');
      const userId = rc.auth!.userId;
      if (!peerId || peerId === userId) {
        return json({ error: 'Select another user to message.' }, 400);
      }
      const peer = await rc.env.DB.prepare('SELECT id, is_private FROM profiles WHERE id = ?').bind(peerId).first<any>();
      if (!peer) {
        return json({ error: 'User not found.' }, 404);
      }

      const existing = await rc.env.DB.prepare(
        `SELECT c.id FROM conversations c
         JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
         JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
         WHERE c.is_group = 0 LIMIT 1`,
      )
        .bind(userId, peerId)
        .first<{ id: string }>();

      if (existing) {
        return json({ conversation: await formatConversation(rc.env, existing.id, userId) });
      }

      const convId = `conv_${crypto.randomUUID()}`;
      const peerFollowsBack = await rc.env.DB.prepare(
        "SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? AND status = 'accepted'",
      )
        .bind(peerId, userId)
        .first();
      const isRequestForPeer = peer.is_private && !peerFollowsBack ? 1 : 0;

      await rc.env.DB.batch([
        rc.env.DB.prepare('INSERT INTO conversations (id, is_group, created_by) VALUES (?, 0, ?)').bind(convId, userId),
        rc.env.DB.prepare(
          'INSERT INTO conversation_members (id, conversation_id, user_id, role, is_request) VALUES (?, ?, ?, ?, 0)',
        ).bind(crypto.randomUUID(), convId, userId, 'admin'),
        rc.env.DB.prepare(
          'INSERT INTO conversation_members (id, conversation_id, user_id, role, is_request) VALUES (?, ?, ?, ?, ?)',
        ).bind(crypto.randomUUID(), convId, peerId, 'admin', isRequestForPeer),
      ]);

      return json({ conversation: await formatConversation(rc.env, convId, userId) }, 201);
    }),
  );

  router.post(
    '/api/conversations/group',
    withAuth(async (rc) => {
      const { title, avatarUrl, memberIds } = await readJson(rc.request);
      const cleanTitle = String(title || '').trim().slice(0, 80);
      const members = Array.isArray(memberIds) ? Array.from(new Set(memberIds.map(String))) : [];
      if (!cleanTitle) {
        return json({ error: 'Group title is required.' }, 400);
      }

      const convId = `conv_${crypto.randomUUID()}`;
      await rc.env.DB.batch([
        rc.env.DB.prepare('INSERT INTO conversations (id, is_group, title, avatar_url, created_by) VALUES (?, 1, ?, ?, ?)')
          .bind(convId, cleanTitle, String(avatarUrl || ''), rc.auth!.userId),
        rc.env.DB.prepare('INSERT INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, ?)')
          .bind(crypto.randomUUID(), convId, rc.auth!.userId, 'admin'),
      ]);

      for (const mId of members) {
        if (mId === rc.auth!.userId) continue;
        await rc.env.DB.prepare(
          'INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, ?)',
        )
          .bind(crypto.randomUUID(), convId, mId, 'member')
          .run();
        await rc.env.DB.prepare(
          `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
           VALUES (?, ?, ?, 'group_invite', ?, ?, ?)`,
        )
          .bind(crypto.randomUUID(), mId, rc.auth!.userId, convId, 'Added to group', `@${rc.auth!.username} added you to ${cleanTitle}`)
          .run();
      }

      return json({ conversation: await formatConversation(rc.env, convId, rc.auth!.userId) }, 201);
    }),
  );

  router.post(
    '/api/conversations/:id/settings',
    withAuth(async (rc) => {
      const convId = String(rc.params.id);
      const userId = rc.auth!.userId;
      const { isPinned, isArchived, isMuted, acceptRequest, disappearingSeconds } = await readJson(rc.request);

      await rc.env.DB.prepare(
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
          userId,
        )
        .run();

      if (typeof disappearingSeconds === 'number') {
        await rc.env.DB.prepare('UPDATE conversations SET disappearing_seconds = ? WHERE id = ?')
          .bind(Math.max(0, disappearingSeconds), convId)
          .run();
      }

      return json({ conversation: await formatConversation(rc.env, convId, userId) });
    }),
  );

  router.post(
    '/api/conversations/:id/members',
    withAuth(async (rc) => {
      const convId = String(rc.params.id);
      const { userId: targetId, action } = await readJson(rc.request);
      const actorMember = await rc.env.DB.prepare(
        'SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
      )
        .bind(convId, rc.auth!.userId)
        .first<{ role: string }>();

      if (!actorMember || actorMember.role !== 'admin') {
        return json({ error: 'Only group admins can manage members.' }, 403);
      }
      if (action === 'remove') {
        await rc.env.DB.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
          .bind(convId, String(targetId))
          .run();
      } else if (action === 'promote') {
        await rc.env.DB.prepare("UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?")
          .bind(convId, String(targetId))
          .run();
      } else {
        await rc.env.DB.prepare(
          "INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, role) VALUES (?, ?, ?, 'member')",
        )
          .bind(crypto.randomUUID(), convId, String(targetId))
          .run();
      }

      return json({ conversation: await formatConversation(rc.env, convId, rc.auth!.userId) });
    }),
  );

  router.get(
    '/api/conversations/:id/messages',
    withAuth(async (rc) => {
      const convId = String(rc.params.id);
      const q = String(rc.url.searchParams.get('q') || '').trim().toLowerCase();
      const userId = rc.auth!.userId;

      const isMember = await rc.env.DB.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
        .bind(convId, userId)
        .first();
      if (!isMember) {
        return json({ error: 'Not a member of this conversation.' }, 403);
      }

      await rc.env.DB.prepare(
        "UPDATE conversation_members SET last_read_at = datetime('now') WHERE conversation_id = ? AND user_id = ?",
      )
        .bind(convId, userId)
        .run();

      rc.ctx.waitUntil(
        broadcastToConversation(
          rc.env,
          convId,
          { type: 'chat:read', conversationId: convId, userId, readAt: new Date().toISOString() },
          userId,
        ),
      );

      const { results: rows } = await rc.env.DB.prepare(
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
        .all();

      return json({ messages: await hydrateMessages(rc.env, rows) });
    }),
  );

  router.post(
    '/api/conversations/:id/messages',
    withAuth(async (rc) => {
      const convId = String(rc.params.id);
      const userId = rc.auth!.userId;
      const { body, messageType, replyToId, attachments } = await readJson(rc.request);

      const isMember = await rc.env.DB.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
        .bind(convId, userId)
        .first();
      if (!isMember) {
        return json({ error: 'Not a member of this conversation.' }, 403);
      }

      const conv = await rc.env.DB.prepare('SELECT disappearing_seconds FROM conversations WHERE id = ?')
        .bind(convId)
        .first<{ disappearing_seconds: number }>();
      const expiresExpr =
        conv && conv.disappearing_seconds > 0
          ? new Date(Date.now() + conv.disappearing_seconds * 1000).toISOString().replace('T', ' ').slice(0, 19)
          : null;

      const msgId = `msg_${crypto.randomUUID()}`;
      const cleanBody = String(body || '').slice(0, 4000);
      const cleanType = ['text', 'image', 'video', 'voice', 'document', 'gif', 'sticker', 'forward'].includes(messageType)
        ? messageType
        : 'text';

      await rc.env.DB.prepare(
        `INSERT INTO messages (id, conversation_id, sender_id, reply_to_id, message_type, body, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(msgId, convId, userId, replyToId ? String(replyToId) : null, cleanType, cleanBody, expiresExpr)
        .run();

      if (Array.isArray(attachments)) {
        for (const att of attachments) {
          if (!att?.fileUrl) continue;
          await rc.env.DB.prepare(
            `INSERT INTO message_attachments (id, message_id, file_url, file_name, mime_type, size_bytes, duration_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              crypto.randomUUID(),
              msgId,
              String(att.fileUrl),
              String(att.fileName || ''),
              String(att.mimeType || ''),
              Number(att.sizeBytes || 0),
              Number(att.durationMs || 0),
            )
            .run();
        }
      }

      await rc.env.DB.batch([
        rc.env.DB.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").bind(convId),
        rc.env.DB.prepare(
          "UPDATE conversation_members SET last_read_at = datetime('now') WHERE conversation_id = ? AND user_id = ?",
        ).bind(convId, userId),
      ]);

      const row = await rc.env.DB.prepare(
        `SELECT m.*, pr.username as sender_username, pr.display_name as sender_display_name, pr.avatar_url as sender_avatar_url
         FROM messages m JOIN profiles pr ON pr.id = m.sender_id WHERE m.id = ?`,
      )
        .bind(msgId)
        .first();
      const hydrated = (await hydrateMessages(rc.env, [row]))[0];

      rc.ctx.waitUntil(broadcastToConversation(rc.env, convId, { type: 'chat:message', conversationId: convId, message: hydrated }));

      const { results: otherMembers } = await rc.env.DB.prepare(
        'SELECT user_id, is_muted FROM conversation_members WHERE conversation_id = ? AND user_id <> ?',
      )
        .bind(convId, userId)
        .all<{ user_id: string; is_muted: number }>();

      for (const m of otherMembers) {
        if (!m.is_muted) {
          const notifId = crypto.randomUUID();
          const preview = cleanType === 'voice' ? 'Sent a voice note' : cleanBody.slice(0, 80) || `Sent a ${cleanType}`;
          await rc.env.DB.prepare(
            `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
             VALUES (?, ?, ?, 'message', ?, ?, ?)`,
          )
            .bind(notifId, m.user_id, userId, convId, 'New message', `@${rc.auth!.username}: ${preview}`)
            .run();
          rc.ctx.waitUntil(
            pushToUser(rc.env, m.user_id, {
              type: 'notification:new',
              notification: {
                id: notifId,
                type: 'message',
                entityId: convId,
                title: 'New message',
                body: `@${rc.auth!.username}: ${preview}`,
              },
            }),
          );
        }
      }

      return json({ message: hydrated }, 201);
    }),
  );

  router.patch(
    '/api/messages/:id',
    withAuth(async (rc) => {
      const msgId = String(rc.params.id);
      const existing = await rc.env.DB.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?')
        .bind(msgId)
        .first<any>();
      if (!existing || existing.sender_id !== rc.auth!.userId) {
        return json({ error: 'Cannot edit this message.' }, 403);
      }
      const reqBody = await readJson(rc.request);
      const body = String(reqBody?.body || '').trim().slice(0, 4000);
      await rc.env.DB.prepare("UPDATE messages SET body = ?, is_edited = 1, updated_at = datetime('now') WHERE id = ?")
        .bind(body, msgId)
        .run();
      rc.ctx.waitUntil(
        broadcastToConversation(rc.env, existing.conversation_id, { type: 'chat:message_updated', messageId: msgId, body }),
      );
      return json({ ok: true });
    }),
  );

  router.delete(
    '/api/messages/:id',
    withAuth(async (rc) => {
      const msgId = String(rc.params.id);
      const existing = await rc.env.DB.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?')
        .bind(msgId)
        .first<any>();
      if (!existing || existing.sender_id !== rc.auth!.userId) {
        return json({ error: 'Cannot delete this message.' }, 403);
      }
      await rc.env.DB.prepare("UPDATE messages SET is_deleted = 1, body = '' WHERE id = ?").bind(msgId).run();
      rc.ctx.waitUntil(
        broadcastToConversation(rc.env, existing.conversation_id, { type: 'chat:message_deleted', messageId: msgId }),
      );
      return json({ ok: true });
    }),
  );

  router.post(
    '/api/messages/:id/react',
    withAuth(async (rc) => {
      const msgId = String(rc.params.id);
      const reqBody = await readJson(rc.request);
      const emoji = String(reqBody?.emoji || '❤️').slice(0, 8);
      const existing = await rc.env.DB.prepare(
        'SELECT id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
      )
        .bind(msgId, rc.auth!.userId, emoji)
        .first<any>();

      if (existing) {
        await rc.env.DB.prepare('DELETE FROM message_reactions WHERE id = ?').bind(existing.id).run();
      } else {
        await rc.env.DB.prepare('INSERT INTO message_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)')
          .bind(crypto.randomUUID(), msgId, rc.auth!.userId, emoji)
          .run();
      }

      const [msg, reactionsRes] = await Promise.all([
        rc.env.DB.prepare('SELECT conversation_id FROM messages WHERE id = ?')
          .bind(msgId)
          .first<{ conversation_id: string }>(),
        rc.env.DB.prepare(
          `SELECT mr.emoji, mr.user_id, pr.username FROM message_reactions mr JOIN profiles pr ON pr.id = mr.user_id WHERE mr.message_id = ?`,
        )
          .bind(msgId)
          .all(),
      ]);

      if (msg) {
        rc.ctx.waitUntil(
          broadcastToConversation(rc.env, msg.conversation_id, {
            type: 'chat:reaction',
            messageId: msgId,
            reactions: reactionsRes.results,
          }),
        );
      }
      return json({ reactions: reactionsRes.results });
    }),
  );

  router.get(
    '/api/calls',
    withAuth(async (rc) => {
      const userId = rc.auth!.userId;
      const { results: calls } = await rc.env.DB.prepare(
        `SELECT c.*,
                caller.username as caller_username, caller.display_name as caller_display_name, caller.avatar_url as caller_avatar_url,
                callee.username as callee_username, callee.display_name as callee_display_name, callee.avatar_url as callee_avatar_url
         FROM calls c
         JOIN profiles caller ON caller.id = c.caller_id
         LEFT JOIN profiles callee ON callee.id = c.callee_id
         WHERE c.caller_id = ? OR c.callee_id = ?
         ORDER BY c.started_at DESC LIMIT 40`,
      )
        .bind(userId, userId)
        .all();
      return json({ calls });
    }),
  );

  router.get(
    '/api/live',
    withOptionalAuth(async (rc) => {
      const { results: streams } = await rc.env.DB.prepare(
        `SELECT ls.*, pr.username as host_username, pr.display_name as host_display_name, pr.avatar_url as host_avatar_url, pr.is_verified as host_verified,
                (SELECT COUNT(*) FROM live_viewers lv WHERE lv.stream_id = ls.id) as viewers_count
         FROM live_streams ls JOIN profiles pr ON pr.id = ls.host_id
         ORDER BY ls.status = 'live' DESC, ls.started_at DESC
         LIMIT 20`,
      ).all();
      return json({ streams });
    }),
  );

  router.post(
    '/api/live',
    withAuth(async (rc) => {
      const { title, category, thumbnailUrl } = await readJson(rc.request);
      const cleanTitle = String(title || '').trim().slice(0, 140);
      if (!cleanTitle) {
        return json({ error: 'Stream title is required.' }, 400);
      }
      const id = `live_${crypto.randomUUID()}`;
      await rc.env.DB.prepare(
        'INSERT INTO live_streams (id, host_id, title, category, thumbnail_url, status) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(id, rc.auth!.userId, cleanTitle, String(category || 'Creative'), String(thumbnailUrl || ''), 'live')
        .run();

      const { results: followers } = await rc.env.DB.prepare(
        "SELECT follower_id FROM follows WHERE following_id = ? AND status = 'accepted'",
      )
        .bind(rc.auth!.userId)
        .all<{ follower_id: string }>();

      for (const f of followers) {
        const notifId = crypto.randomUUID();
        await rc.env.DB.prepare(
          `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
           VALUES (?, ?, ?, 'live', ?, ?, ?)`,
        )
          .bind(notifId, f.follower_id, rc.auth!.userId, id, 'Live now', `@${rc.auth!.username} started streaming: ${cleanTitle}`)
          .run();
        rc.ctx.waitUntil(
          pushToUser(rc.env, f.follower_id, {
            type: 'notification:new',
            notification: { id: notifId, type: 'live', entityId: id, title: 'Live now', body: `@${rc.auth!.username} is live` },
          }),
        );
      }

      return json({ id }, 201);
    }),
  );

  router.post(
    '/api/live/:id/end',
    withAuth(async (rc) => {
      const streamId = String(rc.params.id);
      const stream = await rc.env.DB.prepare('SELECT * FROM live_streams WHERE id = ?').bind(streamId).first<any>();
      if (!stream || stream.host_id !== rc.auth!.userId) {
        return json({ error: 'Only host can end stream.' }, 403);
      }
      const body = await readJson(rc.request);
      let savedReelId: string | null = null;
      if (body?.saveAsReel && body?.recordingUrl) {
        savedReelId = `reel_${crypto.randomUUID()}`;
        await rc.env.DB.prepare(
          `INSERT INTO reels (id, author_id, video_url, poster_url, caption, sound_name)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            savedReelId,
            rc.auth!.userId,
            String(body.recordingUrl),
            stream.thumbnail_url || '',
            `Live Replay: ${stream.title}`,
            'Live Stream Replay',
          )
          .run();
      }
      await rc.env.DB.prepare(
        "UPDATE live_streams SET status = 'ended', ended_at = datetime('now'), saved_reel_id = ? WHERE id = ?",
      )
        .bind(savedReelId, streamId)
        .run();
      rc.ctx.waitUntil(broadcastToLiveRoom(rc.env, streamId, { type: 'live:ended', streamId, savedReelId }));
      return json({ ok: true, savedReelId });
    }),
  );

  router.get('/api/live/:id/chat', async (rc) => {
    const { results: messages } = await rc.env.DB.prepare(
      `SELECT lcm.*, pr.username, pr.display_name, pr.avatar_url
       FROM live_chat_messages lcm JOIN profiles pr ON pr.id = lcm.user_id
       WHERE lcm.stream_id = ? ORDER BY lcm.created_at ASC LIMIT 100`,
    )
      .bind(String(rc.params.id))
      .all();
    return json({ messages });
  });

  router.post(
    '/api/live/:id/chat',
    withAuth(async (rc) => {
      const streamId = String(rc.params.id);
      const reqBody = await readJson(rc.request);
      const body = String(reqBody?.body || '').trim().slice(0, 300);
      if (!body) {
        return json({ error: 'Message cannot be empty.' }, 400);
      }
      const id = crypto.randomUUID();
      await rc.env.DB.prepare('INSERT INTO live_chat_messages (id, stream_id, user_id, body) VALUES (?, ?, ?, ?)')
        .bind(id, streamId, rc.auth!.userId, body)
        .run();
      const profile = await rc.env.DB.prepare('SELECT username, display_name, avatar_url FROM profiles WHERE id = ?')
        .bind(rc.auth!.userId)
        .first<any>();
      const payload = {
        id,
        stream_id: streamId,
        user_id: rc.auth!.userId,
        username: profile.username,
        display_name: profile.display_name,
        avatar_url: profile.avatar_url,
        body,
        created_at: new Date().toISOString(),
      };
      rc.ctx.waitUntil(broadcastToLiveRoom(rc.env, streamId, { type: 'live:chat', streamId, message: payload }));
      return json({ message: payload }, 201);
    }),
  );
}
