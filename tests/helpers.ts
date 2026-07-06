import supertest from 'supertest';
import { createApp } from '../src/app';

export const app = createApp();
export const api = supertest(app);

export const CREDS = {
  admin: { email: 'admin@ciaaaa.test', password: 'admin1234' },
  kasir: { email: 'kasir@ciaaaa.test', password: 'kasir1234' },
};

// Cache tokens per role across ALL test files (globalThis) so the login
// rate-limiter isn't tripped by the many tests that need an authenticated caller.
const g = globalThis as unknown as { __tokens?: Record<string, string> };
g.__tokens ??= {};
export async function login(who: 'admin' | 'kasir'): Promise<string> {
  if (g.__tokens![who]) return g.__tokens![who]!;
  const res = await api.post('/v1/auth/login').send(CREDS[who]);
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  g.__tokens![who] = res.body.accessToken as string;
  return g.__tokens![who]!;
}

export function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}

let cachedCatalog: any = null;
export async function catalog(token: string): Promise<any> {
  if (cachedCatalog) return cachedCatalog;
  const res = await api.get('/v1/catalog').set(bearer(token));
  cachedCatalog = res.body;
  return cachedCatalog;
}

/** Resolve seeded ids used across many tests. */
export async function seedRefs(token: string) {
  const c = await catalog(token);
  const matcha = c.products.find((p: any) => p.name === 'Matcha Latte');
  const ukuran = matcha.modifierGroups.find((g: any) => g.name === 'Ukuran');
  const gula = matcha.modifierGroups.find((g: any) => g.name === 'Tingkat Gula');
  return {
    matchaLatteId: matcha.id,
    thaiTeaId: c.products.find((p: any) => p.name === 'Thai Tea').id,
    largeId: ukuran.modifiers.find((m: any) => m.name === 'Large').id,
    regulerId: ukuran.modifiers.find((m: any) => m.name === 'Reguler').id,
    normalId: gula.modifiers.find((m: any) => m.name === 'Normal').id,
    lessSugarId: gula.modifiers.find((m: any) => m.name === 'Less Sugar').id,
    categorySignatureId: c.categories.find((x: any) => x.name === 'Signature').id,
  };
}

let counter = 0;
/** Unique-ish client id / idempotency key per call (UUID-shaped). */
export function uid(): string {
  counter += 1;
  const n = counter.toString(16).padStart(12, '0');
  return `019f3700-0000-7000-8000-${n}`;
}
