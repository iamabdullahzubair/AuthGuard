import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { WebhooksClient } from '@/components/webhooks/WebhooksClient';
import { getServerProfile, serverApi } from '@/lib/server-api';

export const metadata: Metadata = { title: 'Webhooks' };

type Webhook = {
  id: string;
  url: string;
  customHeaderNames: string[];
  queryParamNames: string[];
  events: string[];
  isActive: boolean;
  deliveryCount: number;
  lastDeliveryAt: string | null;
  createdAt: string;
};

export default async function WebhooksPage() {
  const profile = await getServerProfile();
  if (!profile) redirect('/login');
  if (profile.member.isSuperAdmin || profile.member.role !== 'owner') redirect('/dashboard');
  const result = await serverApi<{ webhooks: Webhook[] }>('webhooks');
  const deliveries = await serverApi<{
    deliveries: Parameters<typeof WebhooksClient>[0]['initialDeliveries'];
    pagination: Parameters<typeof WebhooksClient>[0]['initialPagination'];
  }>('webhooks/deliveries?limit=20&offset=0');
  return (
    <WebhooksClient
      initialWebhooks={result?.data.webhooks || []}
      initialDeliveries={deliveries?.data.deliveries || []}
      initialPagination={
        deliveries?.data.pagination || { total: 0, limit: 20, offset: 0, hasMore: false }
      }
      initialError={
        !result ? 'Could not load webhooks. Check the V2 API connection and reload.' : ''
      }
    />
  );
}
