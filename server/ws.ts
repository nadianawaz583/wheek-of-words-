import type { Server as HttpServer } from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { db } from './db.ts';
import { SESSION_COOKIE_NAME, verifySessionToken } from './auth.ts';

interface AuthedSocket extends WebSocket {
  userId?: string;
  username?: string;
  liveStreamId?: string;
  isAlive?: boolean;
}

const userSockets = new Map<string, Set<AuthedSocket>>();
const liveRooms = new Map<string, Set<AuthedSocket>>();

export function getOnlineUserIds(): string[] {
  return Array.from(userSockets.keys());
}

export function pushToUser(userId: string, payload: Record<string, unknown>) {
  const sockets = userSockets.get(userId);
  if (!sockets) return;
  const serialized = JSON.stringify(payload);
  for (const sock of sockets) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

export function broadcastToConversation(conversationId: string, payload: Record<string, unknown>, excludeUserId?: string) {
  const members = db
    .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
    .all(conversationId) as { user_id: string }[];
  for (const m of members) {
    if (excludeUserId && m.user_id === excludeUserId) continue;
    pushToUser(m.user_id, payload);
  }
}

export function broadcastToLiveRoom(streamId: string, payload: Record<string, unknown>) {
  const room = liveRooms.get(streamId);
  if (!room) return;
  const serialized = JSON.stringify(payload);
  for (const sock of room) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

export function broadcastPresence(userId: string, online: boolean) {
  const msg = JSON.stringify({ type: 'presence:update', userId, online, lastSeenAt: new Date().toISOString() });
  for (const sockets of userSockets.values()) {
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        sock.send(msg);
      }
    }
  }
}

export function attachWebSocketServer(httpServer: HttpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const { pathname } = new URL(request.url || '/', 'http://localhost');
      if (pathname === '/ws') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      }
    } catch {
      // Leave non-/ws upgrades untouched for other handlers (e.g., Vite client WS)
    }
  });

  wss.on('connection', (ws: AuthedSocket, req) => {
    ws.isAlive = true;

    let token: string | null = null;
    try {
      const url = new URL(req.url || '/ws', 'http://localhost');
      token = url.searchParams.get('token');
    } catch {
      token = null;
    }

    if (!token && req.headers.cookie) {
      const cookies = req.headers.cookie.split(';').map((c) => c.trim());
      for (const c of cookies) {
        if (c.startsWith(`${SESSION_COOKIE_NAME}=`)) {
          token = decodeURIComponent(c.slice(SESSION_COOKIE_NAME.length + 1));
          break;
        }
      }
    }

    if (token) {
      const session = verifySessionToken(token);
      if (session) {
        ws.userId = session.userId;
        ws.username = session.username;
        if (!userSockets.has(session.userId)) {
          userSockets.set(session.userId, new Set());
        }
        userSockets.get(session.userId)!.add(ws);
        db.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?").run(session.userId);
        broadcastPresence(session.userId, true);
      }
    }

    ws.send(JSON.stringify({ type: 'ws:connected', userId: ws.userId || null, onlineUsers: getOnlineUserIds() }));

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as Record<string, any>;
        if (!data || typeof data.type !== 'string') return;

        switch (data.type) {
          case 'typing:start':
          case 'typing:stop': {
            if (!ws.userId || !data.conversationId) return;
            const member = db
              .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
              .get(String(data.conversationId), ws.userId);
            if (!member) return;
            broadcastToConversation(
              String(data.conversationId),
              {
                type: data.type,
                conversationId: String(data.conversationId),
                userId: ws.userId,
                username: ws.username,
              },
              ws.userId,
            );
            break;
          }

          case 'live:join': {
            const streamId = String(data.streamId || '');
            if (!streamId) return;
            if (ws.liveStreamId && liveRooms.has(ws.liveStreamId)) {
              liveRooms.get(ws.liveStreamId)!.delete(ws);
            }
            ws.liveStreamId = streamId;
            if (!liveRooms.has(streamId)) {
              liveRooms.set(streamId, new Set());
            }
            liveRooms.get(streamId)!.add(ws);
            if (ws.userId) {
              db.prepare('INSERT OR IGNORE INTO live_viewers (id, stream_id, user_id) VALUES (?, ?, ?)').run(
                crypto.randomUUID(),
                streamId,
                ws.userId,
              );
            }
            const viewerCount = Math.max(liveRooms.get(streamId)!.size, 1);
            db.prepare('UPDATE live_streams SET peak_viewers = MAX(peak_viewers, ?) WHERE id = ?').run(viewerCount, streamId);
            broadcastToLiveRoom(streamId, { type: 'live:viewers', streamId, viewerCount });
            break;
          }

          case 'live:leave': {
            const streamId = String(data.streamId || ws.liveStreamId || '');
            if (streamId && liveRooms.has(streamId)) {
              liveRooms.get(streamId)!.delete(ws);
              const viewerCount = liveRooms.get(streamId)!.size;
              broadcastToLiveRoom(streamId, { type: 'live:viewers', streamId, viewerCount });
            }
            ws.liveStreamId = undefined;
            break;
          }

          case 'live:reaction': {
            const streamId = String(data.streamId || '');
            const emoji = String(data.emoji || '💜').slice(0, 8);
            if (!streamId) return;
            broadcastToLiveRoom(streamId, {
              type: 'live:reaction',
              streamId,
              emoji,
              userId: ws.userId || 'viewer',
              id: crypto.randomUUID(),
            });
            break;
          }

          case 'call:offer':
          case 'call:answer':
          case 'call:ice':
          case 'call:reject':
          case 'call:hangup': {
            if (!ws.userId || !data.targetUserId) return;
            const targetUserId = String(data.targetUserId);
            const callerProfile = db
              .prepare('SELECT id, username, display_name, avatar_url FROM profiles WHERE id = ?')
              .get(ws.userId) as Record<string, unknown> | undefined;

            if (data.type === 'call:offer' && data.callId) {
              db.prepare(
                `INSERT OR IGNORE INTO calls (id, conversation_id, caller_id, callee_id, call_type, status)
                 VALUES (?, ?, ?, ?, ?, 'ringing')`,
              ).run(
                String(data.callId),
                data.conversationId ? String(data.conversationId) : null,
                ws.userId,
                targetUserId,
                data.callType === 'video' ? 'video' : 'audio',
              );

              db.prepare(
                `INSERT INTO notifications (id, recipient_id, actor_id, type, entity_id, title, body)
                 VALUES (?, ?, ?, 'call', ?, ?, ?)`,
              ).run(
                crypto.randomUUID(),
                targetUserId,
                ws.userId,
                String(data.callId),
                'Incoming call',
                `${callerProfile?.display_name || ws.username} started a ${data.callType === 'video' ? 'video' : 'voice'} call`,
              );
            }

            if (data.type === 'call:answer' && data.callId) {
              db.prepare("UPDATE calls SET status = 'active' WHERE id = ?").run(String(data.callId));
            }
            if (data.type === 'call:reject' && data.callId) {
              db.prepare("UPDATE calls SET status = 'rejected', ended_at = datetime('now') WHERE id = ?").run(String(data.callId));
            }
            if (data.type === 'call:hangup' && data.callId) {
              db.prepare(
                `UPDATE calls
                 SET status = CASE WHEN status = 'ringing' THEN 'missed' ELSE 'ended' END,
                     ended_at = datetime('now'),
                     duration_seconds = COALESCE(?, duration_seconds)
                 WHERE id = ?`,
              ).run(typeof data.durationSeconds === 'number' ? data.durationSeconds : 0, String(data.callId));
            }

            pushToUser(targetUserId, {
              ...data,
              fromUserId: ws.userId,
              caller: callerProfile,
            });
            break;
          }
        }
      } catch {
        // Ignore malformed websocket frames
      }
    });

    ws.on('close', () => {
      if (ws.liveStreamId && liveRooms.has(ws.liveStreamId)) {
        liveRooms.get(ws.liveStreamId)!.delete(ws);
        broadcastToLiveRoom(ws.liveStreamId, {
          type: 'live:viewers',
          streamId: ws.liveStreamId,
          viewerCount: liveRooms.get(ws.liveStreamId)!.size,
        });
      }
      if (ws.userId && userSockets.has(ws.userId)) {
        const set = userSockets.get(ws.userId)!;
        set.delete(ws);
        if (set.size === 0) {
          userSockets.delete(ws.userId);
          db.prepare("UPDATE profiles SET last_seen_at = datetime('now') WHERE id = ?").run(ws.userId);
          broadcastPresence(ws.userId, false);
        }
      }
    });
  });

  const interval = setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as AuthedSocket;
      if (sock.isAlive === false) {
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }
  }, 30000);

  wss.on('close', () => clearInterval(interval));
  return wss;
}
