import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ApiKeysClient } from '@/components/end-users/ApiKeysClient';
import { getServerProfile, serverApi } from '@/lib/server-api';

export const metadata: Metadata = {
  title: 'API keys',
};

type Key = {
  id: string;
  name: string;
  key_prefix: string;
  environment: string;
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
  scopes: string[];
  expires_at: string | null;
  is_expired: boolean;
  ip_allowlist?: string[];
  ipAllowlist?: string[];
  expiryStatus?: 'never' | 'active' | 'expiring_soon' | 'expired';
  daysUntilExpiry?: number | null;
  expiry_warning_sent_at?: string | null;
};

export default async function ApiKeysPage() {
  const profile = await getServerProfile();
  if (!profile) redirect('/login');
  if (profile.member.isSuperAdmin || profile.member.role !== 'owner') {
    redirect('/dashboard');
  }

  const result = await serverApi<{ keys: Key[] }>('api-keys');

  return (
    <ApiKeysClient
      keys={result?.data.keys || []}
      initialError={
        result ? '' : 'Could not load API keys. Check the V2 API connection and reload.'
      }
    />
  );
}
