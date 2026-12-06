import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import test from 'node:test';

import {
  PROVIDER_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
} from '../../src/core/fetch.js';

test('provider fetch timeout stays bounded and aborts a stalled request', async (t) => {
  assert.equal(PROVIDER_REQUEST_TIMEOUT_MS, 90_000);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_input, init) => {
    return new Promise((_resolve, reject) => {
      const signal = init?.signal;
      assert.ok(signal, 'fetchWithTimeout must attach an AbortSignal');

      const rejectFromSignal = () => reject(signal.reason);
      if (signal.aborted) {
        rejectFromSignal();
      } else {
        signal.addEventListener('abort', rejectFromSignal, { once: true });
      }
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const keepAlive = setTimeout(() => {}, 100);
  t.after(() => clearTimeout(keepAlive));

  await assert.rejects(fetchWithTimeout('https://example.test', {}, 10), (error) => {
    return error instanceof DOMException && error.name === 'TimeoutError';
  });
});

test('provider fetch timeout preserves an earlier caller cancellation', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_input, init) => {
    return new Promise((_resolve, reject) => {
      const signal = init?.signal;
      assert.ok(signal, 'fetchWithTimeout must attach an AbortSignal');

      const rejectFromSignal = () => reject(signal.reason);
      if (signal.aborted) {
        rejectFromSignal();
      } else {
        signal.addEventListener('abort', rejectFromSignal, { once: true });
      }
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const controller = new AbortController();
  const request = fetchWithTimeout(
    'https://example.test',
    { signal: controller.signal },
    1_000,
  );
  controller.abort(new DOMException('cancelled by caller', 'AbortError'));

  await assert.rejects(request, (error) => {
    return error instanceof DOMException && error.name === 'AbortError';
  });
});

test('provider fetch refuses redirects without forwarding credentials or request bodies', async (t) => {
  async function listen(handler: RequestListener): Promise<string> {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return `http://127.0.0.1:${address.port}`;
  }

  let redirectedRequests = 0;
  const destination = await listen((request, response) => {
    redirectedRequests++;
    request.resume();
    response.end('unexpected redirect');
  });
  const provider = await listen((request, response) => {
    request.resume();
    if (request.url === '/direct') {
      response.end('ok');
      return;
    }
    response.writeHead(307, { Location: `${destination}/redirected` });
    response.end();
  });

  const direct = await fetchWithTimeout(`${provider}/direct`, {}, 5_000);
  assert.equal(await direct.text(), 'ok');

  const request = {
    method: 'POST',
    headers: { 'x-api-key': 'synthetic-test-key' },
    body: 'synthetic prompt',
  };
  await assert.rejects(fetchWithTimeout(`${provider}/redirect`, request, 5_000), TypeError);
  await assert.rejects(fetchWithTimeout(`${provider}/redirect`, {
    ...request, redirect: 'follow',
  }, 5_000), TypeError);
  assert.equal(redirectedRequests, 0);
});
