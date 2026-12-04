import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';

export const uploadsDir = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const allowedMimePrefixes = ['image/', 'video/', 'audio/', 'application/pdf', 'text/plain'];

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
    const unique = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    cb(null, unique);
  },
});

export const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB max upload
  },
  fileFilter: (_req, file, cb) => {
    const allowed = allowedMimePrefixes.some((prefix) => file.mimetype.startsWith(prefix));
    if (!allowed) {
      cb(new Error('Unsupported file format'));
      return;
    }
    cb(null, true);
  },
});

export function getUploadsTotalBytes(): number {
  try {
    const entries = fs.readdirSync(uploadsDir);
    let total = 0;
    for (const entry of entries) {
      const fullPath = path.resolve(uploadsDir, entry);
      if (!fullPath.startsWith(uploadsDir + path.sep)) continue;
      const stat = fs.statSync(fullPath);
      if (stat.isFile()) total += stat.size;
    }
    return total;
  } catch {
    return 0;
  }
}
