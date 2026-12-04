import crypto from 'node:crypto';
import type { WorkerRouter } from '../env.ts';
import { json } from '../env.ts';
import { withAuth } from '../auth.ts';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
const ALLOWED_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'application/pdf', 'text/plain'];

function sanitizeExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot === -1) return '.bin';
  const cleaned = filename
    .slice(dot)
    .replace(/[^a-zA-Z0-9.]/g, '')
    .slice(0, 10);
  return cleaned || '.bin';
}

export function registerMediaRoutes(router: WorkerRouter) {
  router.post(
    '/api/upload',
    withAuth(async (rc) => {
      const contentType = rc.request.headers.get('content-type') || '';
      if (!contentType.includes('multipart/form-data')) {
        return json({ error: 'Multipart form data required.' }, 400);
      }

      const formData = await rc.request.formData();
      const entry = formData.get('file');
      if (!entry || typeof entry === 'string') {
        return json({ error: 'No file uploaded.' }, 400);
      }

      const file = entry as File;
      const mimeType = file.type || 'application/octet-stream';
      const allowed = ALLOWED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
      if (!allowed) {
        return json({ error: 'Unsupported file format' }, 400);
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return json({ error: 'File exceeds 50 MB limit.' }, 413);
      }

      const ext = sanitizeExtension(file.name || '');
      const key = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
      const buffer = await file.arrayBuffer();

      await rc.env.MEDIA_BUCKET.put(key, buffer, {
        httpMetadata: {
          contentType: mimeType,
        },
        customMetadata: {
          originalName: file.name || key,
          sizeBytes: String(file.size),
        },
      });

      return json(
        {
          url: `/uploads/${key}`,
          fileName: file.name || key,
          mimeType,
          sizeBytes: file.size,
        },
        201,
      );
    }),
  );

  router.get('/uploads/:key', async (rc) => {
    const key = rc.params.key || '';
    if (!key || key.includes('..') || key.includes('/') || key.includes('\\')) {
      return new Response('Invalid media key', { status: 400 });
    }

    const object = await rc.env.MEDIA_BUCKET.get(key);
    if (!object) {
      return new Response('Not found', { status: 404 });
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('ETag', object.httpEtag);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    headers.set('X-Content-Type-Options', 'nosniff');

    return new Response(object.body, { headers });
  });
}
