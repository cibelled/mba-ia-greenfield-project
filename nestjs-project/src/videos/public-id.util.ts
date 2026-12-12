import { randomBytes } from 'node:crypto';

// 8 random bytes encode to exactly 11 base64url characters (64 bits):
// short, URL-safe and non-enumerable (phase-03-videos/TD-06). Uniqueness is enforced
// by the unique constraint on `public_id`; callers retry on collision.
const PUBLIC_ID_BYTES = 8;

export function generatePublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}
