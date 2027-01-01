/**
 * One place for the shape of every tool result, so a failure always reaches the
 * model as text it can act on instead of a thrown protocol error.
 */

export function jsonResult(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

export function errorResult(error) {
  const lines = [error?.message || 'Unknown error'];
  if (error?.hint) lines.push(`Hint: ${error.hint}`);
  if (error?.detail) lines.push(`Detail: ${error.detail}`);
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    isError: true,
  };
}

export function defineTool(server, { name, title, description, inputSchema, annotations, handler }) {
  server.registerTool(
    name,
    { title, description, inputSchema, annotations },
    async (args) => {
      try {
        return jsonResult(await handler(args ?? {}));
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
