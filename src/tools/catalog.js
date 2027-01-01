import { z } from 'zod';
import { defineTool } from '../tool-kit.js';
import { clampInt } from '../util.js';

export const ITEM_FIELDS = [
  'name',
  'item_code',
  'item_name',
  'item_group',
  'stock_uom',
  'is_stock_item',
  'disabled',
  'standard_rate',
];

const trimText = (value, max = 240) => {
  if (typeof value !== 'string') return value ?? null;
  const plain = value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
};

async function stockFor(ctx, itemCodes) {
  if (itemCodes.length === 0) return new Map();
  const payload = await ctx.frappe.list('Bin', {
    fields: ['item_code', 'warehouse', 'actual_qty', 'projected_qty'],
    filters: [['item_code', 'in', itemCodes]],
    limit: 500,
  });
  const byItem = new Map();
  for (const row of payload?.data ?? []) {
    const list = byItem.get(row.item_code) ?? [];
    list.push({
      warehouse: row.warehouse,
      actual_qty: row.actual_qty,
      projected_qty: row.projected_qty,
    });
    byItem.set(row.item_code, list);
  }
  return byItem;
}

export async function runCatalog(ctx, { item_code: itemCode, query, limit, with_stock: withStock }) {
  const max = clampInt(limit, { min: 1, max: 50, fallback: 10 });

  if (itemCode) {
    const response = await ctx.frappe.doc('Item', itemCode, [...ITEM_FIELDS, 'description']);
    const item = response?.data ?? {};
    const stock = withStock ? await stockFor(ctx, [item.name ?? itemCode]) : new Map();
    return {
      site: ctx.config.site,
      mode: 'single item',
      item: {
        ...Object.fromEntries(ITEM_FIELDS.map((field) => [field, item[field] ?? null])),
        description: trimText(item.description),
      },
      stock: stock.get(item.name ?? itemCode) ?? [],
      note: withStock ? 'Stock rows come from Bin; an item with no rows has never been stocked.' : 'Stock not requested.',
    };
  }

  if (!query) {
    const error = new Error('Pass either item_code (exact) or query (a search fragment).');
    error.hint = 'Example: {"query": "cable"} or {"item_code": "SKU-1001"}.';
    throw error;
  }

  const payload = await ctx.frappe.list('Item', {
    fields: ITEM_FIELDS,
    filters: [['item_code', 'like', `%${query}%`]],
    orFilters: [['item_name', 'like', `%${query}%`]],
    orderBy: 'modified desc',
    limit: max,
  });
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const stock = withStock ? await stockFor(ctx, rows.map((row) => row.name)) : new Map();

  return {
    site: ctx.config.site,
    mode: 'search',
    query,
    returned: rows.length,
    limit: max,
    items: rows.map((row) => ({
      ...Object.fromEntries(ITEM_FIELDS.map((field) => [field, row[field] ?? null])),
      stock: stock.get(row.name) ?? [],
    })),
    note: 'Matched on item_code or item_name. Read-only.',
  };
}

export function registerCatalog(server, ctx) {
  defineTool(server, {
    name: 'catalog',
    title: 'Item catalog and stock',
    description:
      'Look up products by exact item_code or by a search fragment across item_code and item_name, with optional stock levels per warehouse. Read-only.',
    inputSchema: {
      item_code: z.string().max(140).optional().describe('Exact item code, for one item.'),
      query: z.string().max(80).optional().describe('Search fragment matched against item code and item name.'),
      limit: z.number().int().min(1).max(50).default(10).describe('How many items to return in a search (max 50).'),
      with_stock: z.boolean().default(true).describe('Include stock rows per warehouse.'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: (args) => runCatalog(ctx, args),
  });
}
