import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Verify an inbound webhook signature using HMAC-SHA256 over the raw request body.
 *
 * Two non-negotiables that trip people up:
 *  1. Hash the RAW bytes, not a re-serialised object — key ordering and whitespace
 *     differences silently break verification otherwise.
 *  2. Compare in constant time. A naive `a === b` leaks byte-position timing and is a
 *     real (if exotic) signature-forgery vector.
 */
export function verifyHmacSignature(rawBody: Buffer | string, signature: string, secret: string): boolean {
  if (!signature || !secret) return false;

  const expected = createHmac('sha256', secret)
    .update(typeof rawBody === 'string' ? Buffer.from(rawBody) : rawBody)
    .digest('hex');

  const provided = signature.startsWith('sha256=') ? signature.slice(7) : signature;

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Stable hash of a payload for durable idempotency bookkeeping. */
export function payloadHash(rawBody: Buffer | string): string {
  return createHmac('sha256', 'pesaledger-payload')
    .update(typeof rawBody === 'string' ? Buffer.from(rawBody) : rawBody)
    .digest('hex');
}
