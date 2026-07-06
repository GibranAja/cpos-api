import type { Request, Response, NextFunction } from 'express';
import type { Role } from '@prisma/client';
import { errors } from '../lib/errors';

/**
 * Deny-by-default role guard. Roles are derived from the verified JWT (never
 * from client-supplied claims). Use after `authenticate`.
 */
export function requireRole(...allowed: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) throw errors.unauthorized();
    if (!allowed.includes(user.role)) {
      throw errors.forbidden(`Requires role: ${allowed.join(' | ')}`);
    }
    next();
  };
}
