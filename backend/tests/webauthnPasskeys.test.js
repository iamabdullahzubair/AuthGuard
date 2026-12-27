import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  COSE_ALG_ES256,
  COSE_ALG_RS256,
  WebAuthnError,
  coseKeyToSpki,
  decodeCbor,
  generateChallenge,
  parseAuthenticatorData,
  validateOriginAndRpId,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '../src/modules/endUsers/webauthn.js';

// Minimal CBOR encoder for constructing realistic test attestationObject and COSE keys.
function encodeCborHeader(major, value) {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value <= 0xff) return Buffer.from([(major << 5) | 24, value]);
  if (value <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(value, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(value, 1);
  return b;
}

function encodeCbor(value) {
  if (typeof value === 'number') {
    if (value >= 0) return encodeCborHeader(0, value);
    return encodeCborHeader(1, -1 - value);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([encodeCborHeader(2, value.length), value]);
  }
  if (typeof value === 'string') {
    const utf8 = Buffer.from(value, 'utf8');
    return Buffer.concat([encodeCborHeader(3, utf8.length), utf8]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([encodeCborHeader(4, value.length), ...value.map(encodeCbor)]);
  }
  if (value instanceof Map) {
    const chunks = [encodeCborHeader(5, value.size)];
    for (const [k, v] of value.entries()) {
      chunks.push(encodeCbor(k), encodeCbor(v));
    }
    return Buffer.concat(chunks);
  }
  if (typeof value === 'boolean') {
    return Buffer.from([value ? 0xf5 : 0xf4]);
  }
  if (value === null) {
    return Buffer.from([0xf6]);
  }
  throw new Error(`Unsupported test CBOR value type: ${typeof value}`);
}

function buildEcCoseKey(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  const map = new Map();
  map.set(1, 2); // kty: EC2
  map.set(3, COSE_ALG_ES256); // alg: ES256 (-7)
  map.set(-1, 1); // crv: P-256
  map.set(-2, Buffer.from(jwk.x, 'base64url'));
  map.set(-3, Buffer.from(jwk.y, 'base64url'));
  return map;
}

function buildRsaCoseKey(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  const map = new Map();
  map.set(1, 3); // kty: RSA
  map.set(3, COSE_ALG_RS256); // alg: RS256 (-257)
  map.set(-1, Buffer.from(jwk.n, 'base64url'));
  map.set(-2, Buffer.from(jwk.e, 'base64url'));
  return map;
}

function buildAuthData({ rpId, flags = 0x45, signCount = 0, aaguid, credentialId, coseKey }) {
  const rpIdHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
  const header = Buffer.alloc(5);
  header.writeUInt8(flags, 0);
  header.writeUInt32BE(signCount, 1);

  if (flags & 0x40) {
    const aaguidBuf = aaguid || Buffer.alloc(16, 0x11);
    const credIdLen = Buffer.alloc(2);
    credIdLen.writeUInt16BE(credentialId.length, 0);
    const coseBuf = encodeCbor(coseKey);
    return Buffer.concat([rpIdHash, header, aaguidBuf, credIdLen, credentialId, coseBuf]);
  }
  return Buffer.concat([rpIdHash, header]);
}

function buildClientDataJSON({ type, challenge, origin, crossOrigin = false }) {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin }), 'utf8').toString(
    'base64url'
  );
}

describe('validateOriginAndRpId', () => {
  it('accepts HTTPS origin with exact or parent rpId', () => {
    assert.deepEqual(
      validateOriginAndRpId({ origin: 'https://login.example.com', rpId: 'example.com' }),
      { origin: 'https://login.example.com', rpId: 'example.com' }
    );
    assert.deepEqual(
      validateOriginAndRpId({ origin: 'https://example.com', rpId: 'example.com' }),
      { origin: 'https://example.com', rpId: 'example.com' }
    );
  });

  it('accepts http://localhost and http://127.0.0.1 for local development', () => {
    assert.deepEqual(
      validateOriginAndRpId({ origin: 'http://localhost:3000', rpId: 'localhost' }),
      { origin: 'http://localhost:3000', rpId: 'localhost' }
    );
    assert.deepEqual(
      validateOriginAndRpId({ origin: 'http://127.0.0.1:4000', rpId: '127.0.0.1' }),
      { origin: 'http://127.0.0.1:4000', rpId: '127.0.0.1' }
    );
  });

  it('rejects non-HTTPS non-localhost origins and mismatched rpIds', () => {
    assert.throws(
      () => validateOriginAndRpId({ origin: 'http://example.com', rpId: 'example.com' }),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_ORIGIN'
    );
    assert.throws(
      () => validateOriginAndRpId({ origin: 'https://evil.com', rpId: 'example.com' }),
      (err) => err instanceof WebAuthnError && err.code === 'RP_ID_ORIGIN_MISMATCH'
    );
    assert.throws(
      () => validateOriginAndRpId({ origin: 'https://notexample.com', rpId: 'example.com' }),
      (err) => err instanceof WebAuthnError && err.code === 'RP_ID_ORIGIN_MISMATCH'
    );
  });
});

describe('decodeCbor', () => {
  it('decodes nested maps, arrays, ints, strings, bytes, and booleans', () => {
    const input = new Map([
      ['fmt', 'none'],
      ['neg', -7],
      ['ok', true],
      ['bytes', Buffer.from([1, 2, 3])],
      ['arr', [1, 2, null, false]],
    ]);
    const decoded = decodeCbor(encodeCbor(input));
    assert.equal(decoded.get('fmt'), 'none');
    assert.equal(decoded.get('neg'), -7);
    assert.equal(decoded.get('ok'), true);
    assert.deepEqual(decoded.get('bytes'), Buffer.from([1, 2, 3]));
    assert.deepEqual(decoded.get('arr'), [1, 2, null, false]);
  });

  it('rejects trailing bytes, indefinite lengths, and oversized nesting', () => {
    const valid = encodeCbor({ fmt: 'none' } instanceof Map ? new Map() : new Map([['a', 1]]));
    assert.throws(
      () => decodeCbor(Buffer.concat([valid, Buffer.from([0x00])])),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_CBOR'
    );
    // Indefinite-length map (major 5, additional info 31)
    assert.throws(
      () => decodeCbor(Buffer.from([0xbf, 0xff])),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_CBOR'
    );
    // Excessively nested arrays
    const deep = Buffer.concat([Buffer.alloc(20, 0x81), Buffer.from([0x00])]);
    assert.throws(
      () => decodeCbor(deep),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_CBOR'
    );
    // Duplicate map keys: { 1: 1, 1: 2 }
    const dupMap = Buffer.from([0xa2, 0x01, 0x01, 0x01, 0x02]);
    assert.throws(
      () => decodeCbor(dupMap),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_CBOR'
    );
  });
});

describe('WebAuthn registration and authentication ceremonies (ES256)', () => {
  const rpId = 'authguard.example';
  const origin = 'https://authguard.example';
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credentialIdBuf = crypto.randomBytes(24);
  const credentialId = credentialIdBuf.toString('base64url');
  const coseKey = buildEcCoseKey(publicKey);

  it('verifies a full registration response with fmt=none and extracts SPKI', () => {
    const challenge = generateChallenge();
    const authData = buildAuthData({
      rpId,
      flags: 0x01 | 0x04 | 0x08 | 0x10 | 0x40, // UP + UV + BE + BS + AT
      signCount: 0,
      credentialId: credentialIdBuf,
      coseKey,
    });
    const attestationObject = encodeCbor(
      new Map([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ])
    ).toString('base64url');
    const clientDataJSON = buildClientDataJSON({
      type: 'webauthn.create',
      challenge,
      origin,
    });

    const result = verifyRegistrationResponse({
      response: {
        id: credentialId,
        rawId: credentialId,
        response: {
          clientDataJSON,
          attestationObject,
          transports: ['internal', 'hybrid', 'bogus-transport'],
        },
      },
      expectedChallenge: challenge,
      expectedOrigin: origin,
      rpId,
      requireUserVerification: true,
    });

    assert.equal(result.verified, true);
    assert.equal(result.fmt, 'none');
    assert.equal(result.credentialId, credentialId);
    assert.equal(result.coseAlg, COSE_ALG_ES256);
    assert.equal(result.signCount, 0);
    assert.equal(result.backupEligible, true);
    assert.equal(result.backupState, true);
    assert.equal(result.userVerified, true);
    assert.deepEqual(result.transports, ['internal', 'hybrid']);
    assert.equal(
      result.publicKeySpki,
      publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
    );
  });

  it('verifies packed self-attestation registration response', () => {
    const challenge = generateChallenge();
    const authData = buildAuthData({
      rpId,
      flags: 0x01 | 0x04 | 0x40,
      signCount: 1,
      credentialId: credentialIdBuf,
      coseKey,
    });
    const clientDataJSON = buildClientDataJSON({
      type: 'webauthn.create',
      challenge,
      origin,
    });
    const clientDataHash = crypto
      .createHash('sha256')
      .update(Buffer.from(clientDataJSON, 'base64url'))
      .digest();
    const sig = crypto.sign('sha256', Buffer.concat([authData, clientDataHash]), privateKey);

    const attestationObject = encodeCbor(
      new Map([
        ['fmt', 'packed'],
        [
          'attStmt',
          new Map([
            ['alg', COSE_ALG_ES256],
            ['sig', sig],
          ]),
        ],
        ['authData', authData],
      ])
    ).toString('base64url');

    const result = verifyRegistrationResponse({
      response: { id: credentialId, response: { clientDataJSON, attestationObject } },
      expectedChallenge: challenge,
      expectedOrigin: origin,
      rpId,
    });
    assert.equal(result.verified, true);
    assert.equal(result.fmt, 'packed');
    assert.equal(result.signCount, 1);
  });

  it('verifies a valid ES256 authentication assertion and rejects tampered signatures', () => {
    const { spkiBase64Url } = coseKeyToSpki(coseKey);
    const credential = {
      public_key_spki: spkiBase64Url,
      cose_alg: COSE_ALG_ES256,
      sign_count: 5,
    };

    const challenge = generateChallenge();
    const authData = buildAuthData({ rpId, flags: 0x01 | 0x04, signCount: 6 });
    const clientDataJSON = buildClientDataJSON({
      type: 'webauthn.get',
      challenge,
      origin,
    });
    const clientDataHash = crypto
      .createHash('sha256')
      .update(Buffer.from(clientDataJSON, 'base64url'))
      .digest();
    const signature = crypto.sign('sha256', Buffer.concat([authData, clientDataHash]), privateKey);

    const ok = verifyAuthenticationResponse({
      response: {
        id: credentialId,
        response: {
          clientDataJSON,
          authenticatorData: authData.toString('base64url'),
          signature: signature.toString('base64url'),
        },
      },
      credential,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      rpId,
      requireUserVerification: true,
    });
    assert.equal(ok.verified, true);
    assert.equal(ok.newSignCount, 6);

    // Tampered signature must fail
    const badSig = Buffer.from(signature);
    badSig[badSig.length - 1] ^= 0xff;
    assert.throws(
      () =>
        verifyAuthenticationResponse({
          response: {
            id: credentialId,
            response: {
              clientDataJSON,
              authenticatorData: authData.toString('base64url'),
              signature: badSig.toString('base64url'),
            },
          },
          credential,
          expectedChallenge: challenge,
          expectedOrigin: origin,
          rpId,
        }),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_SIGNATURE'
    );
  });

  it('detects cloned authenticator when signCount regresses or fails to advance', () => {
    const { spkiBase64Url } = coseKeyToSpki(coseKey);
    const credential = {
      public_key_spki: spkiBase64Url,
      cose_alg: COSE_ALG_ES256,
      sign_count: 10,
    };

    const challenge = generateChallenge();
    const authData = buildAuthData({ rpId, flags: 0x01, signCount: 10 });
    const clientDataJSON = buildClientDataJSON({
      type: 'webauthn.get',
      challenge,
      origin,
    });
    const clientDataHash = crypto
      .createHash('sha256')
      .update(Buffer.from(clientDataJSON, 'base64url'))
      .digest();
    const signature = crypto.sign('sha256', Buffer.concat([authData, clientDataHash]), privateKey);

    assert.throws(
      () =>
        verifyAuthenticationResponse({
          response: {
            id: credentialId,
            response: {
              clientDataJSON,
              authenticatorData: authData.toString('base64url'),
              signature: signature.toString('base64url'),
            },
          },
          credential,
          expectedChallenge: challenge,
          expectedOrigin: origin,
          rpId,
        }),
      (err) => err instanceof WebAuthnError && err.code === 'PASSKEY_CLONE_DETECTED'
    );
  });

  it('rejects challenge mismatch, origin mismatch, RP ID mismatch, and missing UP flag', () => {
    const { spkiBase64Url } = coseKeyToSpki(coseKey);
    const credential = { public_key_spki: spkiBase64Url, cose_alg: COSE_ALG_ES256, sign_count: 0 };
    const challenge = generateChallenge();
    const authData = buildAuthData({ rpId, flags: 0x01, signCount: 1 });
    const clientDataJSON = buildClientDataJSON({ type: 'webauthn.get', challenge, origin });
    const clientDataHash = crypto
      .createHash('sha256')
      .update(Buffer.from(clientDataJSON, 'base64url'))
      .digest();
    const signature = crypto
      .sign('sha256', Buffer.concat([authData, clientDataHash]), privateKey)
      .toString('base64url');
    const baseResponse = {
      id: credentialId,
      response: {
        clientDataJSON,
        authenticatorData: authData.toString('base64url'),
        signature,
      },
    };

    // Challenge mismatch
    assert.throws(
      () =>
        verifyAuthenticationResponse({
          response: baseResponse,
          credential,
          expectedChallenge: generateChallenge(),
          expectedOrigin: origin,
          rpId,
        }),
      (err) => err instanceof WebAuthnError && err.code === 'CHALLENGE_MISMATCH'
    );

    // Origin mismatch
    assert.throws(
      () =>
        verifyAuthenticationResponse({
          response: baseResponse,
          credential,
          expectedChallenge: challenge,
          expectedOrigin: 'https://other.example',
          rpId,
        }),
      (err) => err instanceof WebAuthnError && err.code === 'ORIGIN_MISMATCH'
    );

    // RP ID mismatch
    assert.throws(
      () =>
        verifyAuthenticationResponse({
          response: baseResponse,
          credential,
          expectedChallenge: challenge,
          expectedOrigin: origin,
          rpId: 'other.example',
        }),
      (err) => err instanceof WebAuthnError && err.code === 'RP_ID_MISMATCH'
    );

    // Missing UP flag
    const noUpAuthData = buildAuthData({ rpId, flags: 0x00, signCount: 1 });
    const noUpSig = crypto
      .sign('sha256', Buffer.concat([noUpAuthData, clientDataHash]), privateKey)
      .toString('base64url');
    assert.throws(
      () =>
        verifyAuthenticationResponse({
          response: {
            id: credentialId,
            response: {
              clientDataJSON,
              authenticatorData: noUpAuthData.toString('base64url'),
              signature: noUpSig,
            },
          },
          credential,
          expectedChallenge: challenge,
          expectedOrigin: origin,
          rpId,
        }),
      (err) => err instanceof WebAuthnError && err.code === 'USER_NOT_PRESENT'
    );
  });
});

describe('COSE RS256 support', () => {
  it('converts an RS256 COSE key to SPKI DER', () => {
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const cose = buildRsaCoseKey(publicKey);
    const { alg, spkiBase64Url } = coseKeyToSpki(cose);
    assert.equal(alg, COSE_ALG_RS256);
    assert.equal(
      spkiBase64Url,
      publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
    );
  });

  it('rejects off-curve P-256 coordinates with WebAuthnError INVALID_COSE_KEY', () => {
    const offCurve = new Map([
      [1, 2],
      [3, COSE_ALG_ES256],
      [-1, 1],
      [-2, Buffer.alloc(32, 0x01)],
      [-3, Buffer.alloc(32, 0x01)],
    ]);
    assert.throws(
      () => coseKeyToSpki(offCurve),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_COSE_KEY'
    );
  });

  it('rejects zero-padded RS256 modulus with WebAuthnError INVALID_COSE_KEY', () => {
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    const paddedModulus = Buffer.concat([Buffer.from([0x00]), Buffer.from(jwk.n, 'base64url')]);
    const cose = new Map([
      [1, 3],
      [3, COSE_ALG_RS256],
      [-1, paddedModulus],
      [-2, Buffer.from(jwk.e, 'base64url')],
    ]);
    assert.throws(
      () => coseKeyToSpki(cose),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_COSE_KEY'
    );
  });

  it('rejects unsupported authenticatorData length', () => {
    assert.throws(
      () => parseAuthenticatorData(Buffer.alloc(10)),
      (err) => err instanceof WebAuthnError && err.code === 'INVALID_AUTH_DATA'
    );
  });
});
