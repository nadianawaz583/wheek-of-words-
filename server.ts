import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { initDatabase } from './server/db.ts';
import { requireAuth } from './server/auth.ts';
import {
  getNodeCloudinaryConfig,
  isAllowedNodeMedia,
  resolveNodeCloudinaryTarget,
  signCloudinaryNodeParams,
  uploadMiddleware,
  uploadsDir,
} from './server/media.ts';
import { attachWebSocketServer } from './server/ws.ts';
import { authRouter } from './server/routes/authRoutes.ts';
import { socialRouter } from './server/routes/socialRoutes.ts';
import { messagingRouter } from './server/routes/messagingRoutes.ts';
import { adminRouter } from './server/routes/adminRoutes.ts';

initDatabase();

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT || 3000);

app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Legacy static uploads fallback if directory exists
if (fs.existsSync(uploadsDir)) {
  app.use('/uploads', express.static(uploadsDir));
}

// Cloudinary Direct Upload Signature Handshake
app.post('/api/media/signature', requireAuth, (req, res) => {
  const cfg = getNodeCloudinaryConfig();
  if (!cfg) {
    res.status(503).json({
      error:
        'Cloudinary is not configured yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET to .env or wrangler.jsonc.',
    });
    return;
  }

  const fileName = String(req.body?.fileName || 'upload.bin').slice(0, 180);
  const mimeType = String(req.body?.mimeType || 'application/octet-stream').toLowerCase();
  const sizeBytes = Number(req.body?.sizeBytes || 0);

  if (!isAllowedNodeMedia(mimeType, fileName)) {
    res.status(400).json({ error: 'Unsupported media format.' });
    return;
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    res.status(400).json({ error: 'Uploaded file is empty.' });
    return;
  }
  if (sizeBytes > 100 * 1024 * 1024) {
    res.status(413).json({ error: 'Media file exceeds the 100 MB upload limit.' });
    return;
  }

  const { resourceType, folder } = resolveNodeCloudinaryTarget(mimeType, fileName, cfg.baseFolder);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryNodeParams({ folder, timestamp }, cfg.apiSecret);

  res.json({
    cloudName: cfg.cloudName,
    apiKey: cfg.apiKey,
    timestamp,
    signature,
    folder,
    resourceType,
    uploadUrl: `https://api.cloudinary.com/v1_1/${cfg.cloudName}/${resourceType}/upload`,
  });
});

app.post('/api/media/register', requireAuth, (req, res) => {
  const cfg = getNodeCloudinaryConfig();
  if (!cfg) {
    res.status(503).json({ error: 'Cloudinary is not configured.' });
    return;
  }
  const url = String(req.body?.url || '').trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com' || !parsed.pathname.startsWith(`/${cfg.cloudName}/`)) {
      res.status(400).json({ error: 'Invalid Cloudinary asset URL.' });
      return;
    }
  } catch {
    res.status(400).json({ error: 'Invalid Cloudinary asset URL.' });
    return;
  }
  res.status(201).json({ ok: true, url });
});

// Server-proxied Cloudinary Media Upload Endpoint
app.post('/api/upload', requireAuth, uploadMiddleware.single('file'), async (req, res) => {
  const cfg = getNodeCloudinaryConfig();
  if (!cfg) {
    res.status(503).json({
      error:
        'Cloudinary is not configured yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET to .env or wrangler.jsonc.',
    });
    return;
  }
  if (!req.file || !req.file.buffer) {
    res.status(400).json({ error: 'No file uploaded.' });
    return;
  }

  try {
    const { resourceType, folder } = resolveNodeCloudinaryTarget(req.file.mimetype, req.file.originalname, cfg.baseFolder);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signCloudinaryNodeParams({ folder, timestamp }, cfg.apiSecret);

    const cloudForm = new FormData();
    cloudForm.append('file', new Blob([new Uint8Array(req.file.buffer)], { type: req.file.mimetype }), req.file.originalname);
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
      res.status(502).json({ error: cloudData?.error?.message || 'Cloudinary upload failed.' });
      return;
    }

    res.status(201).json({
      url: String(cloudData.secure_url),
      publicId: String(cloudData.public_id || ''),
      resourceType: String(cloudData.resource_type || resourceType),
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      sizeBytes: Number(cloudData.bytes || req.file.size),
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Cloudinary upload error' });
  }
});

// Mount Domain Routers
app.use('/api/auth', authRouter);
app.use('/api', socialRouter);
app.use('/api', messagingRouter);
app.use('/api/admin', adminRouter);

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', app: 'Wheel of Words' });
});

// Attach Real-Time WebSocket Server
attachWebSocketServer(server);

// Serve Frontend via Vite in Dev or Static Dist in Prod
async function configureFrontend() {
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Wheel of Words server listening on http://0.0.0.0:${PORT}`);
  });
}

configureFrontend().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
