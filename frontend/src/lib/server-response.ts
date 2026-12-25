import type { ApiEnvelope } from './api';

export async function readServerResponse<T>(response: Response, redirect: (path: string) => never) {
  if (response.status === 401) return null;
  if (response.status === 403) redirect('/access-denied');
  if (!response.ok) throw new ServiceError('Service unavailable');
  const envelope = (await response.json()) as ApiEnvelope<T>;
  if (envelope?.success !== true || envelope.data == null)
    throw new ServiceError('Invalid service response');
  return envelope;
}

export class ServiceError extends Error {}

export async function optionalWidget<T>(load: () => Promise<T>) {
  try {
    return await load();
  } catch (error) {
    // Keep Next.js redirects and other framework control flow intact.
    if (
      error instanceof ServiceError ||
      error instanceof SyntaxError ||
      (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name))
    ) {
      return null;
    }
    throw error;
  }
}
