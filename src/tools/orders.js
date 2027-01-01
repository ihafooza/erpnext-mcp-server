import { z } from 'zod';
import { defineTool } from '../tool-kit.js';
import { clampInt, isoTimestamp } from '../util.js';

/**
 * Field-limited on purpose: no items, no addresses, no contact details. This
 * tool answers "what came in" and nothing about who the customer is beyond the
 * name already on the order.
 */
export const ORDER_FIELDS = [
  'name',
  'transaction_date',
  'delivery_date',
  'customer',
  'customer_name',
  'grand_total',
  'currency',
  'status',
  'docstatus',
];

export async function runOrders(ctx, { limit, status, customer, since }) {
  const max = clampInt(limit, { min: 1, max: 100, fallback: 20 });
  const filters = [];
  if (status) filters.push(['status', '=', status]);
  if (customer) filters.push(['customer', 'like', `%${customer}%`]);
  if (since) filters.push(['transaction_date', '>=', since]);

  const payload = await ctx.frappe.list('Sales Order', {
    fields: ORDER_FIELDS,
    filters: filters.length ? filters : undefined,
    orderBy: 'transaction_date desc, name desc',
    limit: max,
  });

  const rows = Array.isArray(payload?.data) ? payload.data : [];
  return {
    site: ctx.config.site,
    checked_at: isoTimestamp(),
    doctype: 'Sales Order',
    filters: filters.length ? filters : 'none',
    returned: rows.length,
    limit: max,
    fields: ORDER_FIELDS,
    orders: rows.map((row) => ({
      name: row.name,
      date: row.transaction_date,
      delivery_date: row.delivery_date ?? null,
      customer: row.customer,
      customer_name: row.customer_name ?? null,
      total: row.grand_total,
      currency: row.currency,
      status: row.status,
      docstatus: row.docstatus,
    })),
    note: 'A page of results, not a total count. Read-only; nothing is created or changed.',
  };
}

export function registerOrders(server, ctx) {
  defineTool(server, {
    name: 'orders',
    title: 'Recent sales orders',
    description:
      'List recent Sales Orders with a fixed, small field set (number, date, customer name, total, status). Optionally filter by status, customer name fragment or a start date. Read-only.',
    inputSchema: {
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe('How many orders to return (max 100).'),
      status: z
        .string()
        .max(40)
        .optional()
        .describe(
          'Exact Sales Order status, for example Draft, To Deliver and Bill, To Bill, Completed, Cancelled, Closed, On Hold.',
        ),
      customer: z.string().max(80).optional().describe('Customer name fragment to match.'),
      since: z
        .string()
        .max(20)
        .optional()
        .describe('Only orders on or after this date, as YYYY-MM-DD.'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: (args) => runOrders(ctx, args),
  });
}
