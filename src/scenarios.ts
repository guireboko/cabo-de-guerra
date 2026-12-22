import type { Level, Schedule, Step } from './engine/types.ts';

export type Lang = 'en' | 'pt';
export type Text = Record<Lang, string>;

export interface Scenario extends Schedule {
  id: string;
  group: 'reads' | 'lost-update' | 'serializable' | 'locks';
  title: Text;
  /** What is going on. */
  story: Text;
  /** What to try next. */
  hint: Text;
}

/** "1 SELECT ..." means: lane 1 runs this. */
function steps(...lines: string[]): Step[] {
  return lines.map((line) => ({ lane: Number(line[0]) - 1, sql: line.slice(2) }));
}

const two = (level: Level): Level[] => [level, level];

export const scenarios: Scenario[] = [
  {
    id: 'non-repeatable-read',
    group: 'reads',
    title: { en: 'Non-repeatable read', pt: 'Leitura não repetível' },
    story: {
      en: 'T1 reads a balance twice in one transaction. T2 changes it in between, and the second read disagrees with the first.',
      pt: 'T1 lê o mesmo saldo duas vezes numa transação. No meio, T2 altera o valor, e a segunda leitura não bate com a primeira.',
    },
    hint: {
      en: 'Set T1 to REPEATABLE READ: both reads now use the same snapshot.',
      pt: 'Mude T1 para REPEATABLE READ: as duas leituras passam a usar o mesmo snapshot.',
    },
    table: {
      name: 'accounts',
      cols: ['id', 'balance'],
      rows: [
        [1, 100],
        [2, 50],
      ],
    },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '1 SELECT balance FROM accounts WHERE id = 1',
      '2 BEGIN',
      '2 UPDATE accounts SET balance = balance - 30 WHERE id = 1',
      '2 COMMIT',
      '1 SELECT balance FROM accounts WHERE id = 1',
      '1 COMMIT',
    ),
  },
  {
    id: 'phantom',
    group: 'reads',
    title: { en: 'Phantom row', pt: 'Linha fantasma' },
    story: {
      en: 'T1 counts the large orders, T2 adds one, and T1 counts again. A row that was not there has appeared.',
      pt: 'T1 conta os pedidos grandes, T2 insere mais um e T1 conta de novo. Apareceu uma linha que não existia.',
    },
    hint: {
      en: 'The SQL standard allows phantoms at REPEATABLE READ. PostgreSQL does not: try it.',
      pt: 'O padrão SQL permite fantasmas em REPEATABLE READ. O PostgreSQL não: experimente.',
    },
    table: {
      name: 'orders',
      cols: ['id', 'total'],
      rows: [
        [1, 80],
        [2, 250],
        [3, 400],
      ],
    },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '1 SELECT count(*) FROM orders WHERE total > 200',
      '2 BEGIN',
      '2 INSERT INTO orders VALUES (4, 900)',
      '2 COMMIT',
      '1 SELECT count(*) FROM orders WHERE total > 200',
      '1 COMMIT',
    ),
  },
  {
    id: 'where-recheck',
    group: 'reads',
    title: { en: 'The DELETE that misses', pt: 'O DELETE que não apaga nada' },
    story: {
      en: 'Before and after T1, some row has hits = 10. T2 deletes rows with hits = 10 and still removes nothing. This is READ COMMITTED checking its WHERE again after a wait.',
      pt: 'Antes e depois de T1 existe uma linha com hits = 10. T2 apaga as linhas com hits = 10 e mesmo assim não remove nenhuma. É o READ COMMITTED reavaliando o WHERE depois da espera.',
    },
    hint: {
      en: 'At REPEATABLE READ, T2 gets an error instead of a silent zero.',
      pt: 'Em REPEATABLE READ, T2 recebe um erro em vez de um zero silencioso.',
    },
    table: {
      name: 'website',
      cols: ['id', 'hits'],
      rows: [
        [1, 9],
        [2, 10],
      ],
    },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '1 UPDATE website SET hits = hits + 1',
      '2 BEGIN',
      '2 DELETE FROM website WHERE hits = 10',
      '1 COMMIT',
      '2 SELECT * FROM website',
      '2 COMMIT',
    ),
  },
  {
    id: 'lost-update',
    group: 'lost-update',
    title: { en: 'Lost update', pt: 'Atualização perdida' },
    story: {
      en: 'Two checkouts read stock = 10, each subtracts one in application code, and each writes 9. Two items sold, one counted.',
      pt: 'Duas compras leem estoque = 10, cada uma subtrai um no código da aplicação e cada uma grava 9. Dois itens vendidos, um contado.',
    },
    hint: {
      en: 'The next three scenarios fix this in three different ways.',
      pt: 'Os três próximos cenários corrigem isso de três formas diferentes.',
    },
    table: { name: 'products', cols: ['id', 'stock'], rows: [[1, 10]] },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '2 BEGIN',
      '1 SELECT stock FROM products WHERE id = 1',
      '2 SELECT stock FROM products WHERE id = 1',
      '1 UPDATE products SET stock = 9 WHERE id = 1',
      '2 UPDATE products SET stock = 9 WHERE id = 1',
      '1 COMMIT',
      '2 COMMIT',
    ),
  },
  {
    id: 'fix-atomic',
    group: 'lost-update',
    title: { en: 'Fix 1: let the database subtract', pt: 'Correção 1: deixe o banco subtrair' },
    story: {
      en: 'With stock = stock - 1 there is no stale value to write back. T2 waits, then subtracts from the row T1 left behind.',
      pt: 'Com stock = stock - 1 não há valor velho para gravar de volta. T2 espera e depois subtrai da linha que T1 deixou.',
    },
    hint: {
      en: 'Usually the best fix when the new value can be written as an expression.',
      pt: 'Em geral é a melhor correção quando o novo valor cabe numa expressão.',
    },
    table: { name: 'products', cols: ['id', 'stock'], rows: [[1, 10]] },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '2 BEGIN',
      '1 UPDATE products SET stock = stock - 1 WHERE id = 1',
      '2 UPDATE products SET stock = stock - 1 WHERE id = 1',
      '1 COMMIT',
      '2 COMMIT',
    ),
  },
  {
    id: 'fix-for-update',
    group: 'lost-update',
    title: { en: 'Fix 2: SELECT FOR UPDATE', pt: 'Correção 2: SELECT FOR UPDATE' },
    story: {
      en: 'Reading with FOR UPDATE takes the row lock up front. T2 cannot read until T1 is done, so it reads 9 and writes 8.',
      pt: 'Ler com FOR UPDATE já pega o lock da linha. T2 só lê depois que T1 termina, então lê 9 e grava 8.',
    },
    hint: {
      en: 'Works at READ COMMITTED. At REPEATABLE READ, T2 fails instead of reading the new value.',
      pt: 'Funciona em READ COMMITTED. Em REPEATABLE READ, T2 falha em vez de ler o valor novo.',
    },
    table: { name: 'products', cols: ['id', 'stock'], rows: [[1, 10]] },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '2 BEGIN',
      '1 SELECT stock FROM products WHERE id = 1 FOR UPDATE',
      '2 SELECT stock FROM products WHERE id = 1 FOR UPDATE',
      '1 UPDATE products SET stock = 9 WHERE id = 1',
      '1 COMMIT',
      '2 UPDATE products SET stock = 8 WHERE id = 1',
      '2 COMMIT',
    ),
  },
  {
    id: 'fix-repeatable-read',
    group: 'lost-update',
    title: { en: 'Fix 3: REPEATABLE READ and retry', pt: 'Correção 3: REPEATABLE READ e nova tentativa' },
    story: {
      en: 'PostgreSQL refuses to overwrite a row that changed after the snapshot. T2 fails with SQLSTATE 40001, and the application runs it again from the start.',
      pt: 'O PostgreSQL se recusa a sobrescrever uma linha que mudou depois do snapshot. T2 falha com SQLSTATE 40001, e a aplicação a executa de novo desde o início.',
    },
    hint: {
      en: 'The retry must read again. Resending only the UPDATE would bring the bug back.',
      pt: 'A nova tentativa precisa ler de novo. Reenviar só o UPDATE traria o erro de volta.',
    },
    table: { name: 'products', cols: ['id', 'stock'], rows: [[1, 10]] },
    levels: two('rr'),
    steps: steps(
      '1 BEGIN',
      '2 BEGIN',
      '1 SELECT stock FROM products WHERE id = 1',
      '2 SELECT stock FROM products WHERE id = 1',
      '1 UPDATE products SET stock = 9 WHERE id = 1',
      '2 UPDATE products SET stock = 9 WHERE id = 1',
      '1 COMMIT',
      '2 ROLLBACK',
      '2 BEGIN',
      '2 SELECT stock FROM products WHERE id = 1',
      '2 UPDATE products SET stock = 8 WHERE id = 1',
      '2 COMMIT',
    ),
  },
  {
    id: 'write-skew',
    group: 'serializable',
    title: { en: 'Write skew: doctors on call', pt: 'Write skew: médicos de plantão' },
    story: {
      en: 'At least one doctor must stay on call. Both check that two are on call, and both sign off, each changing only their own row. Nobody is left.',
      pt: 'Pelo menos um médico precisa ficar de plantão. Os dois conferem que há dois e os dois saem, cada um mudando só a própria linha. Não sobra ninguém.',
    },
    hint: {
      en: 'No row was written twice, so REPEATABLE READ sees no conflict. Switch both to SERIALIZABLE.',
      pt: 'Nenhuma linha foi gravada duas vezes, então o REPEATABLE READ não vê conflito. Mude os dois para SERIALIZABLE.',
    },
    table: {
      name: 'doctors',
      cols: ['id', 'on_call'],
      rows: [
        [1, 1],
        [2, 1],
      ],
    },
    levels: two('rr'),
    steps: steps(
      '1 BEGIN',
      '2 BEGIN',
      '1 SELECT count(*) FROM doctors WHERE on_call = 1',
      '2 SELECT count(*) FROM doctors WHERE on_call = 1',
      '1 UPDATE doctors SET on_call = 0 WHERE id = 1',
      '2 UPDATE doctors SET on_call = 0 WHERE id = 2',
      '1 COMMIT',
      '2 COMMIT',
    ),
  },
  {
    id: 'read-only-anomaly',
    group: 'serializable',
    title: { en: 'Read-only anomaly', pt: 'Anomalia só de leitura' },
    story: {
      en: 'Row 1 is checking, row 2 is savings. T2 withdraws 10 and adds a 1 fee because it saw no money. T1 deposits 20. T3 only reads, yet its report shows the deposit without the fee, a state no serial order explains.',
      pt: 'A linha 1 é a conta corrente, a linha 2 a poupança. T2 saca 10 e cobra tarifa de 1 porque não viu dinheiro. T1 deposita 20. T3 só lê, mas o extrato mostra o depósito sem a tarifa, um estado que nenhuma ordem serial explica.',
    },
    hint: {
      en: 'Remove T3 and everything is fine again. At SERIALIZABLE, T2 is cancelled because of what T3 read.',
      pt: 'Sem T3, tudo volta a fazer sentido. Em SERIALIZABLE, T2 é cancelada por causa do que T3 leu.',
    },
    table: {
      name: 'accounts',
      cols: ['id', 'balance'],
      rows: [
        [1, 0],
        [2, 0],
      ],
    },
    levels: ['rr', 'rr', 'rr'],
    steps: steps(
      '2 BEGIN',
      '2 SELECT * FROM accounts',
      '1 BEGIN',
      '1 UPDATE accounts SET balance = balance + 20 WHERE id = 2',
      '1 COMMIT',
      '3 BEGIN',
      '3 SELECT * FROM accounts',
      '3 COMMIT',
      '2 UPDATE accounts SET balance = -11 WHERE id = 1',
      '2 COMMIT',
    ),
  },
  {
    id: 'false-positive',
    group: 'serializable',
    title: { en: 'Cancelled for nothing', pt: 'Cancelada à toa' },
    story: {
      en: 'Each transaction touches only its own row, so any order would do. But without an index on owner both scan the whole table, and SERIALIZABLE cannot tell the difference.',
      pt: 'Cada transação mexe só na própria linha, então qualquer ordem serviria. Mas sem índice em owner as duas varrem a tabela inteira, e o SERIALIZABLE não percebe a diferença.',
    },
    hint: {
      en: 'Change both WHERE clauses to use id and the error goes away: the read locks shrink to one row.',
      pt: 'Troque os dois WHERE para usar id e o erro some: os locks de leitura encolhem para uma linha.',
    },
    table: {
      name: 'notes',
      cols: ['id', 'owner', 'likes'],
      rows: [
        [1, 7, 0],
        [2, 8, 0],
      ],
    },
    levels: two('ser'),
    steps: steps(
      '1 BEGIN',
      '2 BEGIN',
      '1 UPDATE notes SET likes = likes + 1 WHERE owner = 7',
      '2 UPDATE notes SET likes = likes + 1 WHERE owner = 8',
      '1 COMMIT',
      '2 COMMIT',
    ),
  },
  {
    id: 'deadlock',
    group: 'locks',
    title: { en: 'Deadlock', pt: 'Deadlock' },
    story: {
      en: 'Two transfers in opposite directions. Each holds one row and pulls on the other, and neither can let go.',
      pt: 'Duas transferências em sentidos opostos. Cada uma segura uma linha e puxa a outra, e nenhuma pode soltar.',
    },
    hint: {
      en: 'Reorder T2 to update row 1 first. With one agreed order there is a wait, but no deadlock.',
      pt: 'Reordene T2 para atualizar a linha 1 primeiro. Com uma ordem combinada há espera, mas não deadlock.',
    },
    table: {
      name: 'accounts',
      cols: ['id', 'balance'],
      rows: [
        [1, 100],
        [2, 100],
      ],
    },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '2 BEGIN',
      '1 UPDATE accounts SET balance = balance - 10 WHERE id = 1',
      '2 UPDATE accounts SET balance = balance - 20 WHERE id = 2',
      '1 UPDATE accounts SET balance = balance + 10 WHERE id = 2',
      '2 UPDATE accounts SET balance = balance + 20 WHERE id = 1',
      '1 COMMIT',
      '2 ROLLBACK',
    ),
  },
  {
    id: 'job-queue',
    group: 'locks',
    title: { en: 'Job queue with SKIP LOCKED', pt: 'Fila de tarefas com SKIP LOCKED' },
    story: {
      en: 'Three workers ask for the next pending job. SKIP LOCKED makes each one step over rows another worker already holds, so nobody waits and nobody gets the same job.',
      pt: 'Três workers pedem a próxima tarefa pendente. Com SKIP LOCKED cada um pula as linhas que outro já segura, então ninguém espera e ninguém pega a mesma tarefa.',
    },
    hint: {
      en: 'Delete SKIP LOCKED from T2 and it stands in line behind T1 instead of moving on to job 2.',
      pt: 'Apague SKIP LOCKED de T2 e ela entra na fila atrás de T1 em vez de seguir para a tarefa 2.',
    },
    table: {
      name: 'jobs',
      cols: ['id', 'done'],
      rows: [
        [1, 0],
        [2, 0],
        [3, 0],
      ],
    },
    levels: ['rc', 'rc', 'rc'],
    steps: steps(
      '1 BEGIN',
      '1 SELECT id FROM jobs WHERE done = 0 LIMIT 1 FOR UPDATE SKIP LOCKED',
      '2 BEGIN',
      '2 SELECT id FROM jobs WHERE done = 0 LIMIT 1 FOR UPDATE SKIP LOCKED',
      '3 BEGIN',
      '3 SELECT id FROM jobs WHERE done = 0 LIMIT 1 FOR UPDATE SKIP LOCKED',
      '1 UPDATE jobs SET done = 1 WHERE id = 1',
      '1 COMMIT',
      '2 UPDATE jobs SET done = 1 WHERE id = 2',
      '2 COMMIT',
      '3 ROLLBACK',
    ),
  },
  {
    id: 'unique-race',
    group: 'locks',
    title: { en: 'Two inserts, one key', pt: 'Dois inserts, uma chave' },
    story: {
      en: 'Both transactions insert id 7. T2 cannot know whether that is a duplicate until T1 decides, so it waits.',
      pt: 'As duas transações inserem o id 7. T2 não tem como saber se é duplicata até T1 decidir, então espera.',
    },
    hint: {
      en: 'Change T1 to ROLLBACK and T2 goes through.',
      pt: 'Troque o COMMIT de T1 por ROLLBACK e T2 passa.',
    },
    table: { name: 'users', cols: ['id', 'plan'], rows: [[1, 1]] },
    levels: two('rc'),
    steps: steps(
      '1 BEGIN',
      '1 INSERT INTO users VALUES (7, 1)',
      '2 BEGIN',
      '2 INSERT INTO users VALUES (7, 2)',
      '1 COMMIT',
      '2 ROLLBACK',
    ),
  },
];
