export interface CloudinarySignatureResponse {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  signature: string;
  folder: string;
  resourceType: 'image' | 'video' | 'raw' | 'auto';
  uploadUrl: string;
}

export interface CloudinaryDirectUploadResult {
  url: string;
  publicId: string;
  resourceType: string;
  bytes: number;
}

/**
 * Optimizes Cloudinary delivery URLs with automatic format (f_auto) and quality (q_auto)
 * without altering non-Cloudinary URLs or URLs that already contain transforms.
 */
export function toCloudinaryOptimizedUrl(url: string, options?: { width?: number }): string {
  const raw = (url || '').trim();
  if (!raw) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.hostname !== 'res.cloudinary.com') return raw;
    const marker = '/upload/';
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) return raw;

    const afterUpload = parsed.pathname.slice(idx + marker.length);
    const firstSeg = afterUpload.split('/')[0] || '';
    // Skip if explicit transform parameters are already present
    if (/^(f_|q_|w_|h_|c_|t_)/.test(firstSeg)) {
      return raw;
    }

    const transforms = ['f_auto', 'q_auto'];
    if (options?.width && Number.isFinite(options.width) && options.width > 0) {
      transforms.push(`w_${Math.round(options.width)}`, 'c_limit');
    }
    parsed.pathname = `${parsed.pathname.slice(0, idx + marker.length)}${transforms.join(',')}/${afterUpload}`;
    return parsed.toString();
  } catch {
    return raw;
  }
}

/**
 * Performs a signed direct browser upload to Cloudinary's REST Upload API (/v1_1/<cloud>/<resourceType>/upload).
 */
export async function uploadToCloudinaryDirect(
  file: Blob | File,
  fileName: string,
  sig: CloudinarySignatureResponse,
): Promise<CloudinaryDirectUploadResult> {
  const formData = new FormData();
  formData.append('file', file, fileName);
  formData.append('api_key', sig.apiKey);
  formData.append('timestamp', String(sig.timestamp));
  formData.append('signature', sig.signature);
  if (sig.folder) {
    formData.append('folder', sig.folder);
  }

  const res = await fetch(sig.uploadUrl, {
    method: 'POST',
    body: formData,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok || !data?.secure_url) {
    throw new Error(data?.error?.message || `Cloudinary upload failed (${res.status})`);
  }

  return {
    url: String(data.secure_url),
    publicId: String(data.public_id || ''),
    resourceType: String(data.resource_type || sig.resourceType),
    bytes: Number(data.bytes || file.size || 0),
  };
}
