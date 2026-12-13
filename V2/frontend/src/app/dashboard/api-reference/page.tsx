import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { DeveloperPortalClient } from '@/components/developer/DeveloperPortalClient';
import { getServerProfile } from '@/lib/server-api';

export const metadata: Metadata = { title: 'API reference' };

export default async function ApiReferencePage() {
  const profile = await getServerProfile();
  if (!profile) redirect('/login');
  if (profile.member.isSuperAdmin || profile.member.role !== 'owner') redirect('/dashboard');
  return <DeveloperPortalClient />;
}
