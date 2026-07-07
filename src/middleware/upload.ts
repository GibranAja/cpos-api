/**
 * Multipart image upload middleware (in-memory).
 *
 * Files are held in memory as a Buffer and streamed straight to Cloudinary —
 * nothing touches local disk, which keeps the PM2 cluster stateless. Field name
 * is `file`. Size is capped by MAX_UPLOAD_BYTES; only image/* MIME is accepted.
 */
import multer from 'multer';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { errors } from '../lib/errors';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(errors.badRequest('Only image files are allowed', { mimetype: file.mimetype }));
  },
});

/** Accept a single image under form field `file`; translates multer errors to AppError. */
export function singleImage(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(errors.badRequest(`Image exceeds max size of ${env.MAX_UPLOAD_BYTES} bytes`));
      }
      return next(errors.badRequest(err.message));
    }
    next(err);
  });
}
