import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signatureHeader, standardSignature, standardSignatureHeader, standardWebhookKey } from '../services/webhooks.js';

/**
 * S09: outbound webhooks are signed per Standard Webhooks. The published
 * vectors (docs/api/webhook-signature-vectors.json) were computed outside this
 * code base; one is the specification's own example. The server must produce
 * exactly those signatures, and a receiver following the spec must accept the
 * valid ones and refuse the rest.
 */

interface Vector { name: string; secrets: string[]; id: string; timestamp: number; body: string; signature: string; valid: boolean }
const file = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/api/webhook-signature-vectors.json', import.meta.url)), 'utf8')) as {
  vectors: Vector[];
  deprecated: { vectors: Array<{ name: string; secret: string; timestamp: number; body: string; header: string }> };
};

/** A receiver, written from the spec: any `v1,` signature that matches one secret. */
function receiverAccepts(secret: string, id: string, timestamp: number, body: string, header: string): boolean {
  const expected = Buffer.from(standardSignature(secret, id, timestamp, body), 'base64');
  return header
    .split(' ')
    .filter((part) => part.startsWith('v1,'))
    .some((part) => {
      const given = Buffer.from(part.slice(3), 'base64');
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
}

describe('S09 Standard Webhooks signature vectors', () => {
  it('has the specification example among them', () => {
    const spec = file.vectors.find((vector) => vector.name === 'standard-webhooks-spec-example')!;
    expect(spec.signature).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  for (const vector of file.vectors) {
    it(`${vector.name}: ${vector.valid ? 'the server signs it exactly so' : 'a receiver refuses it'}`, () => {
      const header = standardSignatureHeader(vector.secrets, vector.id, vector.timestamp, vector.body);
      if (vector.valid) {
        expect(header).toBe(vector.signature);
        for (const secret of vector.secrets) expect(receiverAccepts(secret, vector.id, vector.timestamp, vector.body, vector.signature)).toBe(true);
      } else {
        expect(header).not.toBe(vector.signature);
        for (const secret of vector.secrets) expect(receiverAccepts(secret, vector.id, vector.timestamp, vector.body, vector.signature)).toBe(false);
      }
    });
  }

  it('keys with the decoded secret bytes, whichever base64 alphabet the secret uses', () => {
    expect(standardWebhookKey('whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw')).toHaveLength(24);
    const bytes = Buffer.from(Array.from({ length: 32 }, (_, index) => 250 - index));
    expect(standardWebhookKey(`whsec_${bytes.toString('base64')}`).equals(bytes)).toBe(true);
    expect(standardWebhookKey(`whsec_${bytes.toString('base64url')}`).equals(bytes)).toBe(true);
  });

  it('still produces the deprecated Shark-Signature exactly (K-91)', () => {
    for (const vector of file.deprecated.vectors) {
      expect(signatureHeader([vector.secret], vector.timestamp, vector.body)).toBe(vector.header);
    }
  });
});
