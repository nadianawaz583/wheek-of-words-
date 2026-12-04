import { uploadToCloudinaryDirect, type CloudinarySignatureResponse } from './cloudinary';

// In-memory Bearer token store (never persisted in localStorage/sessionStorage per security guidelines).
// HttpOnly Secure SameSite=None Partitioned cookie preserves session across page reloads on the server.
let memoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export async function apiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!(init.body instanceof FormData) && !headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }

  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

/**
 * Uploads any image, video, voice note, or attachment directly to Cloudinary
 * using a server-signed Hono handshake (/api/media/signature), then registers metadata.
 */
export async function uploadMediaFile(file: Blob | File, fileName?: string): Promise<{
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  publicId?: string;
  resourceType?: string;
}> {
  const cleanName = fileName || (file instanceof File ? file.name : 'upload.bin');
  const mimeType = file.type || 'application/octet-stream';
  const sizeBytes = file.size || 0;

  const signatureData = await apiFetch<CloudinarySignatureResponse>('/api/media/signature', {
    method: 'POST',
    body: JSON.stringify({ fileName: cleanName, mimeType, sizeBytes }),
  });

  const uploaded = await uploadToCloudinaryDirect(file, cleanName, signatureData);

  // Record metadata for admin storage metrics without blocking the returned Cloudinary URL
  try {
    await apiFetch('/api/media/register', {
      method: 'POST',
      body: JSON.stringify({
        url: uploaded.url,
        publicId: uploaded.publicId,
        fileName: cleanName,
        mimeType,
        sizeBytes: uploaded.bytes || sizeBytes,
        resourceType: uploaded.resourceType,
      }),
    });
  } catch {
    // Upload already succeeded in Cloudinary; metadata tracking is best-effort
  }

  return {
    url: uploaded.url,
    fileName: cleanName,
    mimeType,
    sizeBytes: uploaded.bytes || sizeBytes,
    publicId: uploaded.publicId,
    resourceType: uploaded.resourceType,
  };
}
