import { uuidv7 } from 'uuidv7';

/** Generate a time-ordered UUID v7 for primary keys. */
export function newId(): string {
  return uuidv7();
}
