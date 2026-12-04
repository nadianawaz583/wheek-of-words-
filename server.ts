import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { initDatabase } from './server/db.ts';
import { requireAuth } from './server/auth.ts';
import { uploadMiddleware, uploadsDir } from './server/media.ts';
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

// Uploaded user media served safely with path confinement
app.use('/uploads', express.static(uploadsDir));

// Media Upload Endpoint
app.post('/api/upload', requireAuth, uploadMiddleware.single('file'), (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'No file uploaded.' });
    return;
  }
  res.status(201).json({
    url: `/uploads/${req.file.filename}`,
    fileName: req.file.originalname,
    mimeType: req.file.mimetype,
    sizeBytes: req.file.size,
  });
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
