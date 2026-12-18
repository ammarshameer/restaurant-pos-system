import crypto from 'crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';

export type MediaFolder = 'menu' | 'deals' | 'branding' | 'employees';

const DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/;
const SAFE_MEDIA_KEY_RE =
  /^restaurants\/[a-zA-Z0-9_-]+\/(menu|deals|branding|employees)\/[a-zA-Z0-9._-]+$/;
const MEDIA_PROXY_PREFIX = '/api/media/';

interface B2Config {
  endpoint: string;
  region: string;
  bucket: string;
  keyId: string;
  applicationKey: string;
  publicBaseUrl: string;
}

function readB2Config(): B2Config {
  const rawEndpoint = (process.env.B2_ENDPOINT || '').trim();
  const endpoint = rawEndpoint
    ? rawEndpoint.startsWith('http://') || rawEndpoint.startsWith('https://')
      ? rawEndpoint.replace(/\/+$/, '')
      : `https://${rawEndpoint.replace(/\/+$/, '')}`
    : '';
  const region =
    (process.env.B2_REGION || '').trim() ||
    endpoint.match(/s3\.([a-z0-9-]+)\.backblazeb2\.com/i)?.[1] ||
    'us-east-005';

  return {
    endpoint,
    region,
    bucket: (process.env.B2_BUCKET || '').trim(),
    keyId: (process.env.B2_KEY_ID || '').trim(),
    applicationKey: (process.env.B2_APPLICATION_KEY || '').trim(),
    publicBaseUrl: (process.env.B2_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
  };
}

let cachedClient: { cacheKey: string; client: S3Client } | null = null;

export function isB2Configured(): boolean {
  const cfg = readB2Config();
  return Boolean(cfg.endpoint && cfg.region && cfg.bucket && cfg.keyId && cfg.applicationKey);
}

function getS3Client(): { client: S3Client; cfg: B2Config } {
  const cfg = readB2Config();
  if (!cfg.endpoint || !cfg.region || !cfg.bucket || !cfg.keyId || !cfg.applicationKey) {
    throw new Error('Backblaze B2 storage is not configured');
  }
  const cacheKey = `${cfg.endpoint}|${cfg.region}|${cfg.keyId}`;
  if (!cachedClient || cachedClient.cacheKey !== cacheKey) {
    cachedClient = {
      cacheKey,
      client: new S3Client({
        endpoint: cfg.endpoint,
        region: cfg.region,
        credentials: {
          accessKeyId: cfg.keyId,
          secretAccessKey: cfg.applicationKey,
        },
        forcePathStyle: true,
      }),
    };
  }
  return { client: cachedClient.client, cfg };
}

export function isValidMediaKey(key: string): boolean {
  return SAFE_MEDIA_KEY_RE.test(key) && !key.includes('..');
}

export function extractMediaKey(urlOrKey?: string | null): string | null {
  if (!urlOrKey) return null;
  const trimmed = urlOrKey.trim();
  if (trimmed.startsWith(MEDIA_PROXY_PREFIX)) {
    const key = trimmed.slice(MEDIA_PROXY_PREFIX.length);
    return isValidMediaKey(key) ? key : null;
  }
  const cfg = readB2Config();
  if (cfg.publicBaseUrl && trimmed.startsWith(`${cfg.publicBaseUrl}/`)) {
    const key = trimmed.slice(cfg.publicBaseUrl.length + 1);
    return isValidMediaKey(key) ? key : null;
  }
  return null;
}

export function isBase64ImageDataUrl(value?: string | null): boolean {
  if (!value) return false;
  return DATA_URL_RE.test(value.trim());
}

/**
 * Upload a base64 data URL image to Backblaze B2 under
 * `restaurants/<restaurantId>/<folder>/<uuid>.<ext>` and return the URL to
 * persist in PostgreSQL (`/api/media/<key>` for private buckets, or
 * `${B2_PUBLIC_BASE_URL}/${key}` if a public CDN base URL is configured).
 */
export async function uploadDataUrlToB2(
  dataUrl: string,
  restaurantId: string,
  folder: MediaFolder
): Promise<string> {
  const trimmed = dataUrl.trim();
  const match = trimmed.match(DATA_URL_RE);
  if (!match) {
    throw new Error('Invalid image data URL (only PNG, JPEG, WebP, or GIF supported)');
  }

  const rawSubtype = match[1].toLowerCase();
  const ext = rawSubtype === 'jpeg' ? 'jpg' : rawSubtype;
  const contentType = rawSubtype === 'jpg' ? 'image/jpeg' : `image/${rawSubtype}`;
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) {
    throw new Error('Image payload is empty');
  }

  const safeRestaurantId = restaurantId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeRestaurantId) {
    throw new Error('Valid restaurantId is required for media upload');
  }

  const key = `restaurants/${safeRestaurantId}/${folder}/${crypto.randomUUID()}.${ext}`;
  const { client, cfg } = getS3Client();

  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      Body: buffer,
      ContentType: contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    })
  );

  return cfg.publicBaseUrl ? `${cfg.publicBaseUrl}/${key}` : `${MEDIA_PROXY_PREFIX}${key}`;
}

/**
 * Resolve an incoming image value for DB persistence:
 * - Empty/null -> null
 * - Already an external URL or `/api/media/...` -> returned as-is
 * - `data:image/...;base64,...` -> uploaded to Backblaze B2 when configured;
 *   otherwise kept as-is for local dev without B2 credentials.
 */
export async function persistImageForStorage(
  value: string | null | undefined,
  restaurantId: string,
  folder: MediaFolder
): Promise<string | null> {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (!isBase64ImageDataUrl(trimmed)) {
    return trimmed;
  }

  if (!isB2Configured()) {
    return trimmed;
  }

  return uploadDataUrlToB2(trimmed, restaurantId, folder);
}

/** Fetch a media object from the private B2 bucket for streaming via /api/media/*. */
export async function getMediaObject(key: string) {
  if (!isValidMediaKey(key)) {
    return null;
  }
  const { client, cfg } = getS3Client();
  const res = await client.send(
    new GetObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
    })
  );
  return {
    body: res.Body,
    contentType: res.ContentType || 'application/octet-stream',
    contentLength: res.ContentLength,
    etag: res.ETag,
  };
}

/** Best-effort delete of an old B2 object when replaced or removed. */
export async function deleteStoredMedia(urlOrKey?: string | null): Promise<void> {
  if (!isB2Configured()) return;
  const key = extractMediaKey(urlOrKey);
  if (!key) return;
  try {
    const { client, cfg } = getS3Client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: cfg.bucket,
        Key: key,
      })
    );
  } catch (err) {
    console.warn(`[Storage] Failed to delete old media ${key}:`, (err as any)?.message || err);
  }
}

