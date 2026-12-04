import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';

export const uploadsDir = path.resolve(process.cwd(), 'uploads');

const allowedMimePrefixes = ['image/', 'video/', 'audio/', 'application/pdf', 'text/plain'];
const allowedExtensions = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg',
  '.mp4', '.webm', '.mov', '.m4v', '.mkv',
  '.mp3', '.wav', '.ogg', '.m4a', '.aac',
  '.pdf', '.txt',
]);

export interface NodeCloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  baseFolder: string;
}

export function getNodeCloudinaryConfig(): NodeCloudinaryConfig | null {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();
  const baseFolder = (process.env.CLOUDINARY_FOLDER || 'wheel-of-words').trim().replace(/^\/+|\/+$/g, '') || 'wheel-of-words';

  if (!cloudName || !apiKey || !apiSecret || !/^[a-zA-Z0-9_-]+$/.test(cloudName)) {
    return null;
  }
  return { cloudName, apiKey, apiSecret, baseFolder };
}

export function isAllowedNodeMedia(mimeType: string, fileName: string): boolean {
  const cleanMime = mimeType.toLowerCase();
  if (allowedMimePrefixes.some((prefix) => cleanMime.startsWith(prefix))) {
    return true;
  }
  const ext = path.extname(fileName || '').toLowerCase();
  return allowedExtensions.has(ext);
}

export function resolveNodeCloudinaryTarget(
  mimeType: string,
  fileName: string,
  baseFolder: string,
): { resourceType: 'image' | 'video' | 'raw' | 'auto'; folder: string } {
  const cleanMime = mimeType.toLowerCase();
  const ext = path.extname(fileName || '').toLowerCase();

  if (cleanMime.startsWith('image/') || (!cleanMime.startsWith('video/') && !cleanMime.startsWith('audio/') && ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'].includes(ext))) {
    return { resourceType: 'image', folder: `${baseFolder}/images` };
  }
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

export function signCloudinaryNodeParams(params: Record<string, string | number>, apiSecret: string): string {
  const serialized = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${serialized}${apiSecret}`).digest('hex');
}

export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB max upload
  },
  fileFilter: (_req, file, cb) => {
    if (!isAllowedNodeMedia(file.mimetype || '', file.originalname || '')) {
      cb(new Error('Unsupported file format'));
      return;
    }
    cb(null, true);
  },
});

export function getUploadsTotalBytes(): number {
  try {
    if (!fs.existsSync(uploadsDir)) return 0;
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
