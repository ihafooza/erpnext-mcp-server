import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockFetch, startServer, testConfig, unconfiguredConfig } from './helpers.js';

const BASE_ROUTES = {
  'GET /api/method/ping': { json: { message: 'pong' } },
  'GET /api/method/frappe.auth.get_logged_user': { json: { message: 'ops@erp.test' } },
  'GET /api/resource/Company': { json: { data: [{ name: 'Example Ltd' }] } },
  'POST /api/method/erp_mcp.api.health': { json: { message: { processes: [] } } },
};

const MUTATING = testConfig({
  allowMutations: true,
  restartAllowlist: ['frappe-web', 'frappe-worker-default'],
});

test('restart is refused by default, before any request leaves the process', async () => {
  const fetchImpl = mockFetch(BASE_ROUTES);
  const harness = await startServer({ fetchImpl });
  try {
    const { isError, text } = await harness.call('restart', { program: 'frappe-web' });
    assert.equal(isError, true);
    assert.match(text, /ERP_MCP_ALLOW_MUTATIONS/);
    assert.equal(fetchImpl.calls.length, 0);
  } finally {
    await harness.close();
  }
});

test('restart is refused when the allowlist is empty even with mutations on', async () => {
  const fetchImpl = mockFetch(BASE_ROUTES);
  const harness = await startServer({
    config: testConfig({ allowMutations: true, restartAllowlist: [] }),
    fetchImpl,
  });
  try {
    const { isError, text } = await harness.call('restart', { program: 'frappe-web' });
    assert.equal(isError, true);
    assert.match(text, /ALLOWLIST is empty/);
    assert.equal(fetchImpl.calls.length, 0);
  } finally {
    await harness.close();
  }
});

test('restart is refused for a program outside the allowlist', async () => {
  const fetchImpl = mockFetch(BASE_ROUTES);
  const harness = await startServer({ config: MUTATING, fetchImpl });
  try {
    const { isError, text } = await harness.call('restart', { program: 'nginx' });
    assert.equal(isError, true);
    assert.match(text, /not in ERP_MCP_RESTART_ALLOWLIST/);
    assert.match(text, /Allowed programs: frappe-web, frappe-worker-default/);
    assert.equal(fetchImpl.calls.length, 0);
  } finally {
    await harness.close();
  }
});

test('restart reaches the bridge for an allowlisted program when mutations are on', async () => {
  const fetchImpl = mockFetch({
    ...BASE_ROUTES,
    'POST /api/method/erp_mcp.api.restart': {
      json: { message: { program: 'frappe-worker-default', status: 'restarted', output: 'frappe-worker-default: stopped\nfrappe-worker-default: started' } },
    },
  });
  const harness = await startServer({ config: MUTATING, fetchImpl });
  try {
    const { data, isError } = await harness.call('restart', { program: 'frappe-worker-default' });
    assert.equal(isError, false);
    assert.equal(data.status, 'restarted');
    assert.equal(data.program, 'frappe-worker-default');
    const request = fetchImpl.calls.find((call) => call.path.endsWith('/erp_mcp.api.restart'));
    assert.deepEqual(request.body, { program: 'frappe-worker-default' });
  } finally {
    await harness.close();
  }
});

test('sql is refused by default even though it is read-only', async () => {
  const fetchImpl = mockFetch(BASE_ROUTES);
  const harness = await startServer({ fetchImpl });
  try {
    const { isError, text } = await harness.call('sql', { query: 'select name from tabCompany limit 1' });
    assert.equal(isError, true);
    assert.match(text, /ERP_MCP_ALLOW_MUTATIONS/);
    assert.equal(fetchImpl.calls.length, 0);
  } finally {
    await harness.close();
  }
});

for (const [label, query, expected] of [
  ['INSERT', 'insert into tabCompany (name) values ("x")', /only SELECT/],
  ['DELETE', 'delete from tabCompany where name = "x"', /only SELECT/],
  ['DROP', 'drop table tabCompany', /only SELECT/],
  ['two statements', 'select 1; drop table tabCompany', /single statement/],
  ['SELECT ... FOR UPDATE', 'select name from tabCompany for update', /not allowed/],
  ['SELECT ... INTO OUTFILE', "select name from tabCompany into outfile '/tmp/x'", /not allowed/],
  ['a CTE that writes', 'with x as (delete from tabCompany returning name) select * from x', /not allowed|only SELECT/],
]) {
  test(`sql refuses ${label} with mutations on`, async () => {
    const fetchImpl = mockFetch(BASE_ROUTES);
    const harness = await startServer({ config: MUTATING, fetchImpl });
    try {
      const { isError, text } = await harness.call('sql', { query });
      assert.equal(isError, true);
      assert.match(text, expected);
      assert.equal(fetchImpl.calls.length, 0, 'a refused query must not reach the site');
    } finally {
      await harness.close();
    }
  });
}

test('sql allows a real SELECT and clamps the row limit', async () => {
  const fetchImpl = mockFetch({
    ...BASE_ROUTES,
    'POST /api/method/erp_mcp.api.sql': {
      json: { message: { columns: ['name', 'grand_total'], rows: [['SO-1', 100], ['SO-2', 200]], row_count: 2, truncated: false } },
    },
  });
  const harness = await startServer({ config: testConfig({ ...MUTATING, maxSqlRows: 50 }), fetchImpl });
  try {
    const { data, isError } = await harness.call('sql', { query: 'select name, grand_total from `tabSales Order`', limit: 5000 });
    assert.equal(isError, false);
    assert.deepEqual(data.columns, ['name', 'grand_total']);
    assert.equal(data.row_count, 2);
    const request = fetchImpl.calls.find((call) => call.path.endsWith('/erp_mcp.api.sql'));
    assert.equal(request.body.limit, 50, 'the configured ceiling wins over the requested limit');
  } finally {
    await harness.close();
  }
});

test('sql does not trip on a writing word inside a string literal', async () => {
  const fetchImpl = mockFetch({
    ...BASE_ROUTES,
    'POST /api/method/erp_mcp.api.sql': { json: { message: { columns: [], rows: [], row_count: 0, truncated: false } } },
  });
  const harness = await startServer({ config: MUTATING, fetchImpl });
  try {
    const { isError } = await harness.call('sql', {
      query: "select name from `tabError Log` where error like '%update failed%' -- dropped rows",
    });
    assert.equal(isError, false);
  } finally {
    await harness.close();
  }
});

for (const bad of ['../../etc/passwd', '/etc/passwd', 'web.log/../../secret', 'logs/web.log']) {
  test(`logs rejects the path ${bad}`, async () => {
    const fetchImpl = mockFetch(BASE_ROUTES);
    const harness = await startServer({ fetchImpl });
    try {
      // The schema rejects it first; the guard in src/guard.js would reject it again.
      const { isError, text } = await harness.call('logs', { file: bad });
      assert.equal(isError, true);
      assert.match(text, /Invalid option|Invalid enum value|not an allowed log file/);
      assert.equal(fetchImpl.calls.length, 0, 'a rejected path must not reach the site');
    } finally {
      await harness.close();
    }
  });
}

test('a 403 from the site never echoes the API secret', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      'GET /api/method/ping': { json: { message: 'pong' } },
      'GET /api/method/frappe.auth.get_logged_user': {
        status: 403,
        json: { exception: 'frappe.exceptions.PermissionError: Not permitted' },
      },
      'GET /api/resource/Company': { json: { data: [] } },
      'POST /api/method/erp_mcp.api.health': { json: { message: { processes: [] } } },
    }),
  });
  try {
    const { text } = await harness.call('health');
    assert.doesNotMatch(text, /test-secret/);
    assert.match(text, /403/);
  } finally {
    await harness.close();
  }
});

test('a permission error on a read is a warning, not a false failure', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...BASE_ROUTES,
      'GET /api/resource/Company': { status: 403, json: { exception: 'frappe.exceptions.PermissionError' } },
    }),
  });
  try {
    const { data } = await harness.call('health');
    const database = data.checks.find((check) => check.id === 'database');
    assert.equal(database.status, 'warn');
    assert.equal(data.ok, false);
  } finally {
    await harness.close();
  }
});

test('missing credentials produce a readable error instead of a crash', async () => {
  const harness = await startServer({ config: unconfiguredConfig(), fetchImpl: mockFetch(BASE_ROUTES) });
  try {
    const { isError, text } = await harness.call('health');
    assert.equal(isError, false, 'health reports the problem as a failed check');
    assert.match(text, /ERP_MCP_API_KEY/);
  } finally {
    await harness.close();
  }
});
