import { Hono } from 'hono';
import crypto from 'node:crypto';
import type { HonoEnv } from '../types.ts';
import { requireAuth } from '../auth.ts';

export const mediaRoutes = new Hono<HonoEnv>();

const ALLOWED_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'application/pdf', 'text/plain'];
const MAX_D1_MEDIA_BYTES = 8 * 1024 * 1024; // 8 MB safe cap for D1 chunked blobs (until R2 is added)
const CHUNK_SIZE = 512 * 1024; // 512 KB per D1 row (well below D1's 2 MB max value limit)

function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return new Uint8Array(0);
}

function sanitizeExt(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx === -1) return '.bin';
  const ext = filename
    .slice(dotIdx)
    .replace(/[^a-zA-Z0-9.]/g, '')
    .slice(0, 10);
  return ext.length > 1 ? ext : '.bin';
}

mediaRoutes.post('/api/upload', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const body = await c.req.parseBody();
  const uploaded = body['file'];

  if (!uploaded || typeof uploaded !== 'object' || !('arrayBuffer' in uploaded)) {
    return c.json({ error: 'No file uploaded' }, 400);
  }

  const file = uploaded as File;
  const mimeType = (file.type || 'application/octet-stream').toLowerCase();
  const allowed = ALLOWED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
  if (!allowed) {
    return c.json({ error: 'Unsupported file format' }, 400);
  }

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength === 0) {
    return c.json({ error: 'Uploaded file is empty' }, 400);
  }
  if (bytes.byteLength > MAX_D1_MEDIA_BYTES) {
    return c.json(
      {
        error: 'File exceeds the 8 MB database media limit. Trim or compress the file until object storage is enabled.',
      },
      413,
    );
  }

  const originalName = (file.name || 'upload.bin').slice(0, 180);
  const ext = sanitizeExt(originalName);
  const fileId = `med_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO media_files (id, uploader_id, file_name, mime_type, size_bytes)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(fileId, auth.userId, originalName, mimeType, bytes.byteLength),
  ];

  let chunkIdx = 0;
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    const slice = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength));
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO media_chunks (id, file_id, chunk_index, data)
         VALUES (?, ?, ?, ?)`,
      ).bind(crypto.randomUUID(), fileId, chunkIdx, slice),
    );
    chunkIdx += 1;
  }

  await c.env.DB.batch(statements);

  return c.json({
    url: `/uploads/${fileId}`,
    fileName: originalName,
    mimeType,
    sizeBytes: bytes.byteLength,
  });
});

mediaRoutes.get('/uploads/:key', async (c) => {
  const key = String(c.req.param('key') || '');
  if (!/^[a-zA-Z0-9._-]+$/.test(key)) {
    return c.json({ error: 'Invalid media identifier' }, 400);
  }

  const meta = await c.env.DB.prepare('SELECT id, file_name, mime_type, size_bytes FROM media_files WHERE id = ?')
    .bind(key)
    .first<{ id: string; file_name: string; mime_type: string; size_bytes: number }>();

  if (!meta) {
    return c.json({ error: 'Media not found' }, 404);
  }

  const chunksRes = await c.env.DB.prepare(
    'SELECT data FROM media_chunks WHERE file_id = ? ORDER BY chunk_index ASC',
  )
    .bind(meta.id)
    .all<{ data: unknown }>();

  const parts = (chunksRes.results || []).map((row) => toUint8Array(row.data));
  const totalLen = parts.reduce((acc, part) => acc + part.byteLength, 0);
  const assembled = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of parts) {
    assembled.set(part, cursor);
    cursor += part.byteLength;
  }

  const headers = new Headers();
  headers.set('Content-Type', meta.mime_type || 'application/octet-stream');
  headers.set('Content-Length', String(assembled.byteLength));
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('X-Content-Type-Options', 'nosniff');

  if (!meta.mime_type.startsWith('image/') && !meta.mime_type.startsWith('video/') && !meta.mime_type.startsWith('audio/')) {
    const safeName = meta.file_name.replace(/["\\\r\n]/g, '_');
    headers.set('Content-Disposition', `attachment; filename="${safeName}"`);
  }

  return new Response(assembled, { status: 200, headers });
});
