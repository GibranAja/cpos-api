/**
 * Cloudinary image storage.
 *
 * Design: image *bytes* live in Cloudinary (a CDN), Postgres only stores two
 * short strings per row — `imageUrl` (the secure delivery URL) and
 * `imagePublicId` (the handle used to replace/delete). This keeps Postgres light:
 * we never store binary blobs in the database.
 *
 * Credentials come from env; if unset, `isConfigured()` is false and upload
 * endpoints respond 503 rather than crashing the app.
 */
import { v2 as cloudinary } from 'cloudinary';
import { env } from '../config/env';
import { logger } from './logger';

let configured = false;

if (env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET) {
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
  configured = true;
  logger.info('Cloudinary configured');
} else {
  logger.warn('Cloudinary not configured — image upload endpoints disabled');
}

export function isCloudinaryConfigured(): boolean {
  return configured;
}

export interface UploadedImage {
  url: string; // secure_url — persist as imageUrl
  publicId: string; // persist as imagePublicId
  width: number;
  height: number;
  format: string;
  bytes: number;
}

/**
 * Upload an image buffer. `folder` is appended under CLOUDINARY_FOLDER so assets
 * are namespaced per resource (e.g. "kasircia/products").
 */
export function uploadImage(buffer: Buffer, folder: string): Promise<UploadedImage> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: `${env.CLOUDINARY_FOLDER}/${folder}`,
        resource_type: 'image',
        // Normalise on upload: cap dimensions and let Cloudinary pick best format/quality.
        transformation: [{ width: 1600, height: 1600, crop: 'limit' }, { quality: 'auto' }],
      },
      (error, result) => {
        if (error || !result) return reject(error ?? new Error('Upload failed'));
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
          format: result.format,
          bytes: result.bytes,
        });
      },
    );
    stream.end(buffer);
  });
}

/** Best-effort delete of a previously uploaded asset. Never throws. */
export async function deleteImage(publicId: string): Promise<void> {
  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
  } catch (err) {
    logger.warn({ err, publicId }, 'Cloudinary delete failed (ignored)');
  }
}

/**
 * Build an optimised delivery URL from a stored public_id.
 * f_auto = best format for the client (WebP/AVIF), q_auto = automatic quality.
 */
export function optimisedUrl(publicId: string): string {
  return cloudinary.url(publicId, { fetch_format: 'auto', quality: 'auto', secure: true });
}
