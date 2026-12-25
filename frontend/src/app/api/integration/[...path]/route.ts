import { NextRequest, NextResponse } from 'next/server';
import { getClientForwardHeaders } from '@/lib/client-context';

const backendBaseUrl = (process.env.V2_API_BASE_URL || 'http://127.0.0.1:3100').replace(/\/$/, '');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function error(status: number, message: string, code: string) {
  return NextResponse.json(
    { success: false, message, error: { code } },
    { status, headers: { 'Cache-Control': 'no-store' } }
  );
}

function allowedUpstreamPath(method: string, parts: string[]) {
  if (parts[0] === 'mobile') {
    if (method === 'POST' && parts.length === 2 && parts[1] === 'enrollments-complete') {
      return '/api/v2/end-users/enrollments/complete';
    }
    if (method === 'POST' && parts.length === 2 && parts[1] === 'push-respond') {
      return '/api/v2/end-users/push-login/respond';
    }
    if (method === 'POST' && parts.length === 2 && parts[1] === 'push-pending') {
      return '/api/v2/end-users/push-login/pending';
    }
    return null;
  }

  if (method === 'GET' && parts.length === 2 && parts[0] === 'users' && parts[1] === 'status') {
    return '/api/v2/integration/users/status';
  }
  if (
    method === 'GET' &&
    parts.length === 3 &&
    parts[0] === 'users' &&
    uuid.test(parts[1]) &&
    parts[2] === 'devices'
  ) {
    return `/api/v2/integration/users/${encodeURIComponent(parts[1])}/devices`;
  }
  if (method === 'POST' && parts.length === 1 && parts[0] === 'users')
    return '/api/v2/integration/users';
  if (method === 'DELETE' && parts.length === 2 && parts[0] === 'users' && uuid.test(parts[1])) {
    return `/api/v2/integration/users/${encodeURIComponent(parts[1])}`;
  }
  if (
    method === 'PATCH' &&
    parts.length === 3 &&
    parts[0] === 'users' &&
    uuid.test(parts[1]) &&
    parts[2] === 'status'
  )
    return `/api/v2/integration/users/${encodeURIComponent(parts[1])}/status`;
  if (
    method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'users' &&
    uuid.test(parts[1]) &&
    parts[2] === 'factor' &&
    parts[3] === 'reset'
  )
    return `/api/v2/integration/users/${encodeURIComponent(parts[1])}/factor/reset`;
  if (
    method === 'DELETE' &&
    parts.length === 4 &&
    parts[0] === 'users' &&
    uuid.test(parts[1]) &&
    parts[2] === 'devices' &&
    uuid.test(parts[3])
  )
    return `/api/v2/integration/users/${encodeURIComponent(parts[1])}/devices/${encodeURIComponent(parts[3])}`;
  if (
    method === 'POST' &&
    parts.length === 3 &&
    parts[0] === 'users' &&
    uuid.test(parts[1]) &&
    ['enrollments', 'push-login-challenges'].includes(parts[2])
  ) {
    return `/api/v2/integration/users/${encodeURIComponent(parts[1])}/${encodeURIComponent(parts[2])}`;
  }
  if (
    method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'users' &&
    uuid.test(parts[1]) &&
    ((parts[2] === 'enrollments' && parts[3] === 'verify') ||
      (parts[2] === 'totp' && parts[3] === 'verify'))
  ) {
    return `/api/v2/integration/users/${encodeURIComponent(parts[1])}/${encodeURIComponent(parts[2])}/${encodeURIComponent(parts[3])}`;
  }
  if (
    method === 'POST' &&
    parts.length === 3 &&
    parts[0] === 'push-login-challenges' &&
    uuid.test(parts[1]) &&
    parts[2] === 'poll'
  ) {
    return `/api/v2/integration/push-login-challenges/${encodeURIComponent(parts[1])}/poll`;
  }
  return null;
}

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const method = request.method.toUpperCase();
  const origin = request.headers.get('origin');
  // Nginx preserves the browser Host and sets the scheme before terminating TLS.
  // The standalone server's nextUrl can point at the internal container address.
  const host = request.headers.get('host') || request.nextUrl.host;
  const scheme = request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.slice(0, -1);
  if (method !== 'GET' && origin && origin !== `${scheme}://${host}`) {
    return error(403, 'Cross-origin request rejected.', 'ORIGIN_MISMATCH');
  }
  const path = (await context.params).path || [];
  const key = request.headers.get('x-api-key') || '';
  const upstreamPath = allowedUpstreamPath(method, path);
  if (!upstreamPath) {
    return error(
      404,
      'This API operation is not available in the integration console.',
      'ENDPOINT_NOT_AVAILABLE'
    );
  }
  const requiresKey = path[0] !== 'mobile';
  if (requiresKey && !/^agv2_(?:live|test)_[A-Za-z0-9_-]{40,60}$/.test(key)) {
    return error(400, 'Enter a valid V2 tenant API key.', 'API_KEY_FORMAT_INVALID');
  }
  const upstreamUrl = new URL(upstreamPath, backendBaseUrl);
  request.nextUrl.searchParams.forEach((value, name) =>
    upstreamUrl.searchParams.append(name, value)
  );

  let body: ArrayBuffer | undefined;
  if (method !== 'GET') {
    body = await request.arrayBuffer();
    if (body.byteLength > 32_768)
      return error(413, 'Request body exceeds the 32 KB console limit.', 'BODY_TOO_LARGE');
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      method,
      headers: getClientForwardHeaders(request.headers, {
        ...(requiresKey ? { 'X-API-Key': key } : {}),
        ...(request.headers.get('idempotency-key')
          ? { 'Idempotency-Key': request.headers.get('idempotency-key')! }
          : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      }),
      body,
      cache: 'no-store',
      redirect: 'manual',
    });
    const responseBody = await upstream.arrayBuffer();
    return new NextResponse(responseBody, {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return error(502, 'Could not reach the V2 API server.', 'UPSTREAM_UNAVAILABLE');
  }
}

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
