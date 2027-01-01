import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';

export function testConfig(overrides = {}) {
  return {
    url: 'http://erp.test',
    site: 'erp.test',
    apiKey: 'test-key',
    apiSecret: 'test-secret',
    allowMutations: false,
    restartAllowlist: [],
    timeoutMs: 5000,
    maxSqlRows: 200,
    bridgeModule: 'erp_mcp.api',
    ...overrides,
  };
}

/**
 * A fetch stand-in that records every request. Routes are matched on
 * "METHOD /path"; a missing route answers 404 the way Frappe would.
 */
export function mockFetch(routes = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const call = {
      url: String(url),
      path: decodeURIComponent(parsed.pathname),
      query: Object.fromEntries(parsed.searchParams.entries()),
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      body: options.body ? JSON.parse(options.body) : undefined,
    };
    calls.push(call);

    const route = routes[`${call.method} ${call.path}`] ?? routes[call.path];
    if (route === undefined) {
      return respond({ status: 404, json: { exception: `No mock route for ${call.method} ${call.path}` } });
    }
    if (typeof route === 'function') return respond(await route(call));
    return respond(route);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function respond(result) {
  const status = result.status ?? 200;
  const body = result.json === undefined ? '' : JSON.stringify(result.json);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: result.statusText ?? '',
    text: async () => body,
  };
}

export async function startServer({ config = testConfig(), fetchImpl = mockFetch() } = {}) {
  const { server, ctx } = createServer({ config, fetchImpl });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    ctx,
    fetchImpl,
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content?.[0]?.text ?? '';
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      return { data, text, isError: Boolean(result.isError) };
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}

/** Config with no credentials at all, to prove tools/list needs no site. */
export function unconfiguredConfig() {
  return loadConfig({});
}
