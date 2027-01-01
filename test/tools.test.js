import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockFetch, startServer, testConfig, unconfiguredConfig } from './helpers.js';

const HEALTHY_ROUTES = {
  'GET /api/method/ping': { json: { message: 'pong' } },
  'GET /api/method/frappe.auth.get_logged_user': { json: { message: 'ops@erp.test' } },
  'GET /api/resource/Company': { json: { data: [{ name: 'Example Ltd' }] } },
  'POST /api/method/erp_mcp.api.health': {
    json: { message: { processes: [{ program: 'frappe-web', status: 'RUNNING' }] } },
  },
  'POST /api/method/erp_mcp.api.backup_status': {
    json: {
      message: {
        newest: { file: '20270101_030000-erp-test-database.sql.gz', size_bytes: 1048576, modified: '2027-01-01 03:00:00' },
        count: 7,
        age_hours: 17.5,
        threshold_hours: 24,
        disk: { total_bytes: 100000000000, free_bytes: 40000000000, used_pct: 60 },
      },
    },
  },
};

test('tools/list returns the nine tools without contacting a site', async () => {
  const fetchImpl = mockFetch({});
  const harness = await startServer({ config: unconfiguredConfig(), fetchImpl });
  try {
    const { tools } = await harness.client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      'alerts',
      'backup_status',
      'catalog',
      'diagnose',
      'health',
      'logs',
      'orders',
      'restart',
      'sql',
    ]);
    assert.equal(fetchImpl.calls.length, 0, 'listing tools must not call the site');
    for (const tool of tools) {
      assert.ok(tool.description && tool.description.length > 20, `${tool.name} needs a description`);
    }
  } finally {
    await harness.close();
  }
});

test('health reports four passing checks', async () => {
  const harness = await startServer({ fetchImpl: mockFetch(HEALTHY_ROUTES) });
  try {
    const { data, isError } = await harness.call('health');
    assert.equal(isError, false);
    assert.equal(data.ok, true);
    assert.equal(data.checks.length, 4);
    assert.deepEqual(data.checks.map((check) => check.status), ['ok', 'ok', 'ok', 'ok']);
    assert.match(data.checks[1].detail, /ops@erp\.test/);
    assert.match(data.checks[3].detail, /1 program\(s\) running/);
  } finally {
    await harness.close();
  }
});

test('health stays honest when the site is unreachable', async () => {
  const fetchImpl = mockFetch({
    'GET /api/method/ping': () => {
      const error = new Error('fetch failed');
      error.cause = { code: 'ECONNREFUSED' };
      throw error;
    },
  });
  const harness = await startServer({ fetchImpl });
  try {
    const { data, isError } = await harness.call('health');
    assert.equal(isError, false);
    assert.equal(data.ok, false);
    assert.equal(data.checks[0].status, 'fail');
    assert.match(data.checks[0].detail, /ECONNREFUSED/);
    assert.equal(data.checks[1].status, 'unknown');
  } finally {
    await harness.close();
  }
});

test('health marks the bridge checks unknown when it is not installed', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'POST /api/method/erp_mcp.api.health': { status: 404, json: { exception: 'frappe.exceptions.DoesNotExistError' } },
    }),
  });
  try {
    const { data } = await harness.call('health');
    const processes = data.checks.find((check) => check.id === 'processes');
    assert.equal(processes.status, 'unknown');
    assert.match(processes.detail, /not installed/);
  } finally {
    await harness.close();
  }
});

test('diagnose ranks findings by severity and gives a next step', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'POST /api/method/erp_mcp.api.health': {
        json: {
          message: {
            processes: [
              { program: 'frappe-web', status: 'RUNNING' },
              { program: 'frappe-worker-default', status: 'FATAL' },
            ],
          },
        },
      },
      'POST /api/method/erp_mcp.api.backup_status': {
        json: {
          message: {
            newest: { file: 'old.sql.gz', size_bytes: 1024, modified: '2026-12-28 03:00:00' },
            count: 1,
            age_hours: 96,
            threshold_hours: 24,
            disk: { total_bytes: 1, free_bytes: 1, used_pct: 99 },
          },
        },
      },
      'GET /api/resource/Error Log': {
        json: { data: [{ name: 'EL-1', method: 'erpnext.selling.doctype.sales_order.sales_order.on_submit', creation: '2027-01-01 10:00:00', error: 'Traceback: KeyError: customer' }] },
      },
      'GET /api/resource/Scheduler Log': { json: { data: [] } },
    }),
  });
  try {
    const { data } = await harness.call('diagnose');
    assert.equal(data.ok, false);
    assert.match(data.verdict, /Broken/);
    assert.ok(data.findings.length >= 3);
    assert.equal(data.findings[0].severity, 'critical');
    assert.deepEqual(
      data.findings.map((finding) => finding.rank),
      data.findings.map((_, index) => index + 1),
    );
    for (const finding of data.findings) assert.ok(finding.next_step, 'every finding needs a next step');
    assert.ok(data.findings.some((finding) => finding.area === 'error log'));
  } finally {
    await harness.close();
  }
});

test('diagnose reports a clean site as healthy', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'GET /api/resource/Error Log': { json: { data: [] } },
      'GET /api/resource/Scheduler Log': { json: { data: [] } },
    }),
  });
  try {
    const { data } = await harness.call('diagnose');
    assert.equal(data.ok, true);
    assert.equal(data.verdict, 'Healthy');
    assert.deepEqual(data.findings, []);
  } finally {
    await harness.close();
  }
});

test('logs returns the requested tail and passes the limit through', async () => {
  const fetchImpl = mockFetch({
    ...HEALTHY_ROUTES,
    'POST /api/method/erp_mcp.api.logs': {
      json: {
        message: {
          file: 'worker.log',
          lines: ['line one', 'line two ERROR boom', 'line three'],
          returned: 3,
        },
      },
    },
  });
  const harness = await startServer({ fetchImpl });
  try {
    const { data } = await harness.call('logs', { file: 'worker.log', lines: 3 });
    assert.equal(data.file, 'worker.log');
    assert.equal(data.returned_lines, 3);
    const request = fetchImpl.calls.find((call) => call.path.endsWith('/erp_mcp.api.logs'));
    assert.deepEqual(request.body, { file: 'worker.log', lines: 3 });
  } finally {
    await harness.close();
  }
});

test('logs can filter the tail by substring', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'POST /api/method/erp_mcp.api.logs': {
        json: { message: { file: 'worker.log', lines: ['all good', 'ERROR boom', 'still fine'] } },
      },
    }),
  });
  try {
    const { data } = await harness.call('logs', { file: 'worker.log', filter: 'error' });
    assert.deepEqual(data.lines, ['ERROR boom']);
    assert.equal(data.returned_lines, 1);
  } finally {
    await harness.close();
  }
});

test('orders reads a fixed field set and maps the rows', async () => {
  const fetchImpl = mockFetch({
    ...HEALTHY_ROUTES,
    'GET /api/resource/Sales Order': {
      json: {
        data: [
          {
            name: 'SO-0001',
            transaction_date: '2027-01-01',
            delivery_date: '2027-01-03',
            customer: 'CUST-1',
            customer_name: 'Walk-in Customer',
            grand_total: 1250.5,
            currency: 'EGP',
            status: 'To Deliver and Bill',
            docstatus: 1,
            items: [{ item_code: 'SECRET' }],
          },
        ],
      },
    },
  });
  const harness = await startServer({ fetchImpl });
  try {
    const { data } = await harness.call('orders', { limit: 5, status: 'To Deliver and Bill' });
    assert.equal(data.returned, 1);
    assert.equal(data.orders[0].name, 'SO-0001');
    assert.equal(data.orders[0].items, undefined, 'line items must not leak into the result');

    const request = fetchImpl.calls.find((call) => call.path === '/api/resource/Sales Order');
    const fields = JSON.parse(request.query.fields);
    assert.ok(!fields.includes('items'));
    assert.ok(!fields.includes('customer_address'));
    assert.equal(request.query.limit_page_length, '5');
    assert.deepEqual(JSON.parse(request.query.filters), [['status', '=', 'To Deliver and Bill']]);
  } finally {
    await harness.close();
  }
});

test('catalog searches items and groups stock by item', async () => {
  const fetchImpl = mockFetch({
    ...HEALTHY_ROUTES,
    'GET /api/resource/Item': {
      json: {
        data: [
          { name: 'SKU-1', item_code: 'SKU-1', item_name: 'Cable 2m', item_group: 'Products', stock_uom: 'Nos', is_stock_item: 1, disabled: 0, standard_rate: 40 },
        ],
      },
    },
    'GET /api/resource/Bin': {
      json: {
        data: [
          { item_code: 'SKU-1', warehouse: 'Main - E', actual_qty: 12, projected_qty: 12 },
          { item_code: 'SKU-1', warehouse: 'Backup - E', actual_qty: 3, projected_qty: 1 },
        ],
      },
    },
  });
  const harness = await startServer({ fetchImpl });
  try {
    const { data } = await harness.call('catalog', { query: 'cable', limit: 5 });
    assert.equal(data.returned, 1);
    assert.equal(data.items[0].item_code, 'SKU-1');
    assert.equal(data.items[0].stock.length, 2);
    const request = fetchImpl.calls.find((call) => call.path === '/api/resource/Item');
    assert.match(request.query.or_filters, /item_name/);
  } finally {
    await harness.close();
  }
});

test('catalog reads one item by code and includes its stock', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'GET /api/resource/Item/SKU-9': {
        json: { data: { name: 'SKU-9', item_code: 'SKU-9', item_name: 'Router', description: '<p>Dual band</p>' } },
      },
      'GET /api/resource/Bin': { json: { data: [{ item_code: 'SKU-9', warehouse: 'Main - E', actual_qty: 4, projected_qty: 4 }] } },
    }),
  });
  try {
    const { data } = await harness.call('catalog', { item_code: 'SKU-9' });
    assert.equal(data.item.item_name, 'Router');
    assert.equal(data.item.description, 'Dual band');
    assert.equal(data.stock[0].actual_qty, 4);
  } finally {
    await harness.close();
  }
});

test('catalog asks for a query when neither argument is given', async () => {
  const harness = await startServer({ fetchImpl: mockFetch(HEALTHY_ROUTES) });
  try {
    const { isError, text } = await harness.call('catalog', {});
    assert.equal(isError, true);
    assert.match(text, /item_code/);
  } finally {
    await harness.close();
  }
});

test('backup_status warns when the newest backup is past the threshold', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'POST /api/method/erp_mcp.api.backup_status': {
        json: {
          message: {
            newest: { file: '20261231_030000-erp-test-database.sql.gz', size_bytes: 2097152, modified: '2026-12-31 03:00:00' },
            count: 5,
            age_hours: 30,
            threshold_hours: 24,
            disk: { total_bytes: 100000000000, free_bytes: 5000000000, used_pct: 95 },
          },
        },
      },
    }),
  });
  try {
    const { data } = await harness.call('backup_status');
    assert.equal(data.verdict, 'warn');
    assert.equal(data.newest_backup.age_hours, 30);
    assert.match(data.message, /over the 24h threshold/);
    assert.equal(data.disk.used_percent, 95);
  } finally {
    await harness.close();
  }
});

test('backup_status calls a missing backup critical', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'POST /api/method/erp_mcp.api.backup_status': {
        json: { message: { newest: null, count: 0, age_hours: null, threshold_hours: 24, disk: null } },
      },
    }),
  });
  try {
    const { data } = await harness.call('backup_status');
    assert.equal(data.verdict, 'critical');
    assert.match(data.message, /No database backup/);
  } finally {
    await harness.close();
  }
});

test('alerts reports nothing open on a quiet site and says what it could not read', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'GET /api/resource/Error Log': { json: { data: [] } },
      'GET /api/resource/Scheduler Log': { status: 404, json: { exception: 'DoesNotExistError' } },
    }),
  });
  try {
    const { data } = await harness.call('alerts', { hours: 12 });
    assert.equal(data.ok, true);
    assert.deepEqual(data.faults, []);
    assert.equal(data.window_hours, 12);
    assert.ok(data.sources_unavailable.some((note) => note.startsWith('scheduler log')));
  } finally {
    await harness.close();
  }
});

test('alerts lists error log entries as faults', async () => {
  const harness = await startServer({
    fetchImpl: mockFetch({
      ...HEALTHY_ROUTES,
      'GET /api/resource/Error Log': {
        json: { data: [{ name: 'EL-9', method: 'erpnext.accounts.utils.get_balance_on', creation: '2027-01-01 09:00:00', error: 'TimeoutError' }] },
      },
      'GET /api/resource/Scheduler Log': { json: { data: [] } },
    }),
  });
  try {
    const { data } = await harness.call('alerts');
    assert.equal(data.ok, false);
    assert.equal(data.faults.length, 1);
    assert.equal(data.faults[0].severity, 'high');
    assert.match(data.faults[0].problem, /get_balance_on/);
  } finally {
    await harness.close();
  }
});
