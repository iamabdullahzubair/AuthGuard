import { readServerResponse, ServiceError } from './server-response';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { cookies, headers } from 'next/headers';
import { ApiEnvelope, AuthProfile } from './api';
import { getClientForwardHeaders } from './client-context';

const backendBaseUrl = (process.env.V2_API_BASE_URL || 'http://127.0.0.1:3100').replace(/\/$/, '');

export async function serverApi<T>(path: string): Promise<ApiEnvelope<T> | null> {
  const token = (await cookies()).get('authguard_session')?.value;
  if (!token) return null;

  const requestHeaders = getClientForwardHeaders(await headers(), {
    Authorization: `Bearer ${token}`,
  });

  const response = await fetch(`${backendBaseUrl}/api/v2/${path.replace(/^\//, '')}`, {
    headers: requestHeaders,
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  }).catch(() => {
    throw new ServiceError('Service unavailable');
  });
  const result = await readServerResponse<T>(response, redirect);
  if (!result && path !== 'auth/me') redirect('/login');
  return result;
}

export const getServerProfile = cache(async () => {
  const result = await serverApi<AuthProfile>('auth/me');
  if (result && !result.data.member?.id) throw new Error('Invalid session profile');
  return result?.data ?? null;
});
