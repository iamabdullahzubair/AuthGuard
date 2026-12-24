import type { Metadata } from 'next';
import { serverApi } from '@/lib/server-api';
import { type AuthenticationPolicy, BrandingClient } from '@/components/settings/BrandingClient';

export const metadata: Metadata = { title: 'Workspace settings' };

type Settings = {
  tenant: {
    authenticationPolicy: AuthenticationPolicy;
    name: string;
    branding: { issuerName?: string; primaryColor?: string; logoUrl?: string };
    verificationMode: 'number_choice';
  };
};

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
