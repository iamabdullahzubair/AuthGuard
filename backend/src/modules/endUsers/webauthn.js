import crypto from 'node:crypto';

export const COSE_ALG_ES256 = -7;
export const COSE_ALG_RS256 = -257;
export const SUPPORTED_COSE_ALGS = Object.freeze([COSE_ALG_ES256, COSE_ALG_RS256]);
export const ALLOWED_TRANSPORTS = Object.freeze([
  'usb',
  'nfc',
  'ble',
  'smart-card',
  'hybrid',
  'internal',
]);
export const CHALLENGE_TTL_MS = 5 * 60_000;

const MAX_CBOR_BYTES = 64 * 1024;
const MAX_CBOR_DEPTH = 16;
const MAX_CBOR_ITEMS = 1024;

export class WebAuthnError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'WebAuthnError';
    this.code = code;
    this.status = status;
  }
}

export function generateChallenge() {
  return crypto.randomBytes(32).toString('base64url');
}

export function base64urlToBuffer(value, fieldName = 'value') {
  if (typeof value !== 'string' || value.length === 0) {
    throw new WebAuthnError('INVALID_BASE64URL', `${fieldName} must be a non-empty base64url string`);
  }
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) {
    throw new WebAuthnError('INVALID_BASE64URL', `${fieldName} is not valid base64url`);
  }
  return Buffer.from(value, 'base64url');
}

function timingSafeEqualBuffers(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b)) return false;
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function timingSafeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeTransports(raw) {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set(ALLOWED_TRANSPORTS);
  const out = [];
  for (const item of raw) {
    if (typeof item === 'string' && allowed.has(item) && !out.includes(item)) {
      out.push(item);
    }
  }
  return out;
}

export function sanitizePasskeyLabel(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 120);
}

export function formatCoseAlg(alg) {
  if (alg === COSE_ALG_ES256) return 'ES256';
  if (alg === COSE_ALG_RS256) return 'RS256';
  return 'UNKNOWN';
}

/**
 * Validate WebAuthn origin and RP ID.
 * Rejects non-HTTPS origins except http://localhost and http://127.0.0.1 for local development,
 * and requires rpId to be equal to or a dot-separated suffix of the origin's hostname.
 */
export function validateOriginAndRpId({ origin, rpId }) {
  if (typeof origin !== 'string' || origin.trim().length === 0) {
    throw new WebAuthnError('INVALID_ORIGIN', 'Origin is required');
  }
  if (typeof rpId !== 'string' || rpId.trim().length === 0) {
    throw new WebAuthnError('INVALID_RP_ID', 'rpId is required');
  }

  let parsed;
  try {
    parsed = new URL(origin.trim());
  } catch {
    throw new WebAuthnError('INVALID_ORIGIN', 'Origin must be a valid URL');
  }

  if (parsed.username || parsed.password) {
    throw new WebAuthnError('INVALID_ORIGIN', 'Origin must not contain credentials');
  }
  if (parsed.origin !== origin.trim()) {
    throw new WebAuthnError('INVALID_ORIGIN', 'Origin must not include path, query, or hash');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const isLocalhostHttp =
    parsed.protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');

  if (parsed.protocol !== 'https:' && !isLocalhostHttp) {
    throw new WebAuthnError(
      'INVALID_ORIGIN',
      'WebAuthn origin must use HTTPS (except localhost/127.0.0.1 for development)'
    );
  }

  const normalizedRpId = rpId.trim().toLowerCase().replace(/\.$/, '');
  if (
    !/^[a-z0-9.-]+$/.test(normalizedRpId) ||
    normalizedRpId.startsWith('.') ||
    normalizedRpId.includes('..')
  ) {
    throw new WebAuthnError('INVALID_RP_ID', 'rpId must be a valid domain name');
  }

  // Require at least two labels unless localhost/127.0.0.1
  if (
    normalizedRpId !== 'localhost' &&
    normalizedRpId !== '127.0.0.1' &&
    !normalizedRpId.includes('.')
  ) {
    throw new WebAuthnError('INVALID_RP_ID', 'rpId must be a valid registrable domain');
  }

  const exactMatch = hostname === normalizedRpId;
  const suffixMatch = hostname.endsWith(`.${normalizedRpId}`);
  if (!exactMatch && !suffixMatch) {
    throw new WebAuthnError(
      'RP_ID_ORIGIN_MISMATCH',
      'rpId must match or be a parent domain of the origin hostname'
    );
  }

  return {
    origin: parsed.origin,
    rpId: normalizedRpId,
  };
}

/**
 * Minimal strict CBOR decoder for WebAuthn attestationObject and COSE public keys.
 * Supports major types: uint (0), negint (1), bstr (2), tstr (3), array (4), map (5), simple/bool/null (7).
 * Rejects indefinite lengths, reserved additional info values, floats, excessive nesting,
 * excessive item counts, and oversized inputs to prevent DoS.
 */
export function decodeCborFirst(input, options = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const maxBytes = options.maxBytes ?? MAX_CBOR_BYTES;
  const maxDepth = options.maxDepth ?? MAX_CBOR_DEPTH;
  const maxItems = options.maxItems ?? MAX_CBOR_ITEMS;

  if (buf.length === 0) {
    throw new WebAuthnError('INVALID_CBOR', 'CBOR input is empty');
  }
  if (buf.length > maxBytes) {
    throw new WebAuthnError('INVALID_CBOR', 'CBOR input exceeds maximum allowed size');
  }

  let offset = 0;
  let itemCount = 0;

  function ensureAvailable(n) {
    if (offset + n > buf.length) {
      throw new WebAuthnError('INVALID_CBOR', 'Unexpected end of CBOR input');
    }
  }

  function readArg(additionalInfo) {
    if (additionalInfo < 24) return additionalInfo;
    if (additionalInfo === 24) {
      ensureAvailable(1);
      const val = buf.readUInt8(offset);
      offset += 1;
      return val;
    }
    if (additionalInfo === 25) {
      ensureAvailable(2);
      const val = buf.readUInt16BE(offset);
      offset += 2;
      return val;
    }
    if (additionalInfo === 26) {
      ensureAvailable(4);
      const val = buf.readUInt32BE(offset);
      offset += 4;
      return val;
    }
    if (additionalInfo === 27) {
      ensureAvailable(8);
      const val = buf.readBigUInt64BE(offset);
      offset += 8;
      if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new WebAuthnError('INVALID_CBOR', 'CBOR integer exceeds safe range');
      }
      return Number(val);
    }
    if (additionalInfo === 31) {
      throw new WebAuthnError('INVALID_CBOR', 'Indefinite-length CBOR items are not permitted');
    }
    throw new WebAuthnError('INVALID_CBOR', `Reserved CBOR additional info: ${additionalInfo}`);
  }

  function decodeItem(depth) {
    if (depth > maxDepth) {
      throw new WebAuthnError('INVALID_CBOR', 'CBOR nesting depth exceeded');
    }
    itemCount += 1;
    if (itemCount > maxItems) {
      throw new WebAuthnError('INVALID_CBOR', 'CBOR item count limit exceeded');
    }

    ensureAvailable(1);
    const initial = buf.readUInt8(offset);
    offset += 1;
    const major = initial >> 5;
    const additionalInfo = initial & 0x1f;

    switch (major) {
      case 0: // unsigned integer
        return readArg(additionalInfo);

      case 1: // negative integer: -1 - n
        return -1 - readArg(additionalInfo);

      case 2: {
        // byte string
        const len = readArg(additionalInfo);
        if (len > maxBytes) {
          throw new WebAuthnError('INVALID_CBOR', 'CBOR byte string exceeds limit');
        }
        ensureAvailable(len);
        const bytes = buf.subarray(offset, offset + len);
        offset += len;
        return Buffer.from(bytes);
      }

      case 3: {
        // text string
        const len = readArg(additionalInfo);
        if (len > maxBytes) {
          throw new WebAuthnError('INVALID_CBOR', 'CBOR text string exceeds limit');
        }
        ensureAvailable(len);
        const text = buf.subarray(offset, offset + len).toString('utf8');
        offset += len;
        return text;
      }

      case 4: {
        // array
        const len = readArg(additionalInfo);
        if (len > maxItems) {
          throw new WebAuthnError('INVALID_CBOR', 'CBOR array exceeds limit');
        }
        const arr = new Array(len);
        for (let i = 0; i < len; i += 1) {
          arr[i] = decodeItem(depth + 1);
        }
        return arr;
      }

      case 5: {
        // map (use Map to preserve integer keys and prevent prototype pollution)
        const len = readArg(additionalInfo);
        if (len > maxItems) {
          throw new WebAuthnError('INVALID_CBOR', 'CBOR map exceeds limit');
        }
        const map = new Map();
        for (let i = 0; i < len; i += 1) {
          const key = decodeItem(depth + 1);
          const value = decodeItem(depth + 1);
          if (map.has(key)) {
            throw new WebAuthnError('INVALID_CBOR', 'Duplicate CBOR map key');
          }
          map.set(key, value);
        }
        return map;
      }

      case 7: {
        // simple values only (false, true, null, undefined)
        if (additionalInfo === 20) return false;
        if (additionalInfo === 21) return true;
        if (additionalInfo === 22) return null;
        if (additionalInfo === 23) return undefined;
        throw new WebAuthnError(
          'INVALID_CBOR',
          `Unsupported CBOR simple/float value: ${additionalInfo}`
        );
      }

      default:
        throw new WebAuthnError('INVALID_CBOR', `Unsupported CBOR major type: ${major}`);
    }
  }

  const value = decodeItem(0);
  return { value, bytesRead: offset };
}

export function decodeCbor(input, options = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const { value, bytesRead } = decodeCborFirst(buf, options);
  if (bytesRead !== buf.length) {
    throw new WebAuthnError('INVALID_CBOR', 'Trailing bytes found after CBOR value');
  }
  return value;
}

function formatAaguid(buf) {
  const hex = buf.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Parse WebAuthn authenticatorData binary buffer.
 */
export function parseAuthenticatorData(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 37) {
    throw new WebAuthnError(
      'INVALID_AUTH_DATA',
      'authenticatorData must be at least 37 bytes long'
    );
  }

  const rpIdHash = buf.subarray(0, 32);
  const flagsByte = buf.readUInt8(32);
  const signCount = buf.readUInt32BE(33);

  const flags = {
    up: Boolean(flagsByte & 0x01), // User Present
    uv: Boolean(flagsByte & 0x04), // User Verified
    be: Boolean(flagsByte & 0x08), // Backup Eligibility
    bs: Boolean(flagsByte & 0x10), // Backup State
    at: Boolean(flagsByte & 0x40), // Attested Credential Data included
    ed: Boolean(flagsByte & 0x80), // Extension Data included
  };

  let offset = 37;
  let aaguid = null;
  let credentialId = null;
  let cosePublicKey = null;
  let extensions = null;

  if (flags.at) {
    if (buf.length < offset + 18) {
      throw new WebAuthnError(
        'INVALID_AUTH_DATA',
        'authenticatorData truncated in attested credential data header'
      );
    }
    aaguid = formatAaguid(buf.subarray(offset, offset + 16));
    offset += 16;

    const credIdLen = buf.readUInt16BE(offset);
    offset += 2;
    if (credIdLen === 0 || buf.length < offset + credIdLen) {
      throw new WebAuthnError(
        'INVALID_AUTH_DATA',
        'authenticatorData contains invalid credential ID length'
      );
    }
    credentialId = Buffer.from(buf.subarray(offset, offset + credIdLen));
    offset += credIdLen;

    const { value: keyMap, bytesRead } = decodeCborFirst(buf.subarray(offset));
    if (!(keyMap instanceof Map)) {
      throw new WebAuthnError('INVALID_COSE_KEY', 'COSE public key must be a CBOR map');
    }
    cosePublicKey = keyMap;
    offset += bytesRead;
  }

  if (flags.ed) {
    if (offset >= buf.length) {
      throw new WebAuthnError('INVALID_AUTH_DATA', 'Missing extension data indicated by ED flag');
    }
    const { value: extValue, bytesRead } = decodeCborFirst(buf.subarray(offset));
    extensions = extValue;
    offset += bytesRead;
  }

  if (offset !== buf.length) {
    throw new WebAuthnError('INVALID_AUTH_DATA', 'Unexpected trailing bytes in authenticatorData');
  }

  return {
    rpIdHash: Buffer.from(rpIdHash),
    flagsByte,
    flags,
    signCount,
    aaguid,
    credentialId,
    credentialIdBase64Url: credentialId ? credentialId.toString('base64url') : null,
    cosePublicKey,
    extensions,
  };
}

/**
 * Convert a COSE public key Map to DER-encoded SPKI using Node crypto.
 * Supports:
 *   - ES256 (kty: 2 EC2, alg: -7, crv: 1 P-256)
 *   - RS256 (kty: 3 RSA, alg: -257)
 */
export function coseKeyToSpki(coseMap) {
  if (!(coseMap instanceof Map)) {
    throw new WebAuthnError('INVALID_COSE_KEY', 'COSE public key must be a Map');
  }

  const kty = coseMap.get(1);
  const alg = coseMap.get(3);

  if (kty === 2 && alg === COSE_ALG_ES256) {
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1) {
      throw new WebAuthnError('UNSUPPORTED_COSE_ALG', `Unsupported EC curve: ${crv}`);
    }
    if (!Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) {
      throw new WebAuthnError('INVALID_COSE_KEY', 'ES256 key must include 32-byte x and y coordinates');
    }
    let keyObject;
    try {
      keyObject = crypto.createPublicKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: x.toString('base64url'),
          y: y.toString('base64url'),
        },
        format: 'jwk',
      });
    } catch {
      throw new WebAuthnError('INVALID_COSE_KEY', 'ES256 public key coordinates are invalid');
    }
    const spkiDer = keyObject.export({ type: 'spki', format: 'der' });
    return {
      alg: COSE_ALG_ES256,
      spkiDer,
      spkiBase64Url: spkiDer.toString('base64url'),
    };
  }

  if (kty === 3 && alg === COSE_ALG_RS256) {
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (
      !Buffer.isBuffer(n) ||
      n.length < 256 ||
      n[0] === 0 ||
      !Buffer.isBuffer(e) ||
      e.length === 0
    ) {
      throw new WebAuthnError(
        'INVALID_COSE_KEY',
        'RS256 key must include an unpadded n (>=2048-bit) and valid e'
      );
    }
    let keyObject;
    try {
      keyObject = crypto.createPublicKey({
        key: {
          kty: 'RSA',
          n: n.toString('base64url'),
          e: e.toString('base64url'),
        },
        format: 'jwk',
      });
    } catch {
      throw new WebAuthnError('INVALID_COSE_KEY', 'RS256 public key parameters are invalid');
    }
    const modulusLength = keyObject.asymmetricKeyDetails?.modulusLength ?? 0;
    if (modulusLength < 2048) {
      throw new WebAuthnError('INVALID_COSE_KEY', 'RS256 key modulus must be at least 2048 bits');
    }
    const spkiDer = keyObject.export({ type: 'spki', format: 'der' });
    return {
      alg: COSE_ALG_RS256,
      spkiDer,
      spkiBase64Url: spkiDer.toString('base64url'),
    };
  }

  throw new WebAuthnError(
    'UNSUPPORTED_COSE_ALG',
    `Unsupported COSE key type (${kty}) or algorithm (${alg}); only ES256 (-7) and RS256 (-257) are supported`
  );
}

export function verifyRpIdHash(rpIdHash, rpId) {
  if (!Buffer.isBuffer(rpIdHash) || rpIdHash.length !== 32) {
    throw new WebAuthnError('RP_ID_MISMATCH', 'Invalid RP ID hash length');
  }
  const expectedHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
  if (!timingSafeEqualBuffers(rpIdHash, expectedHash)) {
    throw new WebAuthnError('RP_ID_MISMATCH', 'Authenticator RP ID hash does not match expected rpId');
  }
  return true;
}

export function verifyClientDataJson(
  clientDataJSON,
  { expectedType, expectedChallenge, expectedOrigin }
) {
  const rawBuffer = base64urlToBuffer(clientDataJSON, 'clientDataJSON');
  let parsed;
  try {
    parsed = JSON.parse(rawBuffer.toString('utf8'));
  } catch {
    throw new WebAuthnError('INVALID_CLIENT_DATA', 'clientDataJSON is not valid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WebAuthnError('INVALID_CLIENT_DATA', 'clientDataJSON must be a JSON object');
  }

  if (parsed.type !== expectedType) {
    throw new WebAuthnError(
      'CLIENT_DATA_TYPE_MISMATCH',
      `Expected clientData type ${expectedType}, received ${String(parsed.type)}`
    );
  }

  if (
    typeof parsed.challenge !== 'string' ||
    !timingSafeEqualStrings(parsed.challenge, expectedChallenge)
  ) {
    throw new WebAuthnError('CHALLENGE_MISMATCH', 'WebAuthn challenge does not match');
  }

  if (typeof parsed.origin !== 'string' || parsed.origin !== expectedOrigin) {
    throw new WebAuthnError(
      'ORIGIN_MISMATCH',
      `Origin mismatch: expected ${expectedOrigin}, received ${String(parsed.origin)}`
    );
  }

  if (parsed.crossOrigin === true) {
    throw new WebAuthnError('CROSS_ORIGIN_REJECTED', 'Cross-origin WebAuthn ceremonies are not allowed');
  }

  return {
    clientData: parsed,
    clientDataHash: crypto.createHash('sha256').update(rawBuffer).digest(),
  };
}

function verifySignatureWithSpki({ spkiBase64Url, coseAlg, signedData, signature }) {
  if (!SUPPORTED_COSE_ALGS.includes(coseAlg)) {
    throw new WebAuthnError('UNSUPPORTED_COSE_ALG', `Unsupported passkey algorithm: ${coseAlg}`);
  }
  const spkiDer = base64urlToBuffer(spkiBase64Url, 'publicKeySpki');
  let publicKey;
  try {
    publicKey = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  } catch {
    throw new WebAuthnError('INVALID_PUBLIC_KEY', 'Stored passkey public key is invalid', 500);
  }
  return crypto.verify('sha256', signedData, { key: publicKey }, signature);
}

/**
 * Verify a WebAuthn registration (attestation) ceremony response.
 *
 * Supported attestation formats:
 *   - `none`: verifies clientDataJSON, attestationObject CBOR structure, authData, RP ID hash,
 *             UP (and optional UV) flags, and extracts the credential public key (ES256 / RS256).
 *   - `packed` (self-attestation, no x5c): additionally verifies attStmt.sig over
 *             `authData || SHA256(clientDataJSON)` using the credential's own public key.
 */
export function verifyRegistrationResponse({
  response,
  expectedChallenge,
  expectedOrigin,
  rpId,
  requireUserVerification = false,
}) {
  if (!response || typeof response !== 'object') {
    throw new WebAuthnError('INVALID_RESPONSE', 'Registration response object is required');
  }
  const nested = response.response && typeof response.response === 'object' ? response.response : response;
  const { clientDataJSON, attestationObject } = nested;
  if (!clientDataJSON || !attestationObject) {
    throw new WebAuthnError(
      'INVALID_RESPONSE',
      'Registration response must include clientDataJSON and attestationObject'
    );
  }

  const { clientDataHash } = verifyClientDataJson(clientDataJSON, {
    expectedType: 'webauthn.create',
    expectedChallenge,
    expectedOrigin,
  });

  const attestationBuf = base64urlToBuffer(attestationObject, 'attestationObject');
  const attestation = decodeCbor(attestationBuf);
  if (!(attestation instanceof Map)) {
    throw new WebAuthnError('INVALID_ATTESTATION', 'attestationObject must be a CBOR map');
  }

  const fmt = attestation.get('fmt');
  const attStmt = attestation.get('attStmt');
  const authDataBuf = attestation.get('authData');

  if (typeof fmt !== 'string' || !Buffer.isBuffer(authDataBuf)) {
    throw new WebAuthnError('INVALID_ATTESTATION', 'attestationObject missing fmt or authData');
  }

  const authData = parseAuthenticatorData(authDataBuf);
  verifyRpIdHash(authData.rpIdHash, rpId);

  if (!authData.flags.up) {
    throw new WebAuthnError('USER_NOT_PRESENT', 'Authenticator did not set User Present (UP) flag');
  }
  if (requireUserVerification && !authData.flags.uv) {
    throw new WebAuthnError('USER_NOT_VERIFIED', 'Authenticator did not set User Verified (UV) flag');
  }
  if (!authData.flags.at || !authData.credentialId || !authData.cosePublicKey) {
    throw new WebAuthnError(
      'MISSING_ATTESTED_CREDENTIAL',
      'Registration authenticatorData must contain attested credential data'
    );
  }

  const credentialId = authData.credentialIdBase64Url;
  if (typeof response.id === 'string' && response.id !== credentialId) {
    throw new WebAuthnError(
      'CREDENTIAL_ID_MISMATCH',
      'Response credential id does not match attested credential ID'
    );
  }
  if (typeof response.rawId === 'string') {
    const rawIdNormalized = base64urlToBuffer(response.rawId, 'rawId').toString('base64url');
    if (rawIdNormalized !== credentialId) {
      throw new WebAuthnError(
        'CREDENTIAL_ID_MISMATCH',
        'Response rawId does not match attested credential ID'
      );
    }
  }

  const { alg: coseAlg, spkiBase64Url: publicKeySpki } = coseKeyToSpki(authData.cosePublicKey);

  if (fmt === 'none') {
    // No attestation statement signature to verify.
  } else if (fmt === 'packed') {
    if (!(attStmt instanceof Map)) {
      throw new WebAuthnError('INVALID_ATTESTATION', 'packed attStmt must be a CBOR map');
    }
    if (attStmt.has('x5c')) {
      throw new WebAuthnError(
        'UNSUPPORTED_ATTESTATION_FORMAT',
        'packed attestation with x5c certificate chain is not supported; use attestation="none" or self-attestation'
      );
    }
    const stmtAlg = attStmt.get('alg');
    const stmtSig = attStmt.get('sig');
    if (stmtAlg !== coseAlg || !Buffer.isBuffer(stmtSig)) {
      throw new WebAuthnError(
        'INVALID_ATTESTATION',
        'packed self-attestation must match credential algorithm and include signature bytes'
      );
    }
    const signedData = Buffer.concat([authDataBuf, clientDataHash]);
    const valid = verifySignatureWithSpki({
      spkiBase64Url: publicKeySpki,
      coseAlg,
      signedData,
      signature: stmtSig,
    });
    if (!valid) {
      throw new WebAuthnError('INVALID_ATTESTATION_SIGNATURE', 'packed self-attestation signature failed');
    }
  } else {
    throw new WebAuthnError(
      'UNSUPPORTED_ATTESTATION_FORMAT',
      `Unsupported attestation format "${fmt}". Supported formats: none, packed (self-attestation).`
    );
  }

  return {
    verified: true,
    fmt,
    credentialId,
    publicKeySpki,
    coseAlg,
    signCount: authData.signCount,
    aaguid: authData.aaguid,
    backupEligible: authData.flags.be,
    backupState: authData.flags.bs,
    userVerified: authData.flags.uv,
    transports: sanitizeTransports(nested.transports ?? response.transports),
  };
}

/**
 * Verify a WebAuthn authentication (assertion) ceremony response.
 * Checks clientDataJSON, authenticatorData, RP ID hash, UP (and optional UV) flags,
 * cryptographic signature over `authenticatorData || SHA256(clientDataJSON)`, and
 * monotonic `signCount` for authenticator clone detection.
 */
export function verifyAuthenticationResponse({
  response,
  credential,
  expectedChallenge,
  expectedOrigin,
  rpId,
  requireUserVerification = false,
}) {
  if (!response || typeof response !== 'object') {
    throw new WebAuthnError('INVALID_RESPONSE', 'Authentication response object is required');
  }
  if (!credential || typeof credential !== 'object') {
    throw new WebAuthnError('PASSKEY_NOT_FOUND', 'Passkey credential is required', 404);
  }

  const nested = response.response && typeof response.response === 'object' ? response.response : response;
  const { clientDataJSON, authenticatorData, signature } = nested;
  if (!clientDataJSON || !authenticatorData || !signature) {
    throw new WebAuthnError(
      'INVALID_RESPONSE',
      'Authentication response must include clientDataJSON, authenticatorData, and signature'
    );
  }

  const { clientDataHash } = verifyClientDataJson(clientDataJSON, {
    expectedType: 'webauthn.get',
    expectedChallenge,
    expectedOrigin,
  });

  const authDataBuf = base64urlToBuffer(authenticatorData, 'authenticatorData');
  const signatureBuf = base64urlToBuffer(signature, 'signature');
  const authData = parseAuthenticatorData(authDataBuf);

  verifyRpIdHash(authData.rpIdHash, rpId);

  if (!authData.flags.up) {
    throw new WebAuthnError('USER_NOT_PRESENT', 'Authenticator did not set User Present (UP) flag');
  }
  if (requireUserVerification && !authData.flags.uv) {
    throw new WebAuthnError('USER_NOT_VERIFIED', 'Authenticator did not set User Verified (UV) flag');
  }

  const publicKeySpki = credential.public_key_spki ?? credential.publicKeySpki;
  const coseAlg = Number(credential.cose_alg ?? credential.coseAlg);
  const storedSignCount = Number(credential.sign_count ?? credential.signCount ?? 0);

  const signedData = Buffer.concat([authDataBuf, clientDataHash]);
  const valid = verifySignatureWithSpki({
    spkiBase64Url: publicKeySpki,
    coseAlg,
    signedData,
    signature: signatureBuf,
  });

  if (!valid) {
    throw new WebAuthnError('INVALID_SIGNATURE', 'Passkey assertion signature verification failed', 401);
  }

  // Clone detection: per WebAuthn spec, if either stored or incoming signCount > 0,
  // incoming signCount must be strictly greater than stored signCount.
  if (
    (storedSignCount > 0 || authData.signCount > 0) &&
    authData.signCount <= storedSignCount
  ) {
    throw new WebAuthnError(
      'PASSKEY_CLONE_DETECTED',
      'Passkey signature counter did not advance; possible cloned authenticator detected',
      403
    );
  }

  return {
    verified: true,
    newSignCount: authData.signCount,
    backupEligible: authData.flags.be,
    backupState: authData.flags.bs,
    userVerified: authData.flags.uv,
  };
}
