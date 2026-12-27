'use client';

import { useState } from 'react';
import { Check, Code2, Copy } from 'lucide-react';

type SdkLanguage = 'node' | 'python';

const NODE_SNIPPETS = {
  quickstart: `import { AuthGuardClient, AuthGuardError } from '@zunoo/authguard';

const authguard = new AuthGuardClient({
  apiKey: process.env.AUTHGUARD_API_KEY,
  baseUrl: process.env.AUTHGUARD_BASE_URL, // e.g. https://authguard.duckdns.org
});

// Auto-attaches X-API-Key and Idempotency-Key (UUID) on mutating requests
const user = await authguard.createUser({
  email: 'user@example.com',
  externalId: 'customer-user-123',
});

// Adaptive MFA: forward the real end-user context from your backend
try {
  const challenge = await authguard.createPushChallenge(user.user.id, {
    endUserContext: {
      ipAddress: req.ip,
      country: 'IN', // ISO-2 code
      locationLabel: 'Mumbai, IN',
      userAgent: req.headers['user-agent'],
      deviceFingerprint: req.body.deviceFingerprint,
    },
  });

  const status = await authguard.pollPushChallenge(challenge.challengeId, {
    challengeToken: challenge.challengeToken,
  });
} catch (err) {
  if (err instanceof AuthGuardError && err.status === 429) {
    console.log('Rate limited / cooldown, retry after:', err.retryAfterSeconds, 's');
  }
  throw err;
}`,
  mfaFeatures: `// Recovery code (scope: recovery:verify)
await authguard.verifyRecoveryCode(userId, { code: 'ABCD-EFGH-JKMN' });

// Trusted devices (scope: trusted_devices:manage)
const { deviceToken, id: deviceId } = await authguard.issueTrustedDevice(userId, {
  deviceLabel: 'Chrome on Windows',
});
const trustCheck = await authguard.verifyTrustedDevice(userId, { deviceToken });
await authguard.revokeTrustedDevice(userId, deviceId);

// Passkeys / WebAuthn (scope: passkeys:manage)
const regOptions = await authguard.getPasskeyRegistrationOptions(userId, {
  rpId: 'app.example.com',
  origin: 'https://app.example.com',
});
await authguard.verifyPasskeyRegistration(userId, {
  challengeId: regOptions.challengeId,
  response: browserAttestationResponse,
  deviceLabel: 'MacBook Touch ID',
});

const authOptions = await authguard.getPasskeyAuthenticationOptions(userId, {
  rpId: 'app.example.com',
  origin: 'https://app.example.com',
});
await authguard.verifyPasskeyAuthentication(userId, {
  challengeId: authOptions.challengeId,
  response: browserAssertionResponse,
});`,
  webhooks: `import { verifyWebhookSignature } from '@zunoo/authguard';

// Pass the RAW request body (Buffer or UTF-8 string), not parsed JSON
const isValid = verifyWebhookSignature({
  payload: rawBody,
  signature: req.headers['x-authguard-signature'],
  timestamp: req.headers['x-authguard-timestamp'],
  secret: process.env.AUTHGUARD_WEBHOOK_SECRET,
  toleranceSeconds: 300, // fail-closed 5 min replay window
});

if (!isValid) {
  return res.status(401).send('Invalid webhook signature');
}`,
};

const PYTHON_SNIPPETS = {
  quickstart: `import os
from authguard import AuthGuardClient, AuthGuardError

client = AuthGuardClient(
    api_key=os.environ["AUTHGUARD_API_KEY"],
    base_url=os.environ["AUTHGUARD_BASE_URL"],  # e.g. https://authguard.duckdns.org
)

# Auto-attaches X-API-Key and Idempotency-Key (UUID) on mutating requests
user = client.create_user(
    email="user@example.com",
    external_id="customer-user-123",
)

# Adaptive MFA: forward the real end-user context from your backend
try:
    challenge = client.create_push_challenge(
        user["user"]["id"],
        end_user_context={
            "ipAddress": user_ip,
            "country": "IN",  # ISO-2 code
            "locationLabel": "Mumbai, IN",
            "userAgent": user_agent,
            "deviceFingerprint": device_fp,
        },
    )
    status = client.poll_push_challenge(
        challenge["challengeId"],
        challenge_token=challenge["challengeToken"],
    )
except AuthGuardError as err:
    if err.status == 429:
        print(f"Rate limited / cooldown, retry after {err.retry_after_seconds}s")
    raise`,
  mfaFeatures: `# Recovery code (scope: recovery:verify)
client.verify_recovery_code(user_id, code="ABCD-EFGH-JKMN")

# Trusted devices (scope: trusted_devices:manage)
issued = client.issue_trusted_device(user_id, device_label="Chrome on Windows")
trust_check = client.verify_trusted_device(user_id, device_token=issued["deviceToken"])
client.revoke_trusted_device(user_id, issued["id"])

# Passkeys / WebAuthn (scope: passkeys:manage)
reg_options = client.get_passkey_registration_options(
    user_id,
    rp_id="app.example.com",
    origin="https://app.example.com",
)
client.verify_passkey_registration(
    user_id,
    challenge_id=reg_options["challengeId"],
    response=browser_attestation_response,
    device_label="MacBook Touch ID",
)

auth_options = client.get_passkey_authentication_options(
    user_id,
    rp_id="app.example.com",
    origin="https://app.example.com",
)
client.verify_passkey_authentication(
    user_id,
    challenge_id=auth_options["challengeId"],
    response=browser_assertion_response,
)`,
  webhooks: `import os
from authguard import verify_webhook_signature

# Pass the RAW request body (bytes or str), not parsed JSON
is_valid = verify_webhook_signature(
    payload=raw_body,
    signature=request.headers.get("X-AuthGuard-Signature"),
    timestamp=request.headers.get("X-AuthGuard-Timestamp"),
    secret=os.environ["AUTHGUARD_WEBHOOK_SECRET"],
    tolerance_seconds=300,  # fail-closed 5 min replay window
)

if not is_valid:
    return ("Invalid webhook signature", 401)`,
};

const REQUIRED_SCOPES = [
  { scope: 'users:read', usage: 'Get user status, list paired devices' },
  { scope: 'users:write', usage: 'Create user, start/rotate enrollment' },
  { scope: 'users:manage', usage: 'Enable/disable user, delete user, reset MFA, revoke device' },
  { scope: 'mfa:verify', usage: 'Verify enrollment & TOTP codes' },
  { scope: 'push:request', usage: 'Create & poll push login challenges' },
  { scope: 'recovery:verify', usage: 'Verify one-time backup recovery codes' },
  { scope: 'trusted_devices:manage', usage: 'Issue, verify & revoke trusted devices' },
  { scope: 'passkeys:manage', usage: 'Register & authenticate WebAuthn passkeys' },
];

function CodeBlock({
  title,
  code,
  id,
  copiedId,
  onCopy,
}: {
  title: string;
  code: string;
  id: string;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
}) {
  const isCopied = copiedId === id;
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <div className="flex items-center justify-between bg-[#f6f9f6] px-3 py-2">
        <span className="text-[11px] font-semibold text-ink">{title}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium text-muted transition hover:bg-white hover:text-ink"
        >
          {isCopied ? <Check size={12} className="text-[#1f7a54]" /> : <Copy size={12} />}
          {isCopied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto bg-midnight p-3.5 text-[11px] leading-5 text-[#d7eadf]">
        {code}
      </pre>
    </div>
  );
}

export function SdkDocsSection() {
  const [lang, setLang] = useState<SdkLanguage>('node');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const snippets = lang === 'node' ? NODE_SNIPPETS : PYTHON_SNIPPETS;

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((current) => (current === id ? null : current));
    }, 1800);
  };

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Code2 size={16} className="text-iris" />
          <div>
            <h2 className="text-[13px] font-semibold text-ink">
              Official SDKs (Zero Dependencies)
            </h2>
            <p className="mt-0.5 text-[11px] text-muted">
              Auto <code>Idempotency-Key</code>, typed <code>429 Retry-After</code> errors, and
              constant-time HMAC webhook verification.
            </p>
          </div>
        </div>
        <div className="inline-flex rounded-xl border border-line bg-mist p-1">
          <button
            type="button"
            onClick={() => setLang('node')}
            className={`rounded-lg px-3 py-1.5 text-[11px] font-semibold transition ${
              lang === 'node' ? 'bg-white text-iris shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            Node.js (20+)
          </button>
          <button
            type="button"
            onClick={() => setLang('python')}
            className={`rounded-lg px-3 py-1.5 text-[11px] font-semibold transition ${
              lang === 'python' ? 'bg-white text-iris shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            Python (3.10+)
          </button>
        </div>
      </div>

      <p className="mt-3 text-[11px] text-muted">
        {lang === 'node' ? (
          <>
            Install via <code>npm install @zunoo/authguard</code> (zero runtime dependencies).
          </>
        ) : (
          <>
            Source files live in <code>sdks/python/</code> (no external runtime packages required).
          </>
        )}{' '}
        Keep API keys strictly on your backend server.
      </p>

      <div className="mt-4 space-y-4">
        <CodeBlock
          id={`${lang}-quickstart`}
          title="1. Quickstart & Adaptive MFA (endUserContext)"
          code={snippets.quickstart}
          copiedId={copiedId}
          onCopy={handleCopy}
        />
        <CodeBlock
          id={`${lang}-mfa`}
          title="2. Recovery Codes, Trusted Devices & Passkeys"
          code={snippets.mfaFeatures}
          copiedId={copiedId}
          onCopy={handleCopy}
        />
        <CodeBlock
          id={`${lang}-webhooks`}
          title="3. Webhook Signature Verification (HMAC-SHA256)"
          code={snippets.webhooks}
          copiedId={copiedId}
          onCopy={handleCopy}
        />
      </div>

      <div className="mt-5 overflow-hidden rounded-xl border border-line">
        <div className="border-b border-line bg-[#f6f9f6] px-3 py-2 text-[11px] font-semibold text-ink">
          Required API Key Scopes (Least Privilege)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="bg-mist text-[10px] uppercase tracking-wider text-muted">
              <tr>
                <th className="px-3 py-2 font-semibold">Scope</th>
                <th className="px-3 py-2 font-semibold">Allows</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#edf2ee]">
              {REQUIRED_SCOPES.map((row) => (
                <tr key={row.scope}>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[10px] font-semibold text-iris">
                    {row.scope}
                  </td>
                  <td className="px-3 py-2 text-muted">{row.usage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
