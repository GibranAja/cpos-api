import type { Request, Response, NextFunction } from 'express';
import type { Role } from '@prisma/client';
import { verifyAccessToken } from '../lib/jwt';
import { errors } from '../lib/errors';

export interface AuthUser {
  id: string;
  outletId: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Require a valid Bearer access token; populates req.user. */
export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw errors.unauthorized('Missing bearer token');
  }
  const token = header.slice('Bearer '.length).trim();
  try {
    const claims = verifyAccessToken(token);
    req.user = { id: claims.sub, outletId: claims.outletId, role: claims.role };
    next();
  } catch {
    throw errors.unauthorized('Invalid or expired token');
  }
}

export function requireUser(req: Request): AuthUser {
  if (!req.user) throw errors.unauthorized();
  return req.user;
}
