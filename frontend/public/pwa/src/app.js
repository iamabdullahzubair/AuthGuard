import { registerServiceWorker, subscribeToPush } from './push.js';
import {
  getOrCreateEcdsaKeyPair,
  getOrCreateAesKey,
  saveAccount,
  getAccounts,
  deleteAccount,
} from './db.js';
import {
  encryptSecret,
  decryptSecret,
  signPayload,
} from './crypto.js';
import { generateTotp, getTotpRemainingSeconds } from './totp.js';
import { startCameraScanner, stopCameraScanner, decodeQrFromImageFile } from './scanner.js';

// State
let accounts = [];
let currentView = 'view-accounts';
let totpInterval = null;
let activeApprovalRequest = null;
let selectedApprovalNumber = null;

// UI Elements
const views = {
  accounts: document.getElementById('view-accounts'),
  scanner: document.getElementById('view-scanner'),
  approval: document.getElementById('view-approval'),
  settings: document.getElementById('view-settings'),
};

const navItems = {
  accounts: document.getElementById('nav-accounts'),
  scanner: document.getElementById('nav-scanner'),
  approval: document.getElementById('nav-approval'),
  settings: document.getElementById('nav-settings'),
};

const accountsListEl = document.getElementById('accounts-list');
const emptyAccountsEl = document.getElementById('empty-accounts');
const videoEl = document.getElementById('scanner-video');
const canvasEl = document.getElementById('scanner-canvas');
const fileInputEl = document.getElementById('qr-file-input');
const toastContainerEl = document.getElementById('toast-container');
const approvalBadgeEl = document.getElementById('approval-nav-badge');

// Toast Notification
export function showToast(message, type = 'info', duration = 3500) {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  toastContainerEl.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(20px)';
    setTimeout(() => toast.remove(), 250);
  }, duration);
}

// Navigation switcher
export function switchView(viewName) {
  currentView = `view-${viewName}`;
  Object.keys(views).forEach((key) => {
    if (views[key]) {
      views[key].classList.toggle('active', key === viewName);
    }
  });

  Object.keys(navItems).forEach((key) => {
    if (navItems[key]) {
      navItems[key].classList.toggle('active', key === viewName);
    }
  });

  if (viewName === 'scanner') {
    startScanning();
  } else {
    stopCameraScanner();
  }

  if (viewName === 'approval') {
    const approveBtn = document.getElementById('btn-approve-login');
    const denyBtn = document.getElementById('btn-deny-login');
    if (!activeApprovalRequest) {
      const titleEl = document.getElementById('approval-title');
      const subtextEl = document.getElementById('approval-subtext');
      const accountEl = document.getElementById('approval-account');
      const gridEl = document.getElementById('number-matching-grid');
      const wordContainerEl = document.getElementById('word-matching-container');

      if (titleEl) titleEl.textContent = 'No Pending Approvals';
      if (accountEl) accountEl.textContent = '';
      if (subtextEl) subtextEl.innerHTML = 'There are no active login challenges right now. When a login request is made, it will appear here automatically.';
      if (gridEl) gridEl.style.display = 'none';
      if (wordContainerEl) wordContainerEl.style.display = 'none';
      if (approveBtn) approveBtn.style.display = 'none';
      if (denyBtn) denyBtn.style.display = 'none';
    } else {
      if (approveBtn) approveBtn.style.display = '';
      if (denyBtn) denyBtn.style.display = '';
    }
  }

  if (viewName === 'settings') {
    loadSettingsData();
  }
}

// Bind navigation
Object.keys(navItems).forEach((key) => {
  if (navItems[key]) {
    navItems[key].addEventListener('click', () => switchView(key));
  }
});

const scanQrBtn = document.getElementById('btn-scan-qr-empty');
if (scanQrBtn) {
  scanQrBtn.addEventListener('click', () => switchView('scanner'));
}

// Initialize Application
async function initApp() {
  try {
    // 1. Register Service Worker
    await registerServiceWorker();

    // 2. Pre-generate / load keys
    await getOrCreateEcdsaKeyPair();
    await getOrCreateAesKey();

    // 3. Load accounts
    await refreshAccounts();

    // 4. Start 30-second TOTP loop
    startTotpTimer();

    // 5. Listen for push messages from Service Worker
    if (navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'PUSH_LOGIN_REQUEST') {
          const payload = event.data.payload;
          if (payload?.challenge_id && payload.api_base_url) {
            loadV2ApprovalRequest(payload.challenge_id, payload.api_base_url, payload);
          } else {
            handleIncomingLoginRequest(payload);
          }
        }
      });
    }

    // 6. Check URL search params for deep link e.g. /pwa/?request_id=xxx
    const params = new URLSearchParams(window.location.search);
    const v2ChallengeId = params.get('challenge_id');
    const v2ApiBaseUrl = params.get('api_base_url');
    if (v2ChallengeId && v2ApiBaseUrl) {
      loadV2ApprovalRequest(v2ChallengeId, v2ApiBaseUrl);
    }
    const deepRequestId = params.get('request_id');
    if (deepRequestId && !v2ChallengeId) {
      loadApprovalRequest(deepRequestId);
    }

    // 7. Start in-app polling for pending challenges (ensures instant approvals even if FCM is offline/laptop)
    startChallengePolling();
  } catch (err) {
    console.error('PWA Initialization error:', err);
    showToast(err.message, 'error');
  }
}

// In-app challenge polling loop
let challengePollInterval = null;

function startChallengePolling() {
  if (challengePollInterval) clearInterval(challengePollInterval);
  challengePollInterval = setInterval(async () => {
    // Only check if user has accounts and not currently reviewing an active request
    if (!accounts || accounts.length === 0 || activeApprovalRequest) return;
    for (const acc of accounts) {
      if (acc.type !== 'authguard_push' || acc.version === 2) continue;
      try {
        const serverUrl = acc.server || window.location.origin;
        const res = await fetch(`${serverUrl}/api/auth/challenge/pending?account=${encodeURIComponent(acc.account)}`);
        if (!res.ok) continue;
        const data = await res.json();
        if (data && data.pending && data.id) {
          handleIncomingLoginRequest(data);
          break;
        }
      } catch (e) {
        // Silently continue polling
      }
    }
  }, 2500);
}

// Refresh Accounts from IndexedDB
async function refreshAccounts() {
  accounts = await getAccounts();
  renderAccounts();
}

// Render Accounts List
async function renderAccounts() {
  if (!accountsListEl) return;

  if (accounts.length === 0) {
    accountsListEl.innerHTML = '';
    if (emptyAccountsEl) emptyAccountsEl.style.display = 'block';
    return;
  }

  if (emptyAccountsEl) emptyAccountsEl.style.display = 'none';

  const aesKey = await getOrCreateAesKey();
  const remainingSeconds = getTotpRemainingSeconds();
  const strokeDashoffset = (1 - remainingSeconds / 30) * 88; // 2 * PI * r (r=14) ~ 88

  let html = '';
  for (const acc of accounts) {
    let plainSecret = '';
    let totpCode = '------';
    try {
      plainSecret = await decryptSecret(aesKey, acc.encryptedSecret, acc.iv);
      totpCode = await generateTotp(plainSecret);
    } catch (e) {
      console.error('Decryption/TOTP error for account:', acc.id, e);
    }

    const formattedCode = `${totpCode.slice(0, 3)} ${totpCode.slice(3)}`;
    const isPushProtected = acc.type === 'authguard_push' || (acc.server && acc.deviceId);

    html += `
      <div class="account-card" data-account-id="${acc.id}">
        <div class="account-meta">
          <div>
            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 2px;">
              <span class="account-issuer">${acc.issuer || '2FA Account'}</span>
              ${
                isPushProtected
                  ? '<span class="badge" style="background: rgba(59, 130, 246, 0.15); color: #60a5fa; font-size: 0.65rem; padding: 2px 6px; border-radius: 4px; font-weight: 600;">🛡️ Push Protected</span>'
                  : '<span class="badge" style="background: rgba(148, 163, 184, 0.15); color: #94a3b8; font-size: 0.65rem; padding: 2px 6px; border-radius: 4px; font-weight: 600;">Standard TOTP</span>'
              }
            </div>
            <div class="account-email">${acc.account}</div>
          </div>
          <button class="btn-icon delete" title="Delete account" onclick="window.removeAccount('${acc.id}')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
        <div class="totp-row">
          <div class="totp-code" title="Click to copy" onclick="window.copyTotpCode('${totpCode}')">${formattedCode}</div>
          <div class="countdown-container">
            <svg class="countdown-circle" viewBox="0 0 36 36">
              <circle class="countdown-bg" cx="18" cy="18" r="14"></circle>
              <circle class="countdown-progress ${remainingSeconds <= 5 ? 'expiring' : ''}" 
                      cx="18" cy="18" r="14" 
                      stroke-dasharray="88" 
                      stroke-dashoffset="${strokeDashoffset}"></circle>
            </svg>
            <span class="countdown-text">${remainingSeconds}s</span>
          </div>
        </div>
      </div>
    `;
  }

  accountsListEl.innerHTML = html;
}

// Global copy helper
window.copyTotpCode = async (code) => {
  try {
    await navigator.clipboard.writeText(code);
    showToast(`Code copied to clipboard: ${code}`, 'success');
  } catch {
    showToast('Failed to copy to clipboard', 'error');
  }
};

// Global delete helper
window.removeAccount = async (id) => {
  if (confirm('Are you sure you want to remove this account from your Authenticator?')) {
    await deleteAccount(id);
    await refreshAccounts();
    showToast('Account removed', 'info');
  }
};

// Start 1-second interval to update countdown and refresh TOTP
function startTotpTimer() {
  if (totpInterval) clearInterval(totpInterval);
  totpInterval = setInterval(async () => {
    if (currentView === 'view-accounts' && accounts.length > 0) {
      await renderAccounts();
    }
  }, 1000);
}

// QR Code Scanning
function startScanning() {
  const scanStatusEl = document.getElementById('scan-status');
  if (scanStatusEl) scanStatusEl.textContent = 'Align QR code within the frame...';

  startCameraScanner(
    videoEl,
    canvasEl,
    async (decodedText) => {
      await handleQrEnrollment(decodedText);
    },
    (err) => {
      console.warn('Scanner error:', err);
      if (scanStatusEl) scanStatusEl.textContent = err.message;
      showToast(err.message, 'error');
    }
  );
}

// Helper to parse standard 2FA URI (otpauth://totp/...) used by Google, GitHub, Microsoft, etc.
function parseOtpAuthUri(uriString) {
  try {
    const raw = uriString.trim();
    if (!raw.toLowerCase().startsWith('otpauth://')) return null;

    const url = new URL(raw);
    const type = url.hostname.toLowerCase(); // 'totp' or 'hotp'
    let label = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    let issuer = url.searchParams.get('issuer') || '';
    let account = label;

    if (label.includes(':')) {
      const parts = label.split(':');
      if (!issuer) issuer = parts[0].trim();
      account = parts.slice(1).join(':').trim();
    }

    const secret = url.searchParams.get('secret');
    if (!secret) return null;

    return {
      type: 'standard_totp',
      secret: secret.trim().toUpperCase(),
      account: account || '2FA Account',
      issuer: issuer || 'Standard 2FA',
    };
  } catch {
    return null;
  }
}

// Process Enrolled QR code (Supports Standard 2FA QR & AuthGuard Dual QR)
async function handleQrEnrollment(qrRawString) {
  stopCameraScanner();
  const rawClean = (qrRawString || '').trim();
  const scanStatusEl = document.getElementById('scan-status');

  try {
    // -------------------------------------------------------------------
    // Case A: Standard 2FA QR Code (Google Authenticator, GitHub, AWS, etc.)
    // -------------------------------------------------------------------
    const otpAuthData = parseOtpAuthUri(rawClean);
    if (otpAuthData) {
      if (scanStatusEl) scanStatusEl.textContent = 'Adding Standard 2FA account...';
      showToast(`Adding standard 2FA for ${otpAuthData.issuer}...`, 'info');

      const aesKey = await getOrCreateAesKey();
      const encrypted = await encryptSecret(aesKey, otpAuthData.secret);

      const accountRecord = {
        id: `standard:${otpAuthData.issuer}:${otpAuthData.account}:${Date.now()}`,
        server: null,
        account: otpAuthData.account,
        issuer: otpAuthData.issuer,
        encryptedSecret: encrypted.ciphertextB64,
        iv: encrypted.ivB64,
        type: 'standard_totp',
        createdAt: Date.now(),
      };

      await saveAccount(accountRecord);
      await refreshAccounts();

      showToast(`Added ${otpAuthData.issuer} (${otpAuthData.account})!`, 'success', 4500);
      switchView('accounts');
      return;
    }

    // -------------------------------------------------------------------
    // Case B: AuthGuard Dual QR Code (Push + WebCrypto + TOTP)
    // -------------------------------------------------------------------
    let payload;
    try {
      payload = JSON.parse(rawClean);
    } catch {
      // Check if it's a raw base32 secret string e.g. "JBSWY3DPEHPK3PXP"
      if (/^[A-Z2-7]{16,64}$/i.test(rawClean.replace(/\s+/g, ''))) {
        const cleanSecret = rawClean.replace(/\s+/g, '').toUpperCase();
        const aesKey = await getOrCreateAesKey();
        const encrypted = await encryptSecret(aesKey, cleanSecret);

        const accountRecord = {
          id: `manual:${Date.now()}`,
          server: null,
          account: 'Manual Entry',
          issuer: 'Standard TOTP',
          encryptedSecret: encrypted.ciphertextB64,
          iv: encrypted.ivB64,
          type: 'standard_totp',
          createdAt: Date.now(),
        };

        await saveAccount(accountRecord);
        await refreshAccounts();
        showToast('Standard TOTP secret added!', 'success');
        switchView('accounts');
        return;
      }
      throw new Error('Unrecognized QR format. Please scan a standard 2FA (otpauth://) or AuthGuard QR.');
    }

    const {
      server,
      api_base_url: apiBaseUrl,
      version,
      enroll_token,
      secret,
      account,
      issuer,
    } = payload;
    if (!enroll_token || !secret || !account) {
      throw new Error('Invalid enrollment payload: missing enroll_token or secret.');
    }

    if (scanStatusEl) scanStatusEl.textContent = 'Enrolling device with AuthGuard server...';
    const serverUrl = server || window.location.origin;
    const isV2 = version === 2 && Boolean(apiBaseUrl);

    // 1. Subscribe to Web Push
    showToast('Subscribing to Push Notifications...', 'info');
    const pushSubscription = await subscribeToPush(serverUrl, {
      apiBaseUrl: isV2 ? apiBaseUrl : null,
      requirePush: isV2,
    });

    if (pushSubscription && pushSubscription.localFallback) {
      showToast('Push service unavailable on laptop; paired via live in-app sync!', 'info', 4500);
    }

    // 2. Get or create ECDSA key pair
    const keyRecord = await getOrCreateEcdsaKeyPair();

    // 3. Encrypt TOTP secret with non-extractable AES-GCM key and store in IndexedDB
    const aesKey = await getOrCreateAesKey();
    const encrypted = await encryptSecret(aesKey, secret);

    // 4. POST to /api/enroll/complete
    showToast('Registering device key with server...', 'info');
    const enrollmentUrl = isV2
      ? `${apiBaseUrl.replace(/\/$/, '')}/end-users/enrollments/complete`
      : `${serverUrl}/api/enroll/complete`;
    const enrollmentBody = {
      enroll_token,
      push_subscription: pushSubscription,
      public_key: keyRecord.jwk,
      device_name: `${navigator.platform || 'Device'} (${navigator.userAgent.slice(0, 30)}...)`,
    };
    if (isV2) enrollmentBody.totp_code = await generateTotp(secret);
    const enrollRes = await fetch(enrollmentUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(enrollmentBody),
    });

    const enrollData = await enrollRes.json();
    if (!enrollRes.ok || (isV2 && !enrollData.success)) {
      throw new Error(
        enrollData.message || enrollData.error?.message || enrollData.error || 'Server rejected enrollment.'
      );
    }

    // 5. Save account in IndexedDB
    const enrollResult = isV2 ? enrollData.data : enrollData;
    const accountRecord = {
      id: `${serverUrl}:${account}`,
      server: serverUrl,
      apiBaseUrl: isV2 ? apiBaseUrl : null,
      account,
      issuer: issuer || 'MyApp',
      encryptedSecret: encrypted.ciphertextB64,
      iv: encrypted.ivB64,
      deviceId: enrollResult.deviceId,
      userId: enrollResult.userId,
      version: isV2 ? 2 : 1,
      type: 'authguard_push',
      createdAt: Date.now(),
    };

    await saveAccount(accountRecord);
    await refreshAccounts();

    showToast('Enrolled successfully! Enter the current 6-digit code on the website to finish.', 'success', 6000);
    switchView('accounts');
  } catch (err) {
    console.error('Enrollment error:', err);
    showToast(err.message, 'error', 5000);
    if (scanStatusEl) scanStatusEl.textContent = `Error: ${err.message}`;
  }
}

// File upload QR fallback
if (fileInputEl) {
  fileInputEl.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      showToast('Decoding QR from image...', 'info');
      const text = await decodeQrFromImageFile(file);
      await handleQrEnrollment(text);
    } catch (err) {
      showToast(err.message, 'error', 6000);
    }
  });
}

// Handle Push Login Request
function handleIncomingLoginRequest(data) {
  if (data?.challenge_id) {
    data = { ...data, requestId: data.challenge_id, mode: 'number_choice' };
  }
  if (!data || !data.requestId) return;

  activeApprovalRequest = data;
  if (approvalBadgeEl) approvalBadgeEl.classList.add('active');

  showToast('Login approval request received!', 'info');
  loadApprovalRequest(data.requestId, data);
}

async function loadV2ApprovalRequest(challengeId, apiBaseUrl, pushData = {}) {
  try {
    let details = pushData;
    if (!details.nonce || !Array.isArray(details.options)) {
      const res = await fetch(
        `${apiBaseUrl.replace(/\/$/, '')}/end-users/push-login/${encodeURIComponent(challengeId)}`
      );
      const response = await res.json();
      if (!res.ok || !response.data) {
        throw new Error(response.message || response.error?.message || 'Login request expired.');
      }
      details = response.data;
    }
    const matchingAccount = accounts.find(
      (record) =>
        record.apiBaseUrl === apiBaseUrl &&
        (record.userId === details.userId || record.account === details.account)
    );
    handleIncomingLoginRequest({
      ...details,
      ...pushData,
      challenge_id: challengeId,
      api_base_url: apiBaseUrl,
      device_id: pushData.device_id || matchingAccount?.deviceId,
      mode: 'number_choice',
    });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// Load Approval Screen
async function loadApprovalRequest(requestId, initialData = null) {
  switchView('approval');
  if (approvalBadgeEl) approvalBadgeEl.classList.remove('active');

  let reqData = initialData;

  if (!reqData || !reqData.options) {
    try {
      const res = await fetch(`/api/auth/challenge/${requestId}`);
      if (!res.ok) throw new Error('Could not fetch request details.');
      reqData = await res.json();
    } catch (err) {
      showToast(err.message, 'error');
      return;
    }
  }

  activeApprovalRequest = reqData;
  selectedApprovalNumber = null;

  const titleEl = document.getElementById('approval-title');
  const accountEl = document.getElementById('approval-account');
  const subtextEl = document.getElementById('approval-subtext');
  const gridEl = document.getElementById('number-matching-grid');
  const wordContainerEl = document.getElementById('word-matching-container');
  const wordInputEl = document.getElementById('approval-word-input');
  const approveBtn = document.getElementById('btn-approve-login');
  const denyBtn = document.getElementById('btn-deny-login');

  if (approveBtn) approveBtn.style.display = '';
  if (denyBtn) denyBtn.style.display = '';

  if (titleEl) titleEl.textContent = 'Approve Login Attempt';
  if (accountEl) accountEl.textContent = reqData.account || 'Your Account';

  const mode = reqData.mode || 'number_choice';

  if (mode === 'one_click') {
    if (subtextEl) subtextEl.innerHTML = 'Tap <strong>Approve</strong> below to authenticate your login instantly.';
    if (gridEl) gridEl.style.display = 'none';
    if (wordContainerEl) wordContainerEl.style.display = 'none';
    if (approveBtn) approveBtn.disabled = false;

    if (approveBtn) {
      approveBtn.onclick = () => respondToLogin(requestId, 0, 'approve', null);
    }
  } else if (mode === 'word_input') {
    if (subtextEl) subtextEl.innerHTML = 'Type the <strong>verification word</strong> displayed on your screen:';
    if (gridEl) gridEl.style.display = 'none';
    if (wordContainerEl) {
      wordContainerEl.style.display = 'block';
      if (wordInputEl) {
        wordInputEl.value = '';
        wordInputEl.focus();
        wordInputEl.oninput = () => {
          if (approveBtn) approveBtn.disabled = wordInputEl.value.trim().length < 2;
        };
      }
    }
    if (approveBtn) {
      approveBtn.disabled = true;
      approveBtn.onclick = () => {
        const word = wordInputEl ? wordInputEl.value.trim().toUpperCase() : '';
        respondToLogin(requestId, 0, 'approve', word);
      };
    }
  } else {
    // Default: number_choice
    if (subtextEl) subtextEl.innerHTML = 'To prevent push fatigue attacks, select the matching <strong>2-digit number</strong> displayed on your login screen:';
    if (gridEl) gridEl.style.display = 'grid';
    if (wordContainerEl) wordContainerEl.style.display = 'none';
    if (approveBtn) approveBtn.disabled = true;

    // Render 3 number buttons
    const options = reqData.options || [42, 18, 93];
    gridEl.innerHTML = '';
    options.forEach((num) => {
      const btn = document.createElement('button');
      btn.className = 'number-btn';
      btn.textContent = num;
      btn.onclick = () => {
        document.querySelectorAll('.number-btn').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        selectedApprovalNumber = num;
        if (approveBtn) approveBtn.disabled = false;
      };
      gridEl.appendChild(btn);
    });

    if (approveBtn) {
      approveBtn.onclick = () => respondToLogin(requestId, selectedApprovalNumber, 'approve', null);
    }
  }

  if (denyBtn) {
    denyBtn.onclick = () => respondToLogin(requestId, 0, 'deny', null);
  }
}

// Respond to login approval request with ECDSA signature
async function respondToLogin(requestId, chosenNumber, decision, chosenWord = null) {
  try {
    const keyRecord = await getOrCreateEcdsaKeyPair();
    if (activeApprovalRequest?.challenge_id) {
      const request = activeApprovalRequest;
      if (!request.device_id) {
        throw new Error('This AuthGuard PWA device is not paired to the login account.');
      }
      const v2Decision = decision === 'approve' ? 'approved' : 'denied';
      const number = Number(chosenNumber || 0);
      const canonical = `AuthGuard-Push-Login\nv1\n${request.challenge_id}\n${request.nonce}\n${v2Decision}\n${number}\n${request.device_id}`;
      const signature = (await signPayload(keyRecord.privateKey, canonical))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      const apiBaseUrl = request.api_base_url.replace(/\/$/, '');
      const res = await fetch(`${apiBaseUrl}/end-users/push-login/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challenge_id: request.challenge_id,
          device_id: request.device_id,
          decision: v2Decision,
          chosen_number: number,
          signature,
        }),
      });
      const result = await res.json();
      if (!res.ok) {
        throw new Error(result.message || result.error?.message || 'Server rejected response');
      }
      if (result.data.status === 'denied' && decision === 'approve') {
        showToast('The selected number did not match. Sign-in was denied.', 'error', 5000);
      } else {
        showToast(decision === 'approve' ? 'Login approved.' : 'Login denied.', 'success', 4000);
      }
      activeApprovalRequest = null;
      switchView('accounts');
      return;
    }
    const timestamp = Date.now();

    // Canonical payload structure:
    // { request_id, chosen_number, decision, timestamp }
    const canonicalPayload = JSON.stringify({
      request_id: requestId,
      chosen_number: Number(chosenNumber || 0),
      decision,
      timestamp,
    });

    showToast('Signing approval with hardware-backed key...', 'info');
    const signature = await signPayload(keyRecord.privateKey, canonicalPayload);

    const res = await fetch('/api/auth/challenge/respond', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeId: requestId,
        request_id: requestId,
        chosen_number: Number(chosenNumber || 0),
        chosen_word: chosenWord || undefined,
        decision,
        timestamp,
        signature,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Server rejected response');
    }

    if (decision === 'approve') {
      showToast('Login Approved Successfully!', 'success', 4000);
    } else {
      showToast('Login Denied.', 'info', 4000);
    }

    activeApprovalRequest = null;
    switchView('accounts');
  } catch (err) {
    console.error('Approval respond error:', err);
    showToast(err.message, 'error', 4500);
  }
}

// Settings Screen
async function loadSettingsData() {
  const notifStatusEl = document.getElementById('setting-notif-status');
  const keyThumbprintEl = document.getElementById('setting-key-thumbprint');
  const notifBtn = document.getElementById('btn-enable-notif');

  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  if (notifStatusEl) {
    notifStatusEl.textContent = perm.toUpperCase();
    notifStatusEl.className = `badge ${perm === 'granted' ? 'badge-green' : perm === 'denied' ? 'badge-red' : 'badge-yellow'}`;
  }

  if (notifBtn) {
    notifBtn.style.display = perm === 'granted' ? 'none' : 'block';
    notifBtn.onclick = async () => {
      try {
        await subscribeToPush();
        loadSettingsData();
        showToast('Push notifications enabled!', 'success');
      } catch (e) {
        showToast(e.message, 'error');
      }
    };
  }

  try {
    const keyRecord = await getOrCreateEcdsaKeyPair();
    if (keyRecord && keyRecord.jwk && keyThumbprintEl) {
      keyThumbprintEl.textContent = `P-256 (x: ${keyRecord.jwk.x?.slice(0, 10)}...)`;
    }
  } catch {
    if (keyThumbprintEl) keyThumbprintEl.textContent = 'None';
  }
}

// Danger Zone: Clear App Data
const clearDataBtn = document.getElementById('btn-clear-data');
if (clearDataBtn) {
  clearDataBtn.addEventListener('click', async () => {
    if (confirm('Warning: This will clear all accounts and keys stored in this Authenticator PWA. Continue?')) {
      indexedDB.deleteDatabase('AuthenticatorPwaDB');
      accounts = [];
      await renderAccounts();
      showToast('All local authenticator data cleared.', 'info');
      switchView('accounts');
    }
  });
}

// Run bootstrap
initApp();

