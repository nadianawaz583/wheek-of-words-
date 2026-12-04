import { Hono } from 'hono';
import crypto from 'node:crypto';
import type { Env, HonoEnv } from '../types.ts';
import { requireAuth } from '../auth.ts';

export const mediaRoutes = new Hono<HonoEnv>();

const ALLOWED_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'application/pdf', 'text/plain'];
const ALLOWED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg',
  '.mp4', '.webm', '.mov', '.m4v', '.mkv',
  '.mp3', '.wav', '.ogg', '.m4a', '.aac',
  '.pdf', '.txt',
]);
const MAX_DIRECT_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB (Cloudinary upload cap)
const MAX_PROXY_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB when proxied through Worker

interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  baseFolder: string;
}

function getCloudinaryConfig(env: Env): CloudinaryConfig | null {
  const cloudName = (env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (env.CLOUDINARY_API_SECRET || '').trim();
  const baseFolder = (env.CLOUDINARY_FOLDER || 'wheel-of-words').trim().replace(/^\/+|\/+$/g, '') || 'wheel-of-words';

  if (!cloudName || !apiKey || !apiSecret) {
    return null;
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(cloudName)) {
    return null;
  }
  return { cloudName, apiKey, apiSecret, baseFolder };
}

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx === -1) return '';
  return fileName.slice(idx).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 12);
}

function isAllowedMedia(mimeType: string, fileName: string): boolean {
  const cleanMime = mimeType.toLowerCase();
  if (ALLOWED_MIME_PREFIXES.some((prefix) => cleanMime.startsWith(prefix))) {
    return true;
  }
  const ext = getExtension(fileName);
  return ALLOWED_EXTENSIONS.has(ext);
}

function resolveCloudinaryTarget(
  mimeType: string,
  fileName: string,
  baseFolder: string,
): { resourceType: 'image' | 'video' | 'raw' | 'auto'; folder: string } {
  const cleanMime = mimeType.toLowerCase();
  const ext = getExtension(fileName);

  if (cleanMime.startsWith('image/') || (!cleanMime.startsWith('video/') && !cleanMime.startsWith('audio/') && ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'].includes(ext))) {
    return { resourceType: 'image', folder: `${baseFolder}/images` };
  }
  // Cloudinary stores audio files under the 'video' resource_type
  if (cleanMime.startsWith('audio/') || (!cleanMime.startsWith('video/') && ['.mp3', '.wav', '.ogg', '.m4a', '.aac'].includes(ext))) {
    return { resourceType: 'video', folder: `${baseFolder}/audio` };
  }
  if (cleanMime.startsWith('video/') || ['.mp4', '.webm', '.mov', '.m4v', '.mkv'].includes(ext)) {
    return { resourceType: 'video', folder: `${baseFolder}/videos` };
  }
  if (cleanMime === 'application/pdf' || cleanMime === 'text/plain' || ext === '.pdf' || ext === '.txt') {
    return { resourceType: 'raw', folder: `${baseFolder}/files` };
  }
  return { resourceType: 'auto', folder: `${baseFolder}/media` };
}

async function signCloudinaryParams(params: Record<string, string | number>, apiSecret: string): Promise<string> {
  const sortedKeys = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
    .sort();
  const serialized = sortedKeys.map((k) => `${k}=${params[k]}`).join('&');
  const data = new TextEncoder().encode(`${serialized}${apiSecret}`);
  const digest = await crypto.subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isValidCloudinaryUrlForCloud(rawUrl: string, cloudName: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname !== 'res.cloudinary.com') return false;
    return parsed.pathname.startsWith(`/${cloudName}/`);
  } catch {
    return false;
  }
}

function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return new Uint8Array(0);
}

// 1) Official Cloudinary Direct Upload Handshake: signs timestamp + folder server-side with SHA-1
mediaRoutes.post('/api/media/signature', requireAuth, async (c) => {
  const cfg = getCloudinaryConfig(c.env);
  if (!cfg) {
    return c.json(
      {
        error:
          'Cloudinary is not configured yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in wrangler.jsonc or Cloudflare Secrets.',
      },
      503,
    );
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const fileName = String(body.fileName || 'upload.bin').slice(0, 180);
  const mimeType = String(body.mimeType || 'application/octet-stream').toLowerCase();
  const sizeBytes = Number(body.sizeBytes || 0);

  if (!isAllowedMedia(mimeType, fileName)) {
    return c.json({ error: 'Unsupported media format.' }, 400);
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return c.json({ error: 'Uploaded file is empty.' }, 400);
  }
  if (sizeBytes > MAX_DIRECT_UPLOAD_BYTES) {
    return c.json({ error: 'Media file exceeds the 100 MB upload limit.' }, 413);
  }

  const { resourceType, folder } = resolveCloudinaryTarget(mimeType, fileName, cfg.baseFolder);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signCloudinaryParams({ folder, timestamp }, cfg.apiSecret);

  return c.json({
    cloudName: cfg.cloudName,
    apiKey: cfg.apiKey,
    timestamp,
    signature,
    folder,
    resourceType,
    uploadUrl: `https://api.cloudinary.com/v1_1/${cfg.cloudName}/${resourceType}/upload`,
  });
});

// 2) Records Cloudinary asset metadata in D1 after direct browser upload
mediaRoutes.post('/api/media/register', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const cfg = getCloudinaryConfig(c.env);
  if (!cfg) {
    return c.json({ error: 'Cloudinary is not configured.' }, 503);
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const url = String(body.url || '').trim();
  const publicId = String(body.publicId || '').trim().slice(0, 220);
  const fileName = String(body.fileName || 'upload.bin').slice(0, 180);
  const mimeType = String(body.mimeType || 'application/octet-stream').toLowerCase().slice(0, 100);
  const sizeBytes = Math.max(0, Math.round(Number(body.sizeBytes || 0)));

  if (!isValidCloudinaryUrlForCloud(url, cfg.cloudName)) {
    return c.json({ error: 'Invalid Cloudinary asset URL.' }, 400);
  }

  const id = publicId ? `cld_${publicId.replace(/[^a-zA-Z0-9._-]/g, '_')}` : `cld_${crypto.randomUUID()}`;
  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO media_files (id, uploader_id, file_name, mime_type, size_bytes)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, auth.userId, fileName, mimeType, sizeBytes)
    .run();

  return c.json({ ok: true, id, url }, 201);
});

// 3) Server-proxied Cloudinary upload endpoint (multipart FormData -> Cloudinary REST API)
mediaRoutes.post('/api/upload', requireAuth, async (c) => {
  const auth = c.get('auth')!;
  const cfg = getCloudinaryConfig(c.env);
  if (!cfg) {
    return c.json(
      {
        error:
          'Cloudinary is not configured yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in wrangler.jsonc or Cloudflare Secrets.',
      },
      503,
    );
  }

  const body = await c.req.parseBody();
  const uploaded = body['file'];

  if (!uploaded || typeof uploaded !== 'object' || !('arrayBuffer' in uploaded)) {
    return c.json({ error: 'No file uploaded.' }, 400);
  }

  const file = uploaded as File;
  const originalName = (file.name || 'upload.bin').slice(0, 180);
  const mimeType = (file.type || 'application/octet-stream').toLowerCase();

  if (!isAllowedMedia(mimeType, originalName)) {
    return c.json({ error: 'Unsupported media format.' }, 400);
  }

  const buf = await file.arrayBuffer();
  if (buf.byteLength === 0) {
    return c.json({ error: 'Uploaded file is empty.' }, 400);
  }
  if (buf.byteLength > MAX_PROXY_UPLOAD_BYTES) {
    return c.json({ error: 'Media file exceeds the 50 MB server proxy limit.' }, 413);
  }

  const { resourceType, folder } = resolveCloudinaryTarget(mimeType, originalName, cfg.baseFolder);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signCloudinaryParams({ folder, timestamp }, cfg.apiSecret);

  const cloudForm = new FormData();
  cloudForm.append('file', new Blob([buf], { type: mimeType }), originalName);
  cloudForm.append('api_key', cfg.apiKey);
  cloudForm.append('timestamp', String(timestamp));
  cloudForm.append('folder', folder);
  cloudForm.append('signature', signature);

  const cloudRes = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloudName}/${resourceType}/upload`, {
    method: 'POST',
    body: cloudForm,
  });

  const cloudData = (await cloudRes.json().catch(() => ({}))) as Record<string, any>;
  if (!cloudRes.ok || !cloudData?.secure_url) {
    return c.json(
      {
        error: cloudData?.error?.message || 'Cloudinary upload failed.',
      },
      502,
    );
  }

  const finalSize = Number(cloudData.bytes || buf.byteLength);
  const publicId = String(cloudData.public_id || '');
  const id = publicId ? `cld_${publicId.replace(/[^a-zA-Z0-9._-]/g, '_')}` : `cld_${crypto.randomUUID()}`;

  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO media_files (id, uploader_id, file_name, mime_type, size_bytes)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, auth.userId, originalName, mimeType, finalSize)
    .run();

  return c.json(
    {
      url: String(cloudData.secure_url),
      publicId,
      resourceType: String(cloudData.resource_type || resourceType),
      fileName: originalName,
      mimeType,
      sizeBytes: finalSize,
    },
    201,
  );
});

// Read-only fallback for any previously stored local D1 media references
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
  if (totalLen === 0) {
    return c.json({ error: 'Media not found' }, 404);
  }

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
