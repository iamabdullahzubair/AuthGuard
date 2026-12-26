import type { Metadata } from 'next';
import { serverApi } from '@/lib/server-api';
import { type TenantSettings, BrandingClient } from '@/components/settings/BrandingClient';

export const metadata: Metadata = { title: 'Workspace settings' };

type Settings = { tenant: TenantSettings };

export default async function BrandingPage() {
  const result = await serverApi<Settings>('tenant/settings');
  return (
    <BrandingClient
      tenant={result?.data.tenant ?? null}
      initialError={
        result ? '' : 'Could not load workspace settings. Check the V2 API connection and reload.'
      }
    />
  );
}
