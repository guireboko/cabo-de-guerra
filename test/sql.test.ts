import { describe, expect, it } from 'vitest';
import { parseSql, SqlError, toSql } from '../src/engine/sql.ts';

const table = { name: 't', cols: ['id', 'v'] };
const problem = (sql: string): string => {
  try {
    parseSql(sql, table);
  } catch (e) {
    if (e instanceof SqlError) return e.problem;
    throw e;
  }
  return 'none';
};

describe('the SQL subset', () => {
  it.each([
    'BEGIN',
    'SELECT * FROM t',
    'SELECT id, v FROM t WHERE id = 1 AND v <> -2',
    'SELECT count(*) FROM t WHERE v >= 3',
    'SELECT sum(v) FROM t',
    'SELECT * FROM t WHERE v = 0 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED',
    'SELECT * FROM t FOR SHARE NOWAIT',
    'INSERT INTO t VALUES (3, -4)',
    'UPDATE t SET v = v - 1 WHERE id = 2',
    'DELETE FROM t WHERE v < 5',
  ])('keeps %s as it is', (sql) => {
    expect(toSql(parseSql(sql, table), table)).toBe(sql);
  });

  it('accepts sloppy spelling', () => {
    expect(toSql(parseSql('  select ID from T where v!=1 limit 2 for update ; ', table), table)).toBe(
      'SELECT id FROM t WHERE v <> 1 ORDER BY id LIMIT 2 FOR UPDATE',
    );
  });

  it.each([
    ['', 'empty'],
    ['TRUNCATE t', 'unknown-statement'],
    ['SELECT * FROM other', 'unknown-table'],
    ['SELECT nope FROM t', 'unknown-column'],
    ['UPDATE t SET id = 3', 'id-is-fixed'],
    ['UPDATE t SET v = 1, v = 2', 'duplicate-column'],
    ['INSERT INTO t VALUES (1)', 'value-count'],
    ['SELECT sum(v) FROM t FOR UPDATE', 'aggregate-lock'],
    ['SELECT count(*) FROM t LIMIT 1', 'aggregate-limit'],
    ['SELECT * FROM t WHERE v = 9999999', 'number-too-big'],
    ['SELECT * FROM t WHERE v = 1 OR v = 2', 'trailing'],
    ["SELECT * FROM t WHERE v = 'x'", 'expected'],
  ])('explains what is wrong with %j', (sql, expected) => {
    expect(problem(sql)).toBe(expected);
  });
});
