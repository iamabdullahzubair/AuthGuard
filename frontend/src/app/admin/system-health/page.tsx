import type { Metadata } from 'next';
import { serverApi } from '@/lib/server-api';
import { SystemHealthClient, type SystemHealth } from '@/components/admin/SystemHealthClient';

export const metadata: Metadata = { title: 'System health' };

export default async function SystemHealthPage() {
  const result = await serverApi<SystemHealth>('super-admin/system-health');
  return (
    <SystemHealthClient
      initialHealth={result?.data ?? null}
      initialError={
        result
          ? ''
          : 'Could not load system health. Check the API connection and database migration status.'
      }
    />
  );
}
