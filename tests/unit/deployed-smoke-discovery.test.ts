import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const smokePath = fileURLToPath(new URL('../smoke.test.mjs', import.meta.url));
const hostedTools = [
  'visibility.check',
  'visibility.history',
  'visibility.compare',
  'visibility.citations',
  'visibility.observation_evidence',
  'visibility.content_gaps',
  'visibility.refresh',
];

function runSmoke(overrides: Record<string, string>) {
  return new Promise<{ code: number | string | null; output: string }>((resolve) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // Keep summary assertions independent of Node's default reporter.
    execFile(process.execPath, ['--test', '--test-reporter=tap', smokePath], {
      env: {
        ...env,
        GEO_SMOKE_MODE: 'discovery',
        GEO_BASE_URL: '',
        MCP_ACCESS_TOKEN: '',
        SEED_SECRET: '',
        SEED_BRAND_JSON: '',
        ...overrides,
      },
      timeout: 10_000,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code ?? null : 0, output: stdout + stderr });
    });
  });
}

async function withPreview(
  tools: string[],
  run: (base: string, requests: string[]) => Promise<void>,
  options: { stateless?: boolean; invalidInitialize?: boolean } = {},
) {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push(`${req.method} ${req.url}${body.method ? ' ' + body.method : ''}`);
    if (req.url === '/') return res.end('digestseo-mcp');
    if (req.url === '/healthz') return res.end('ok');
    if (req.url === '/authorize') {
      res.statusCode = 400;
      return res.end();
    }
    if (req.url === '/mcp') {
      if (req.headers.authorization !== 'Bearer synthetic-preview-token') {
        res.statusCode = 401;
        return res.end();
      }
      res.setHeader('content-type', 'application/json');
      if (!options.stateless) res.setHeader('mcp-session-id', 'synthetic-session');
      if (body.method === 'tools/list' && req.headers['mcp-session-id'] !== (options.stateless ? undefined : 'synthetic-session')) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32600, message: 'Unexpected session header' } }));
      }
      const result = body.method === 'tools/list'
        ? { tools: tools.map((name) => ({ name })) }
        : options.invalidInitialize ? {} : { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'synthetic', version: '1' } };
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    }
    res.statusCode = 401;
    return res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await run(`http://127.0.0.1:${address.port}`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('discovery rejects a preview missing the observation evidence tool', async () => {
  await withPreview(hostedTools.filter((name) => name !== 'visibility.observation_evidence'), async (base) => {
    const result = await runSmoke({ GEO_BASE_URL: base, MCP_ACCESS_TOKEN: 'synthetic-preview-token' });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /tools\/list missing tool 'visibility\.observation_evidence'/);
  });
});

test('discovery verifies all seven tools without calling admin or live scan endpoints', async () => {
  await withPreview(hostedTools, async (base, requests) => {
    const result = await runSmoke({
      GEO_BASE_URL: base,
      MCP_ACCESS_TOKEN: 'synthetic-preview-token',
      SEED_SECRET: 'synthetic-admin-secret',
      SEED_BRAND_JSON: 'not valid JSON',
    });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /# pass 5/);
    assert.match(result.output, /# skipped 10/);
    assert.deepEqual(requests, [
      'GET /', 'GET /healthz', 'GET /authorize',
      'POST /mcp initialize', 'POST /mcp initialize', 'POST /mcp tools/list',
    ]);
  });
});

test('discovery fails closed without an explicit preview URL or access token', async () => {
  const noUrl = await runSmoke({ MCP_ACCESS_TOKEN: 'synthetic-preview-token' });
  assert.equal(noUrl.code, 1, noUrl.output);
  assert.match(noUrl.output, /discovery requires GEO_BASE_URL/);
  const noToken = await runSmoke({ GEO_BASE_URL: 'http://127.0.0.1:1' });
  assert.equal(noToken.code, 1, noToken.output);
  assert.match(noToken.output, /discovery requires MCP_ACCESS_TOKEN/);
});

test('default full smoke retains the unauthenticated admin route check', async () => {
  await withPreview(hostedTools, async (base, requests) => {
    const result = await runSmoke({ GEO_SMOKE_MODE: '', GEO_BASE_URL: base, MCP_ACCESS_TOKEN: 'synthetic-preview-token' });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /# pass 6/);
    assert.match(result.output, /# skipped 9/);
    assert.ok(requests.includes('POST /admin/run-engine'));
  });
});


test('discovery accepts stateless MCP and omits the session header', async () => {
  await withPreview(hostedTools, async (base, requests) => {
    const result = await runSmoke({ GEO_BASE_URL: base, MCP_ACCESS_TOKEN: 'synthetic-preview-token' });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /# pass 5/);
    assert.ok(requests.includes('POST /mcp tools/list'));
  }, { stateless: true });
});

test('discovery rejects an invalid initialize envelope even when HTTP status is 200', async () => {
  await withPreview(hostedTools, async (base, requests) => {
    const result = await runSmoke({ GEO_BASE_URL: base, MCP_ACCESS_TOKEN: 'synthetic-preview-token' });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /MCP initialize did not return a protocol version/);
    assert.ok(!requests.includes('POST /mcp tools/list'));
  }, { stateless: true, invalidInitialize: true });
});
