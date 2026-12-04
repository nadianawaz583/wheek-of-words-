import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env.ts';

interface SocketAttachment {
  userId: string | null;
  username: string | null;
  liveStreamId: string | null;
}

function getHubStub(env: Env): DurableObjectStub {
  const id = env.REALTIME_HUB.idFromName('global-hub');
  return env.REALTIME_HUB.get(id);
}

export async function getOnlineUserIds(env: Env): Promise<string[]> {
  try {
    const res = await getHubStub(env).fetch('https://hub.internal/internal/online');
    const data = (await res.json()) as { onlineUsers?: string[] };
    return Array.isArray(data.onlineUsers) ? data.onlineUsers : [];
  } catch {
    return [];
  }
}

export async function pushToUser(env: Env, userId: string, payload: Record<string, unknown>): Promise<void> {
  try {
    await getHubStub(env).fetch('https://hub.internal/internal/push-user', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, payload }),
    });
  } catch {
    // Best-effort realtime notification
  }
}

export async function broadcastToConversation(
  env: Env,
  conversationId: string,
  payload: Record<string, unknown>,
  excludeUserId?: string,
): Promise<void> {
  try {
    await getHubStub(env).fetch('https://hub.internal/internal/broadcast-conversation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId, payload, excludeUserId }),
    });
  } catch {
    // Best-effort realtime broadcast
  }
}

export async function broadcastToLiveRoom(env: Env, streamId: string, payload: Record<string, unknown>): Promise<void> {
  try {
    await getHubStub(env).fetch('https://hub.internal/internal/broadcast-live', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streamId, payload }),
    });
  } catch {
    // Best-effort realtime broadcast
  }
}

export class RealtimeHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private getAttachment(ws: WebSocket): SocketAttachment {
    const raw = ws.deserializeAttachment() as SocketAttachment | null;
    return raw || { userId: null, username: null, liveStreamId: null };
  }

  private setAttachment(ws: WebSocket, att: SocketAttachment) {
    ws.serializeAttachment(att);
  }

  private getOnlineIds(): string[] {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att.userId) ids.add(att.userId);
    }
    return Array.from(ids);
  }

  private sendToUserSockets(userId: string, payload: Record<string, unknown>) {
    const serialized = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att.userId === userId) {
        try {
          ws.send(serialized);
        } catch {
          // Socket already closed
        }
      }
    }
  }

  private sendToLiveRoomSockets(streamId: string, payload: Record<string, unknown>) {
    const serialized = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att.liveStreamId === streamId) {
        try {
          ws.send(serialized);
        } catch {
          // Socket already closed
        }
      }
    }
  }

  private countLiveRoom(streamId: string): number {
    let count = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (this.getAttachment(ws).liveStreamId === streamId) count++;
    }
    return count;
  }

  private broadcastPresence(userId: string, online: boolean) {
    const msg = JSON.stringify({
      type: 'presence:update',
      userId,
      online,
      lastSeenAt: new Date().toISOString(),
    });
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att.userId) {
        try {
          ws.send(msg);
        } catch {
          // Ignore closed socket
        }
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/internal/online') {
      return Response.json({ onlineUsers: this.getOnlineIds() });
    }

    if (url.pathname === '/internal/push-user' && request.method === 'POST') {
      const { userId, payload } = (await request.json()) as { userId: string; payload: Record<string, unknown> };
      this.sendToUserSockets(userId, payload);
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/broadcast-conversation' && request.method === 'POST') {
      const { conversationId, payload, excludeUserId } = (await request.json()) as {
        conversationId: string;
        payload: Record<string, unknown>;
        excludeUserId?: string;
      };
      const { results } = await this.env.DB.prepare(
        'SELECT user_id FROM conversation_members WHERE conversation_id = ?',
      )
        .bind(conversationId)
        .all<{ user_id: string }>();
      for (const m of results) {
        if (excludeUserId && m.user_id === excludeUserId) continue;
        this.sendToUserSockets(m.user_id, payload);
      }
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/broadcast-live' && request.method === 'POST') {
      const { streamId, payload } = (await request.json()) as { streamId: string; payload: Record<string, unknown> };
      this.sendToLiveRoomSockets(streamId, payload);
      return Response.json({ ok: true });
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }

    const userId = request.headers.get('X-User-Id') || null;
    const username = request.headers.get('X-Username') || null;

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    this.setAttachment(server, { userId, username, liveStreamId: null });

    if (userId) {
      await this.env.DB.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?")
        .bind(userId)
        .run();
      this.broadcastPresence(userId, true);
    }

    server.send(
      JSON.stringify({
        type: 'ws:connected',
        userId,
        onlineUsers: this.getOnlineIds(),
      }),
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string') return;
    try {
      const data = JSON.parse(raw) as Record<string, any>;
      if (!data || typeof data.type !== 'string') return;
      const att = this.getAttachment(ws);

      switch (data.type) {
        case 'typing:start':
        case 'typing:stop': {
          if (!att.userId || !data.conversationId) return;
          const convId = String(data.conversationId);
          const member = await this.env.DB.prepare(
            'SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
          )
            .bind(convId, att.userId)
            .first();
          if (!member) return;
          const { results } = await this.env.DB.prepare(
            'SELECT user_id FROM conversation_members WHERE conversation_id = ?',
          )
            .bind(convId)
            .all<{ user_id: string }>();
          const payload = {
            type: data.type,
            conversationId: convId,
            userId: att.userId,
            username: att.username,
          };
          for (const m of results) {
            if (m.user_id !== att.userId) {
              this.sendToUserSockets(m.user_id, payload);
            }
          }
          break;
        }

        case 'live:join': {
          const streamId = String(data.streamId || '');
          if (!streamId) return;
          const prevStream = att.liveStreamId;
          att.liveStreamId = streamId;
          this.setAttachment(ws, att);

          if (prevStream && prevStream !== streamId) {
            this.sendToLiveRoomSockets(prevStream, {
              type: 'live:viewers',
              streamId: prevStream,
              viewerCount: this.countLiveRoom(prevStream),
            });
          }

          if (att.userId) {
            await this.env.DB.prepare('INSERT OR IGNORE INTO live_viewers (id, stream_id, user_id) VALUES (?, ?, ?)')
              .bind(crypto.randomUUID(), streamId, att.userId)
              .run();
          }

          const viewerCount = Math.max(this.countLiveRoom(streamId), 1);
          await this.env.DB.prepare('UPDATE live_streams SET peak_viewers = MAX(peak_viewers, ?) WHERE id = ?')
            .bind(viewerCount, streamId)
            .run();
          this.sendToLiveRoomSockets(streamId, { type: 'live:viewers', streamId, viewerCount });
          break;
        }

        case 'live:leave': {
          const streamId = String(data.streamId || att.liveStreamId || '');
          att.liveStreamId = null;
          this.setAttachment(ws, att);
          if (streamId) {
            this.sendToLiveRoomSockets(streamId, {
              type: 'live:viewers',
              streamId,
              viewerCount: this.countLiveRoom(streamId),
            });
          }
          break;
        }

        case 'live:reaction': {
          const streamId = String(data.streamId || '');
          const emoji = String(data.emoji || '💜').slice(0, 8);
          if (!streamId) return;
          this.sendToLiveRoomSockets(streamId, {
            type: 'live:reaction',
            streamId,
            emoji,
            userId: att.userId || 'viewer',
            id: crypto.randomUUID(),
          });
          break;
        }

        case 'call:offer':
        case 'call:answer':
        case 'call:ice':
        case 'call:reject':
        case 'call:hangup': {
          if (!att.userId || !data.targetUserId) return;
          const targetUserId = String(data.targetUserId);
          const callerProfile = await this.env.DB.prepare(
            'SELECT id, username, display_name, avatar_url FROM profiles WHERE id = ?',
          )
            .bind(att.userId)
            .first<Record<string, unknown>>();

          if (data.type === 'call:offer' && data.callId) {
            await this.env.DB.prepare(
              `INSERT OR IGNORE INTO calls (id, conversation_id, caller_id, callee_id, call_type, status)
               VALUES (?, ?, ?, ?, ?, 'ringing')`,
            )
              .bind(
                String(data.callId),
                data.conversationId ? String(data.conversationId) : null,
                att.userId,
                targetUserId,
                data.callType === 'video' ? 'video' : 'audio',
              )
              .run();

            await this.env.DB.prepare(
              `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
               VALUES (?, ?, ?, 'call', ?, ?, ?)`,
            )
              .bind(
                crypto.randomUUID(),
                targetUserId,
                att.userId,
                String(data.callId),
                'Incoming call',
                `${callerProfile?.display_name || att.username} started a ${data.callType === 'video' ? 'video' : 'voice'} call`,
              )
              .run();
          }

          if (data.type === 'call:answer' && data.callId) {
            await this.env.DB.prepare("UPDATE calls SET status = 'active' WHERE id = ?")
              .bind(String(data.callId))
              .run();
          }
          if (data.type === 'call:reject' && data.callId) {
            await this.env.DB.prepare("UPDATE calls SET status = 'rejected', ended_at = datetime('now') WHERE id = ?")
              .bind(String(data.callId))
              .run();
          }
          if (data.type === 'call:hangup' && data.callId) {
            await this.env.DB.prepare(
              `UPDATE calls
               SET status = CASE WHEN status = 'ringing' THEN 'missed' ELSE 'ended' END,
                   ended_at = datetime('now'),
                   duration_seconds = COALESCE(?, duration_seconds)
               WHERE id = ?`,
            )
              .bind(typeof data.durationSeconds === 'number' ? data.durationSeconds : 0, String(data.callId))
              .run();
          }

          this.sendToUserSockets(targetUserId, {
            ...data,
            fromUserId: att.userId,
            caller: callerProfile,
          });
          break;
        }
      }
    } catch {
      // Ignore malformed frames
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const att = this.getAttachment(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }

    if (att.liveStreamId) {
      const remaining = Math.max(this.countLiveRoom(att.liveStreamId) - 1, 0);
      this.sendToLiveRoomSockets(att.liveStreamId, {
        type: 'live:viewers',
        streamId: att.liveStreamId,
        viewerCount: remaining,
      });
    }

    if (att.userId) {
      const stillOnline = this.ctx.getWebSockets().some((sock) => {
        if (sock === ws) return false;
        return this.getAttachment(sock).userId === att.userId;
      });
      if (!stillOnline) {
        await this.env.DB.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?")
          .bind(att.userId)
          .run();
        this.broadcastPresence(att.userId, false);
      }
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1011, 'Socket error');
  }
}
