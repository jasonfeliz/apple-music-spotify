import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { signDeveloperToken } from './apple.js';

test('Apple developer tokens are ES256 JWTs', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const now = 1_700_000_000;
  const token = signDeveloperToken({
    teamId: 'TEAMID1234',
    keyId: 'KEYID12345',
    privateKeyPem: pem,
    now,
  });
  const [headerPart, payloadPart, signaturePart] = token.split('.');
  const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString());
  assert.equal(header.alg, 'ES256');
  assert.equal(header.kid, 'KEYID12345');
  assert.equal(payload.iss, 'TEAMID1234');
  assert.equal(payload.iat, now);
  assert.equal(payload.exp, now + 12 * 60 * 60);
  const ok = crypto.verify(
    'SHA256',
    Buffer.from(`${headerPart}.${payloadPart}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signaturePart, 'base64url'),
  );
  assert.equal(ok, true);
});
