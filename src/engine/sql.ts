/**
 * The tiny SQL subset the playground understands. One table, integer columns,
 * primary key `id`. This is deliberately not a general SQL parser.
 */

export type CompareOp = '=' | '<>' | '<' | '<=' | '>' | '>=';

export interface Condition {
  col: string;
  op: CompareOp;
  value: number;
}

/** `value`, or `col + value` when `col` is set. */
export interface Expression {
  col: string | null;
  value: number;
}

export type LockStrength = 'share' | 'update';
export type WaitPolicy = 'block' | 'skip' | 'nowait';

export type Aggregate = { fn: 'count' } | { fn: 'sum' | 'min' | 'max'; col: string };

export interface SelectStatement {
  kind: 'select';
  columns: string[] | null;
  aggregate: Aggregate | null;
  where: Condition[];
  limit: number | null;
  lock: LockStrength | null;
  wait: WaitPolicy;
}

export type Statement =
  | { kind: 'begin' }
  | { kind: 'commit' }
  | { kind: 'rollback' }
  | SelectStatement
  | { kind: 'insert'; values: number[] }
  | { kind: 'update'; set: { col: string; expr: Expression }[]; where: Condition[] }
  | { kind: 'delete'; where: Condition[] };

export interface TableSchema {
  name: string;
  /** The first column is always `id`, the primary key. */
  cols: string[];
}

export type SqlProblem =
  | 'empty'
  | 'unknown-statement'
  | 'expected'
  | 'unknown-column'
  | 'unknown-table'
  | 'id-is-fixed'
  | 'number-too-big'
  | 'aggregate-lock'
  | 'aggregate-limit'
  | 'value-count'
  | 'duplicate-column'
  | 'trailing';

export class SqlError extends Error {
  readonly problem: SqlProblem;
  readonly detail: string;
  constructor(problem: SqlProblem, detail = '') {
    super(detail ? `${problem}: ${detail}` : problem);
    this.name = 'SqlError';
    this.problem = problem;
    this.detail = detail;
  }
}

export const MAX_NUMBER = 1_000_000;

const TOKEN = /\s*(?:([A-Za-z_][A-Za-z0-9_]*)|(\d+)|(<>|!=|<=|>=|[=<>+\-*(),;]))/y;

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  const text = input.trimEnd();
  TOKEN.lastIndex = 0;
  let position = 0;
  while (position < text.length) {
    TOKEN.lastIndex = position;
    const match = TOKEN.exec(text);
    if (!match) throw new SqlError('expected', text.slice(position).trim().slice(0, 12));
    tokens.push(match[1] ?? match[2] ?? match[3] ?? '');
    position = TOKEN.lastIndex;
  }
  return tokens;
}

class Reader {
  private readonly tokens: string[];
  private at = 0;
  private readonly table: TableSchema;

  constructor(tokens: string[], table: TableSchema) {
    this.tokens = tokens;
    this.table = table;
  }

  peek(): string {
    return (this.tokens[this.at] ?? '').toUpperCase();
  }

  next(): string {
    return this.tokens[this.at++] ?? '';
  }

  accept(word: string): boolean {
    if (this.peek() !== word) return false;
    this.at++;
    return true;
  }

  expect(...words: string[]): void {
    for (const word of words) if (!this.accept(word)) throw new SqlError('expected', word);
  }

  column(): string {
    const name = this.next().toLowerCase();
    if (!this.table.cols.includes(name)) throw new SqlError('unknown-column', name);
    return name;
  }

  tableName(): void {
    const name = this.next().toLowerCase();
    if (name !== this.table.name) throw new SqlError('unknown-table', name);
  }

  number(): number {
    const negative = this.accept('-');
    const token = this.next();
    if (!/^\d+$/.test(token)) throw new SqlError('expected', '123');
    const value = Number(token);
    if (value > MAX_NUMBER) throw new SqlError('number-too-big', token);
    return negative && value !== 0 ? -value : value;
  }

  where(): Condition[] {
    const conditions: Condition[] = [];
    if (!this.accept('WHERE')) return conditions;
    do {
      const col = this.column();
      const raw = this.next();
      const op = raw === '!=' ? '<>' : raw;
      if (!['=', '<>', '<', '<=', '>', '>='].includes(op)) throw new SqlError('expected', '= <> < <= > >=');
      conditions.push({ col, op: op as CompareOp, value: this.number() });
    } while (this.accept('AND'));
    return conditions;
  }

  expression(): Expression {
    if (!/^[A-Z_]/.test(this.peek())) return { col: null, value: this.number() };
    const col = this.column();
    if (this.accept('+')) return { col, value: this.number() };
    if (this.accept('-')) {
      const value = this.number();
      return { col, value: value === 0 ? 0 : -value };
    }
    return { col, value: 0 };
  }

  end(): void {
    this.accept(';');
    if (this.at < this.tokens.length) throw new SqlError('trailing', this.next());
  }
}

export function parseSql(input: string, table: TableSchema): Statement {
  const tokens = tokenize(input);
  if (tokens.length === 0) throw new SqlError('empty');
  const reader = new Reader(tokens, table);
  const statement = parseStatement(reader, table);
  reader.end();
  return statement;
}

function parseStatement(r: Reader, table: TableSchema): Statement {
  if (r.accept('BEGIN')) return { kind: 'begin' };
  if (r.accept('COMMIT')) return { kind: 'commit' };
  if (r.accept('ROLLBACK')) return { kind: 'rollback' };
  if (r.accept('SELECT')) return parseSelect(r);
  if (r.accept('INSERT')) {
    r.expect('INTO');
    r.tableName();
    r.expect('VALUES', '(');
    const values = [r.number()];
    while (r.accept(',')) values.push(r.number());
    r.expect(')');
    if (values.length !== table.cols.length) throw new SqlError('value-count', String(table.cols.length));
    return { kind: 'insert', values };
  }
  if (r.accept('UPDATE')) {
    r.tableName();
    r.expect('SET');
    const set: { col: string; expr: Expression }[] = [];
    do {
      const col = r.column();
      if (col === 'id') throw new SqlError('id-is-fixed');
      if (set.some((s) => s.col === col)) throw new SqlError('duplicate-column', col);
      r.expect('=');
      set.push({ col, expr: r.expression() });
    } while (r.accept(','));
    return { kind: 'update', set, where: r.where() };
  }
  if (r.accept('DELETE')) {
    r.expect('FROM');
    r.tableName();
    return { kind: 'delete', where: r.where() };
  }
  throw new SqlError('unknown-statement', r.next());
}

function parseSelect(r: Reader): SelectStatement {
  let columns: string[] | null = null;
  let aggregate: Aggregate | null = null;
  const head = r.peek();
  if (r.accept('*')) {
    // every column
  } else if (head === 'COUNT') {
    r.next();
    r.expect('(', '*', ')');
    aggregate = { fn: 'count' };
  } else if (head === 'SUM' || head === 'MIN' || head === 'MAX') {
    r.next();
    r.expect('(');
    aggregate = { fn: head.toLowerCase() as 'sum' | 'min' | 'max', col: r.column() };
    r.expect(')');
  } else {
    columns = [r.column()];
    while (r.accept(',')) columns.push(r.column());
  }
  r.expect('FROM');
  r.tableName();
  const where = r.where();
  if (r.accept('ORDER')) r.expect('BY', 'ID');
  let limit: number | null = null;
  if (r.accept('LIMIT')) {
    limit = r.number();
    if (limit < 1) throw new SqlError('expected', 'LIMIT 1');
  }
  let lock: LockStrength | null = null;
  let wait: WaitPolicy = 'block';
  if (r.accept('FOR')) {
    if (r.accept('SHARE')) lock = 'share';
    else {
      r.expect('UPDATE');
      lock = 'update';
    }
    if (r.accept('SKIP')) {
      r.expect('LOCKED');
      wait = 'skip';
    } else if (r.accept('NOWAIT')) wait = 'nowait';
  }
  if (aggregate && lock) throw new SqlError('aggregate-lock');
  if (aggregate && limit !== null) throw new SqlError('aggregate-limit');
  return { kind: 'select', columns, aggregate, where, limit, lock, wait };
}

function whereSql(where: Condition[]): string {
  return where.length ? ` WHERE ${where.map((c) => `${c.col} ${c.op} ${c.value}`).join(' AND ')}` : '';
}

function expressionSql(e: Expression): string {
  if (e.col === null) return String(e.value);
  if (e.value === 0) return e.col;
  return `${e.col} ${e.value < 0 ? '-' : '+'} ${Math.abs(e.value)}`;
}

/**
 * Canonical text. Results are always reported in `id` order; `explicitOrder`
 * spells that out, which is what the conformance runner sends to PostgreSQL.
 */
export function toSql(s: Statement, table: TableSchema, explicitOrder = false): string {
  switch (s.kind) {
    case 'begin':
      return 'BEGIN';
    case 'commit':
      return 'COMMIT';
    case 'rollback':
      return 'ROLLBACK';
    case 'insert':
      return `INSERT INTO ${table.name} VALUES (${s.values.join(', ')})`;
    case 'update':
      return `UPDATE ${table.name} SET ${s.set.map((a) => `${a.col} = ${expressionSql(a.expr)}`).join(', ')}${whereSql(s.where)}`;
    case 'delete':
      return `DELETE FROM ${table.name}${whereSql(s.where)}`;
    case 'select': {
      const what = s.aggregate
        ? s.aggregate.fn === 'count'
          ? 'count(*)'
          : `${s.aggregate.fn}(${s.aggregate.col})`
        : (s.columns?.join(', ') ?? '*');
      const order = !s.aggregate && (explicitOrder || s.limit !== null) ? ' ORDER BY id' : '';
      const limit = s.limit !== null ? ` LIMIT ${s.limit}` : '';
      const lock = s.lock ? ` FOR ${s.lock.toUpperCase()}` : '';
      const wait = s.lock && s.wait !== 'block' ? (s.wait === 'skip' ? ' SKIP LOCKED' : ' NOWAIT') : '';
      return `SELECT ${what} FROM ${table.name}${whereSql(s.where)}${order}${limit}${lock}${wait}`;
    }
  }
}

export function matches(where: Condition[], cols: string[], vals: number[]): boolean {
  return where.every((c) => {
    const v = vals[cols.indexOf(c.col)] ?? 0;
    switch (c.op) {
      case '=':
        return v === c.value;
      case '<>':
        return v !== c.value;
      case '<':
        return v < c.value;
      case '<=':
        return v <= c.value;
      case '>':
        return v > c.value;
      case '>=':
        return v >= c.value;
    }
  });
}

/**
 * How the model reads the table. `id = n` goes through the primary key index;
 * anything else is a sequential scan. PostgreSQL's planner may choose otherwise
 * on real tables, which matters only for the reach of SERIALIZABLE read locks.
 */
export function indexKey(where: Condition[]): number | null {
  return where.find((c) => c.col === 'id' && c.op === '=')?.value ?? null;
}
