import test from 'node:test';
import assert from 'node:assert/strict';
import { readServerResponse, optionalWidget } from '../src/lib/server-response.ts';

function redirect(path) {
  throw new Error('redirect ' + path);
}

test('only an expired session returns null', async () => {
  assert.equal(await readServerResponse(new Response(null, { status: 401 }), redirect), null);
  await assert.rejects(
    readServerResponse(new Response(null, { status: 403 }), redirect),
    /redirect \/access-denied/
  );
  for (const status of [500, 502, 503, 504]) {
    await assert.rejects(
      readServerResponse(new Response(null, { status }), redirect),
      /Service unavailable/
    );
  }
});

test('invalid responses fail and valid empty lists survive', async () => {
  await assert.rejects(readServerResponse(new Response('invalid'), redirect), SyntaxError);
  await assert.rejects(
    readServerResponse(Response.json({ success: false }), redirect),
    /Invalid service/
  );
  const body = { success: true, data: { sessions: [] } };
  assert.deepEqual(await readServerResponse(Response.json(body), redirect), body);
});

test('widget failures are isolated and permission redirects propagate', async () => {
  const load = (response) => optionalWidget(() => readServerResponse(response, redirect));
  const ok = { success: true, data: { members: [] } };
  assert.deepEqual(
    await Promise.all([
      load(Response.json(ok)),
      load(new Response(null, { status: 503 })),
      load(new Response('broken')),
    ]),
    [ok, null, null]
  );
  await assert.rejects(load(new Response(null, { status: 403 })), /access-denied/);
  assert.equal(
    await optionalWidget(async () => {
      throw new DOMException('timeout', 'TimeoutError');
    }),
    null
  );
});
