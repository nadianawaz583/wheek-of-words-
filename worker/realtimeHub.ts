import crypto from 'node:crypto';
import type { Env } from './types.ts';
import { ensureD1Schema } from './dbBootstrap.ts';
import { extractTokenFromHeaders, verifySessionToken, type RealtimePushCommand } from './auth.ts';

interface SocketMeta {
  userId?: string;
  username?: string;
  liveStreamId?: string;
}

export class RealtimeHub implements DurableObject {
  private env: Env;
  private sessions = new Map<WebSocket, SocketMeta>();
  private userSockets = new Map<string, Set<WebSocket>>();
  private liveRooms = new Map<string, Set<WebSocket>>();

  constructor(_state: DurableObjectState, env: Env) {
    this.env = env;
  }

  private getOnlineUserIds(): string[] {
    return Array.from(this.userSockets.keys());
  }

  private safeSend(ws: WebSocket, serialized: string) {
    try {
      ws.send(serialized);
    } catch {
      this.cleanupSocket(ws);
    }
  }

  private pushToUser(userId: string, payload: Record<string, unknown>) {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    const serialized = JSON.stringify(payload);
    for (const sock of Array.from(sockets)) {
      this.safeSend(sock, serialized);
    }
  }

  private async broadcastToConversation(conversationId: string, payload: Record<string, unknown>, excludeUserId?: string) {
    const members = await this.env.DB.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .bind(conversationId)
      .all<{ user_id: string }>();
    for (const m of members.results || []) {
      if (excludeUserId && m.user_id === excludeUserId) continue;
      this.pushToUser(m.user_id, payload);
    }
  }

  private broadcastToLiveRoom(streamId: string, payload: Record<string, unknown>) {
    const room = this.liveRooms.get(streamId);
    if (!room) return;
    const serialized = JSON.stringify(payload);
    for (const sock of Array.from(room)) {
      this.safeSend(sock, serialized);
    }
  }

  private broadcastPresence(userId: string, online: boolean) {
    const msg = JSON.stringify({
      type: 'presence:update',
      userId,
      online,
      lastSeenAt: new Date().toISOString(),
    });
    for (const sockets of this.userSockets.values()) {
      for (const sock of Array.from(sockets)) {
        this.safeSend(sock, msg);
      }
    }
  }

  private cleanupSocket(ws: WebSocket) {
    const meta = this.sessions.get(ws);
    this.sessions.delete(ws);
    if (!meta) return;

    if (meta.liveStreamId && this.liveRooms.has(meta.liveStreamId)) {
      const room = this.liveRooms.get(meta.liveStreamId)!;
      room.delete(ws);
      this.broadcastToLiveRoom(meta.liveStreamId, {
        type: 'live:viewers',
        streamId: meta.liveStreamId,
        viewerCount: room.size,
      });
      if (room.size === 0) {
        this.liveRooms.delete(meta.liveStreamId);
      }
    }

    if (meta.userId && this.userSockets.has(meta.userId)) {
      const set = this.userSockets.get(meta.userId)!;
      set.delete(ws);
      if (set.size === 0) {
        this.userSockets.delete(meta.userId);
        void this.env.DB.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?")
          .bind(meta.userId)
          .run()
          .catch(() => {});
        this.broadcastPresence(meta.userId, false);
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (this.env.DB) {
      await ensureD1Schema(this.env.DB);
    }
    const url = new URL(request.url);

    // Internal HTTP endpoint called only inside Worker (never exposed on public router)
    if (url.pathname === '/internal/online') {
      return Response.json({ onlineUsers: this.getOnlineUserIds() });
    }

    if (url.pathname === '/internal/push' && request.method === 'POST') {
      const cmd = (await request.json()) as RealtimePushCommand;
      if (cmd.kind === 'push_user') {
        this.pushToUser(cmd.userId, cmd.payload);
      } else if (cmd.kind === 'broadcast_conversation') {
        await this.broadcastToConversation(cmd.conversationId, cmd.payload, cmd.excludeUserId);
      } else if (cmd.kind === 'broadcast_live') {
        this.broadcastToLiveRoom(cmd.streamId, cmd.payload);
      }
      return Response.json({ ok: true });
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const meta: SocketMeta = {};
    this.sessions.set(server, meta);

    let token = url.searchParams.get('token');
    if (!token) {
      token = extractTokenFromHeaders(request.headers).token;
    }

    if (token) {
      const session = await verifySessionToken(this.env, token);
      if (session) {
        const profile = await this.env.DB.prepare('SELECT id, username, is_suspended FROM profiles WHERE id = ?')
          .bind(session.userId)
          .first<{ id: string; username: string; is_suspended: number }>();
        if (profile && !profile.is_suspended) {
          meta.userId = profile.id;
          meta.username = profile.username;
          if (!this.userSockets.has(profile.id)) {
            this.userSockets.set(profile.id, new Set());
          }
          this.userSockets.get(profile.id)!.add(server);
          await this.env.DB.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?")
            .bind(profile.id)
            .run()
            .catch(() => {});
          this.broadcastPresence(profile.id, true);
        }
      }
    }

    this.safeSend(
      server,
      JSON.stringify({ type: 'ws:connected', userId: meta.userId || null, onlineUsers: this.getOnlineUserIds() }),
    );

    server.addEventListener('message', (event) => {
      void (async () => {
        try {
          const raw = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data as ArrayBuffer);
          const data = JSON.parse(raw) as Record<string, any>;
          if (!data || typeof data.type !== 'string') return;

          switch (data.type) {
            case 'typing:start':
            case 'typing:stop': {
              if (!meta.userId || !data.conversationId) return;
              const convId = String(data.conversationId);
              const member = await this.env.DB.prepare(
                'SELECT 1 as ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
              )
                .bind(convId, meta.userId)
                .first();
              if (!member) return;
              await this.broadcastToConversation(
                convId,
                {
                  type: data.type,
                  conversationId: convId,
                  userId: meta.userId,
                  username: meta.username,
                },
                meta.userId,
              );
              break;
            }

            case 'live:join': {
              const streamId = String(data.streamId || '');
              if (!streamId) return;
              if (meta.liveStreamId && this.liveRooms.has(meta.liveStreamId)) {
                this.liveRooms.get(meta.liveStreamId)!.delete(server);
              }
              meta.liveStreamId = streamId;
              if (!this.liveRooms.has(streamId)) {
                this.liveRooms.set(streamId, new Set());
              }
              this.liveRooms.get(streamId)!.add(server);
              if (meta.userId) {
                await this.env.DB.prepare('INSERT OR IGNORE INTO live_viewers (id, stream_id, user_id) VALUES (?, ?, ?)')
                  .bind(crypto.randomUUID(), streamId, meta.userId)
                  .run();
              }
              const viewerCount = Math.max(this.liveRooms.get(streamId)!.size, 1);
              await this.env.DB.prepare('UPDATE live_streams SET peak_viewers = MAX(peak_viewers, ?) WHERE id = ?')
                .bind(viewerCount, streamId)
                .run();
              this.broadcastToLiveRoom(streamId, { type: 'live:viewers', streamId, viewerCount });
              break;
            }

            case 'live:leave': {
              const streamId = String(data.streamId || meta.liveStreamId || '');
              if (streamId && this.liveRooms.has(streamId)) {
                this.liveRooms.get(streamId)!.delete(server);
                const viewerCount = this.liveRooms.get(streamId)!.size;
                this.broadcastToLiveRoom(streamId, { type: 'live:viewers', streamId, viewerCount });
              }
              meta.liveStreamId = undefined;
              break;
            }

            case 'live:reaction': {
              const streamId = String(data.streamId || '');
              const emoji = String(data.emoji || '💜').slice(0, 8);
              if (!streamId) return;
              this.broadcastToLiveRoom(streamId, {
                type: 'live:reaction',
                streamId,
                emoji,
                userId: meta.userId || 'viewer',
                id: crypto.randomUUID(),
              });
              break;
            }

            case 'call:offer':
            case 'call:answer':
            case 'call:ice':
            case 'call:reject':
            case 'call:hangup': {
              if (!meta.userId || !data.targetUserId) return;
              const targetUserId = String(data.targetUserId);
              const callerProfile = await this.env.DB.prepare(
                'SELECT id, username, display_name, avatar_url FROM profiles WHERE id = ?',
              )
                .bind(meta.userId)
                .first<Record<string, unknown>>();

              if (data.type === 'call:offer' && data.callId) {
                await this.env.DB.prepare(
                  `INSERT OR IGNORE INTO calls (id, conversation_id, caller_id, callee_id, call_type, status)
                   VALUES (?, ?, ?, ?, ?, 'ringing')`,
                )
                  .bind(
                    String(data.callId),
                    data.conversationId ? String(data.conversationId) : null,
                    meta.userId,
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
                    meta.userId,
                    String(data.callId),
                    'Incoming call',
                    `${callerProfile?.display_name || meta.username} started a ${data.callType === 'video' ? 'video' : 'voice'} call`,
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

              this.pushToUser(targetUserId, {
                ...data,
                fromUserId: meta.userId,
                caller: callerProfile,
              });
              break;
            }
          }
        } catch {
          // Ignore malformed frames
        }
      })();
    });

    server.addEventListener('close', () => {
      this.cleanupSocket(server);
    });

    server.addEventListener('error', () => {
      this.cleanupSocket(server);
    });

    return new Response(null, { status: 101, webSocket: client });
  }
}
