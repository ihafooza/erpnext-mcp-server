/**
 * The two guards that keep the "read-only by default" promise from being a
 * README sentence: log file names cannot escape the log directory, and the sql
 * tool only ever forwards a single SELECT.
 */

export class GuardError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'GuardError';
    this.hint = hint;
  }
}

export const LOG_FILES = ['web.log', 'worker.log', 'schedule.log', 'frappe.log', 'bench.log'];

export function assertLogFile(name) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new GuardError(`file is required and must be one of: ${LOG_FILES.join(', ')}`);
  }
  const candidate = name.trim();
  if (!LOG_FILES.includes(candidate)) {
    throw new GuardError(
      `Refused: "${candidate}" is not an allowed log file. Allowed: ${LOG_FILES.join(', ')}.`,
      'Paths, subdirectories and traversal sequences are rejected before any request is made.',
    );
  }
  return candidate;
}

const BANNED_KEYWORDS = [
  'insert', 'update', 'delete', 'replace', 'drop', 'alter', 'create', 'truncate',
  'grant', 'revoke', 'rename', 'call', 'execute', 'handler', 'load_file', 'outfile',
  'dumpfile', 'lock', 'unlock', 'prepare', 'flush', 'kill', 'shutdown', 'attach',
  'detach', 'pragma', 'vacuum', 'begin', 'commit', 'rollback', 'savepoint',
];

/** Removes string literals and comments so keyword checks cannot be fooled. */
export function stripSqlNoise(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === '\\') {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    if (char === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (char === '#') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (char === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}

export function assertReadOnlySql(query, { maxLength = 4000 } = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new GuardError('query is required.');
  }
  const sql = query.trim();
  if (sql.length > maxLength) {
    throw new GuardError(`Refused: query is longer than ${maxLength} characters.`);
  }

  const stripped = stripSqlNoise(sql);

  if (stripped.includes(';') && !/;\s*$/.test(stripped)) {
    throw new GuardError(
      'Refused: only a single statement is allowed. Remove the extra statements.',
    );
  }

  const head = stripped.trim().replace(/^\(+/, '');
  if (!/^(select|with)\b/i.test(head)) {
    throw new GuardError(
      'Refused: only SELECT (or WITH ... SELECT) queries are allowed. This tool cannot write.',
    );
  }

  const words = stripped.toLowerCase().match(/[a-z_]+/g) ?? [];
  const banned = words.find((word) => BANNED_KEYWORDS.includes(word));
  if (banned) {
    throw new GuardError(
      `Refused: the keyword "${banned}" is not allowed in a read-only query.`,
      'Remove the writing clause; DDL and DML are rejected even when the statement starts with SELECT (for example SELECT ... FOR UPDATE or SELECT ... INTO OUTFILE).',
    );
  }

  return sql;
}
