import Link from 'next/link';

export default function AccessDenied() {
  return (
    <main className="mx-auto max-w-lg px-6 py-24">
      <h1 className="text-2xl font-semibold">Access denied</h1>
      <p className="my-4">Your account does not have permission to view this resource.</p>
      <Link href="/login" className="underline">
        Sign in with another account
      </Link>
    </main>
  );
}
