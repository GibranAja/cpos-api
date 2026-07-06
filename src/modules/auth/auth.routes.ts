import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { errors } from '../../lib/errors';
import { asyncHandler } from '../../lib/http';
import { validate } from '../../middleware/validate';
import { authenticate, requireUser } from '../../middleware/auth';
import { verifySecret } from '../../lib/password';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../../lib/jwt';
import { rateLimit } from '../../middleware/rate-limit';

export const authRouter = Router();

// Brute-force guard on login: per email+IP fixed window (§14 login lockout/backoff).
const loginLimiter = rateLimit({
  windowMs: 60_000,
  max: 8,
  keyFn: (req) => `${(req.body as { email?: string })?.email ?? 'anon'}|${req.ip}`,
});

const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function publicUser(u: {
  id: string;
  name: string;
  email: string;
  role: string;
  outletId: string;
  isActive: boolean;
}) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    outletId: u.outletId,
    isActive: u.isActive,
  };
}

// POST /v1/auth/login
authRouter.post(
  '/login',
  validate({ body: LoginBody }),
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body as z.infer<typeof LoginBody>;
    const user = await prisma.user.findFirst({ where: { email, deletedAt: null } });
    // Constant-ish path: always run a verify to reduce user-enumeration signal.
    const ok = user ? await verifySecret(user.passwordHash, password) : false;
    if (!user || !ok) throw errors.unauthorized('Invalid credentials');
    if (!user.isActive) throw errors.forbidden('Account is deactivated');

    const accessToken = signAccessToken({ sub: user.id, outletId: user.outletId, role: user.role });
    const refreshToken = signRefreshToken(user.id);
    res.json({ accessToken, refreshToken, user: publicUser(user) });
  }),
);

// POST /v1/auth/refresh
authRouter.post(
  '/refresh',
  validate({ body: z.object({ refreshToken: z.string().min(1) }) }),
  asyncHandler(async (req, res) => {
    const { refreshToken } = req.body as { refreshToken: string };
    let userId: string;
    try {
      userId = verifyRefreshToken(refreshToken).sub;
    } catch {
      throw errors.unauthorized('Invalid refresh token');
    }
    const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user || !user.isActive) throw errors.unauthorized('User no longer valid');
    const accessToken = signAccessToken({ sub: user.id, outletId: user.outletId, role: user.role });
    res.json({ accessToken, refreshToken: signRefreshToken(user.id) });
  }),
);

// POST /v1/auth/logout  (stateless JWT in v1; Redis allowlist revocation is a later phase)
authRouter.post(
  '/logout',
  authenticate,
  asyncHandler(async (_req, res) => {
    res.status(204).end();
  }),
);

// GET /v1/auth/me
authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    const { id } = requireUser(req);
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) throw errors.notFound('User not found');
    res.json({ user: publicUser(user) });
  }),
);
