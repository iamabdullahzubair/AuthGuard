'use client';

export default function ServiceError() {
  return (
    <main role="alert" className="mx-auto max-w-lg px-6 py-24">
      <h1 className="text-2xl font-semibold">Unable to load this page</h1>
      <p className="my-4">Check your connection or try again in a moment.</p>
      <button
        className="rounded-lg bg-midnight px-4 py-2 text-white"
        onClick={() => window.location.reload()}
      >
        Retry
      </button>
    </main>
  );
}
