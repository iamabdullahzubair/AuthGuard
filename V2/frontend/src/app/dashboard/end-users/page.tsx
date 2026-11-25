import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { EndUsersClient } from '@/components/end-users/EndUsersClient';
import { getServerProfile, serverApi } from '@/lib/server-api';

export const metadata: Metadata = {
  title: 'End users',
};

type EndUser = {
  id: string;
  email: string;
  externalId: string | null;
  status: 'active' | 'disabled';
  twoFactorEnabled: boolean;
  activeDevices?: number;
  createdAt: string;
  updatedAt: string;
};

type Result = {
  users: EndUser[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
};

export default async function EndUsersPage() {
  const profile = await getServerProfile();
  if (!profile) redirect('/login');
  if (profile.member.isSuperAdmin || profile.member.role !== 'owner') {
    redirect('/dashboard');
  }

  const result = await serverApi<Result>('end-users?limit=50');

  return (
    <EndUsersClient
      users={result?.data.users || []}
      pagination={
        result?.data.pagination || {
          total: 0,
          limit: 50,
          offset: 0,
          hasMore: false,
        }
      }
      initialError={
        result
          ? ''
          : 'Could not load end users. Check the V2 API connection and reload.'
      }
    />
  );
}
