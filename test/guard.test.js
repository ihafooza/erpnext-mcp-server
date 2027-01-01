import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertLogFile, assertReadOnlySql, LOG_FILES, stripSqlNoise } from '../src/guard.js';

test('assertLogFile accepts every allowed name', () => {
  for (const name of LOG_FILES) assert.equal(assertLogFile(name), name);
});

test('assertLogFile rejects traversal, absolute paths and subdirectories', () => {
  for (const bad of ['../../etc/passwd', '/etc/passwd', 'web.log/../secret', 'logs/web.log', '']) {
    assert.throws(() => assertLogFile(bad), /not an allowed log file|file is required/, `should reject ${JSON.stringify(bad)}`);
  }
});

test('assertLogFile trims surrounding whitespace but not a path', () => {
  assert.equal(assertLogFile('  web.log  '), 'web.log');
});

test('assertLogFile is not fooled by a null byte or a nested name', () => {
  assert.throws(() => assertLogFile('web.log\0.png'), /not an allowed log file/);
  assert.throws(() => assertLogFile('web.log/'), /not an allowed log file/);
});

test('stripSqlNoise removes literals and comments', () => {
  const stripped = stripSqlNoise("select 'drop table x' from t -- delete everything");
  assert.doesNotMatch(stripped, /drop|delete/);
  assert.match(stripped, /select/);
});

test('assertReadOnlySql accepts a plain SELECT and a CTE', () => {
  assert.equal(assertReadOnlySql('select 1'), 'select 1');
  assert.match(assertReadOnlySql('WITH x AS (select 1) SELECT * FROM x'), /WITH/);
  assert.equal(assertReadOnlySql('select 1;'), 'select 1;');
});

test('assertReadOnlySql rejects everything that writes', () => {
  const bad = [
    'update tabCompany set name = "x"',
    'insert into tabCompany (name) values ("x")',
    'delete from tabCompany',
    'drop table tabCompany',
    'truncate tabCompany',
    'select 1; delete from tabCompany',
    "select * from tabCompany into outfile '/tmp/x'",
    'select * from tabCompany for update',
    'call some_procedure()',
    'grant all on *.* to "x"@"%"',
    '',
    '   ',
  ];
  for (const query of bad) {
    assert.throws(() => assertReadOnlySql(query), Error, `should reject: ${query}`);
  }
});

test('assertReadOnlySql rejects an oversized query', () => {
  assert.throws(() => assertReadOnlySql(`select '${'a'.repeat(5000)}'`), /longer than/);
});
