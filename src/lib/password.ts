import argon2 from 'argon2';

const OPTS: argon2.Options = { type: argon2.argon2id };

export function hashSecret(plain: string): Promise<string> {
  return argon2.hash(plain, OPTS);
}

export function verifySecret(hash: string, plain: string): Promise<boolean> {
  return argon2.verify(hash, plain).catch(() => false);
}
