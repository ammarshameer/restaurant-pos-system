import { Router, Request, Response } from 'express';
import { Readable } from 'stream';
import {
  getMediaObject,
  isB2Configured,
  isValidMediaKey,
} from '../services/storage.service';

const router = Router();

/**
 * GET /api/media/restaurants/:restaurantId/:folder/:filename
 *
 * Streams images stored in the private Backblaze B2 bucket with immutable
 * cache headers so browsers, proxies, and the POS offline service worker
 * cache each image once without exposing B2 credentials or expiring URLs.
 */
router.get('/*', async (req: Request, res: Response) => {
  const rawKey = (req.params as any)[0] || '';
  const key = decodeURIComponent(String(rawKey)).replace(/^\/+/, '');

  if (!isValidMediaKey(key)) {
    return res.status(400).json({ error: 'Invalid media path' });
  }

  if (!isB2Configured()) {
    return res.status(503).json({ error: 'Media storage is not configured' });
  }

  try {
    const obj = await getMediaObject(key);
    if (!obj || !obj.body) {
      return res.status(404).json({ error: 'Media not found' });
    }

    if (obj.etag && req.headers['if-none-match'] === obj.etag) {
      res.setHeader('ETag', obj.etag);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.status(304).end();
    }

    res.setHeader('Content-Type', obj.contentType);
    if (obj.contentLength !== undefined) {
      res.setHeader('Content-Length', String(obj.contentLength));
    }
    if (obj.etag) {
      res.setHeader('ETag', obj.etag);
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (obj.body instanceof Readable) {
      obj.body.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      obj.body.pipe(res);
      return;
    }

    // Fallback for Web ReadableStream / Uint8Array
    const bytes = await (obj.body as any).transformToByteArray();
    return res.send(Buffer.from(bytes));
  } catch (err: any) {
    const code = err?.name || err?.Code || '';
    const status = err?.$metadata?.httpStatusCode;
    if (code === 'NoSuchKey' || status === 404) {
      return res.status(404).json({ error: 'Media not found' });
    }
    console.error('[Media Proxy Error]', key, err?.message || err);
    return res.status(502).json({ error: 'Failed to load media' });
  }
});

export default router;

