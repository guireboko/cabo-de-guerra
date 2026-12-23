import type { SqlError } from '../engine/sql.ts';
import type { EngineError, EngineEvent, Level, StatementResult } from '../engine/types.ts';
import type { Verdict } from '../engine/verdict.ts';
import type { Lang, Scenario } from '../scenarios.ts';

export type { Lang };

export const levelNames: Record<Level, string> = {
  ru: 'READ UNCOMMITTED',
  rc: 'READ COMMITTED',
  rr: 'REPEATABLE READ',
  ser: 'SERIALIZABLE',
};

export interface Strings {
  tagline: string;
  source: string;
  langSwitch: string;
  theme: { label: string; auto: string; light: string; dark: string };
  scenario: string;
  custom: string;
  customStory: string;
  groups: Record<Scenario['group'], string>;
  tryThis: string;
  timeline: string;
  levelFor: (lane: number) => string;
  start: string;
  addStep: (lane: number) => string;
  addLane: string;
  removeLane: string;
  reset: string;
  share: string;
  shared: string;
  shareFailed: string;
  first: string;
  back: string;
  forward: string;
  last: string;
  position: (step: number, total: number) => string;
  edit: {
    open: string;
    sql: string;
    apply: string;
    cancel: string;
    remove: string;
    up: string;
    down: string;
    lane: (lane: number) => string;
    hint: string;
  };
  status: Record<'idle' | 'running' | 'waiting' | 'failed', string>;
  queued: string;
  waitingFor: (who: string, id: number) => string;
  finishedLater: string;
  slack: string;
  pull: (waiter: string, holder: string, id: number) => string;
  snapDeadlock: (who: string) => string;
  snapSerialization: (who: string) => string;
  explain: string;
  explainStart: string;
  versions: {
    title: string;
    help: string;
    version: string;
    live: string;
    seenBy: string;
    nobody: string;
    lockedBy: string;
    aborted: string;
    running: string;
    deletedBy: string;
    setup: string;
  };
  snapshots: { title: string; help: string; none: string; noXid: string; xid: string; sees: string; doomed: string };
  dependencies: {
    title: string;
    help: string;
    none: string;
    readLocks: string;
    scope: Record<'table' | 'page' | 'row' | 'index', string>;
    edge: (from: string, to: string) => string;
  };
  compare: {
    title: string;
    help: string;
    level: string;
    verdict: string;
    final: string;
    use: string;
    current: string;
    errors: (list: string) => string;
    stuck: (list: string) => string;
    empty: string;
  };
  startRows: { title: string; add: string; remove: (id: number) => string; cell: (col: string, id: number) => string };
  keyboard: { title: string; keys: [string, string][] };
  about: { title: string; body: string };
  verdict: (v: Verdict) => { short: string; long: string };
  result: (r: StatementResult) => string;
  error: (e: EngineError) => string;
  event: (e: EngineEvent) => string;
  sqlError: (e: SqlError) => string;
}

const values = (r: Extract<StatementResult, { kind: 'rows' }>): string =>
  r.columns.length === 1
    ? `${r.columns[0]} = ${r.rows.map((row) => row[0] ?? 'NULL').join(', ')}`
    : r.rows.map((row) => `(${row.map((v) => v ?? 'NULL').join(', ')})`).join(', ');

const en: Strings = {
  tagline: 'Two or three transactions pull on the same rows. Step through and see who wins in PostgreSQL, and why.',
  source: 'Source code',
  langSwitch: 'Language',
  theme: { label: 'Theme', auto: 'Auto', light: 'Light', dark: 'Dark' },
  scenario: 'Scenario',
  custom: 'Your own schedule',
  customStory: 'You changed the script. The copied link carries your version.',
  groups: {
    reads: 'What a read can see',
    'lost-update': 'Lost update and its fixes',
    serializable: 'Beyond snapshots',
    locks: 'Locks and queues',
  },
  tryThis: 'Try this:',
  timeline: 'Timeline',
  levelFor: (lane) => `Isolation level of T${lane}`,
  start: 'Start',
  addStep: (lane) => `Add step to T${lane}`,
  addLane: 'Add a third transaction',
  removeLane: 'Remove T3',
  reset: 'Undo my changes',
  share: 'Copy link',
  shared: 'Link copied',
  shareFailed: 'Copy it from the address bar',
  first: 'Go to start',
  back: 'Step back',
  forward: 'Next',
  last: 'Go to end',
  position: (step, total) => (step === 0 ? `Start, ${total} steps` : `Step ${step} of ${total}`),
  edit: {
    open: 'Edit step',
    sql: 'SQL for this step',
    apply: 'Apply',
    cancel: 'Cancel',
    remove: 'Delete',
    up: 'Move earlier',
    down: 'Move later',
    lane: (lane) => `Move to T${lane}`,
    hint: 'SELECT, INSERT, UPDATE, DELETE, BEGIN, COMMIT or ROLLBACK on this table. Whole numbers only.',
  },
  status: { idle: 'no transaction', running: 'in a transaction', waiting: 'waiting', failed: 'failed, needs ROLLBACK' },
  queued: 'Not sent yet: this session is still waiting.',
  waitingFor: (who, id) => `Waiting for ${who} (row ${id})`,
  finishedLater: 'after the wait',
  slack: 'Slack rope: nobody is waiting.',
  pull: (waiter, holder, id) => `${waiter} waits for ${holder} on row ${id}`,
  snapDeadlock: (who) => `Deadlock: PostgreSQL cancelled ${who} to break the circle`,
  snapSerialization: (who) => `${who} was cancelled: it could not be serialized`,
  explain: 'What just happened',
  explainStart: 'Nothing has run yet. The table holds the starting rows, all written by an earlier, committed transaction.',
  versions: {
    title: 'Row versions',
    help: 'An UPDATE never overwrites: it stamps the old version with xmax and adds a new one with xmin.',
    version: 'Row',
    live: 'none',
    seenBy: 'Visible to',
    nobody: 'no open transaction',
    lockedBy: 'locked by',
    aborted: 'rolled back',
    running: 'uncommitted',
    deletedBy: 'deleted',
    setup: 'setup',
  },
  snapshots: {
    title: 'Snapshots',
    help: 'A snapshot is a list of which transactions had finished. Everything else is invisible.',
    none: 'No snapshot yet. It is taken by the first query, not by BEGIN.',
    noXid: 'no xid yet (nothing written)',
    xid: 'xid',
    sees: 'sees committed work of',
    doomed: 'Marked to fail: its next action will raise an error.',
  },
  dependencies: {
    title: 'Serializable bookkeeping',
    help: 'An arrow means the first one read something the second one changed, so the first must come earlier. Two arrows in a row can form a circle, and PostgreSQL cancels someone rather than risk it.',
    none: 'No read/write dependencies.',
    readLocks: 'Read locks (they never block)',
    scope: { table: 'whole table', page: 'whole page', row: 'row', index: 'primary key page' },
    edge: (from, to) => `${from} read what ${to} changed`,
  },
  compare: {
    title: 'Same steps, every level',
    help: 'The whole script, run to the end with every transaction at one level.',
    level: 'Level',
    verdict: 'Outcome',
    final: 'Final rows',
    use: 'Use this level',
    current: 'in use',
    errors: (list) => `Errors: ${list}`,
    stuck: (list) => `Still waiting: ${list}`,
    empty: 'empty',
  },
  startRows: {
    title: 'Starting rows',
    add: 'Add row',
    remove: (id) => `Remove row ${id}`,
    cell: (col, id) => `${col} of row ${id}`,
  },
  keyboard: {
    title: 'Keyboard',
    keys: [
      ['← →', 'step back and forward'],
      ['Home End', 'start and end'],
      ['Tab', 'reach a step, then Enter to edit it'],
      ['Alt + ↑ ↓', 'move the focused step earlier or later'],
      ['Alt + ← →', 'move it to another transaction'],
      ['Delete', 'remove it'],
    ],
  },
  about: {
    title: 'How far to trust this',
    body: 'This is a model of PostgreSQL, not PostgreSQL. It is tested by replaying schedules on a real server and comparing results, errors, waits and row versions. It assumes that id = n uses the primary key and anything else scans the table, and that the table fits on one page. On a large table PostgreSQL may pick other plans, so SERIALIZABLE can cancel in different cases there.',
  },
  verdict: (v) => {
    switch (v.kind) {
      case 'serial':
        return {
          short: `Same as ${v.order.join(' then ')}`,
          long: `Safe: everything that committed looks as if it had run one at a time, ${v.order.join(' then ')}.`,
        };
      case 'anomaly':
        return {
          short: 'Anomaly',
          long: 'Anomaly: no way of running the committed transactions one at a time gives these results.',
        };
      case 'trivial':
        return v.committed === 0
          ? { short: 'Nothing committed', long: 'Nothing committed.' }
          : { short: 'Only one committed', long: 'Only one transaction committed, so there is nothing to reorder.' };
      case 'too-many':
        return { short: 'Not checked', long: 'Too many transactions to try every order.' };
    }
  },
  result: (r) => {
    if (r.kind === 'tag') return r.tag;
    if (r.kind === 'count') return `${r.count} ${r.count === 1 ? 'row' : 'rows'}`;
    return r.rows.length === 0 ? 'no rows' : values(r);
  },
  error: (e) => {
    switch (e.kind) {
      case 'concurrent-update':
        return 'The row was changed by a transaction that committed after this snapshot was taken. Overwriting it would erase that change, so PostgreSQL refuses. Run the whole transaction again.';
      case 'concurrent-delete':
        return 'The row was deleted by a transaction that committed after this snapshot was taken. Run the whole transaction again.';
      case 'rw-dependency':
        return 'Reads and writes of overlapping transactions formed a pattern that might not match any serial order. PostgreSQL cancels one of them, even when the pattern turns out harmless. Run the whole transaction again.';
      case 'unique':
        return 'A row with this id already exists, committed or added by this same transaction, so the primary key rejects the insert.';
      case 'deadlock':
        return 'Waiting here would close a circle of transactions waiting for each other. PostgreSQL breaks it by cancelling the session whose check finds the circle, here the last one to start waiting.';
      case 'lock-not-available':
        return 'Someone else holds the row, and NOWAIT asks for an error instead of a wait.';
      case 'in-failed-transaction':
        return 'An earlier error already ruined this transaction. Nothing runs until it ends with ROLLBACK.';
    }
  },
  event: (e) => {
    switch (e.type) {
      case 'begin':
        return e.level === 'rc' || e.level === 'ru'
          ? `Opens a transaction at ${levelNames[e.level]}. ${e.level === 'ru' ? 'PostgreSQL treats it as READ COMMITTED. ' : ''}Each statement will take its own snapshot.`
          : `Opens a transaction at ${levelNames[e.level]}. The snapshot comes with the first query, not now.`;
      case 'nested-begin':
        return 'A transaction is already open, so this BEGIN only gives a warning.';
      case 'no-transaction':
        return 'There is no open transaction, so this only gives a warning.';
      case 'autocommit':
        return 'No BEGIN before it, so this statement is a transaction of its own.';
      case 'snapshot':
        return e.scope === 'statement'
          ? 'Takes a fresh snapshot for this statement.'
          : 'First query: takes the one snapshot this transaction will keep until the end.';
      case 'snapshot-reused':
        return 'Reuses the snapshot from its first query, so later commits stay invisible.';
      case 'sees-old-version':
        return `Row ${e.id}: ${e.writer} ${e.deleted ? 'deleted' : 'changed'} it ${e.writerState === 'running' ? 'but has not committed' : 'and committed too late for this snapshot'}, so this statement reads the older version.`;
      case 'row-hidden':
        return `Row ${e.id} from ${e.writer} stays invisible: ${e.writerState === 'running' ? 'it is not committed' : 'it was committed after the snapshot'}.`;
      case 'wait':
        if (e.reason === 'unique')
          return `${e.on} has an unfinished change to id ${e.id}. Whether this is a duplicate depends on how ${e.on} ends, so it waits.`;
        if (e.reason === 'queue') return `${e.on} is already first in line for row ${e.id}, so this session queues behind it.`;
        return `${e.on} holds row ${e.id}. This session waits until ${e.on} ends.`;
      case 'woke':
        if (e.outcome === 'queue') return `It is now first in line for row ${e.id}.`;
        return `${e.on} ${e.outcome === 'committed' ? 'committed' : 'rolled back'}, so the wait for row ${e.id} is over.`;
      case 'recheck':
        return e.passed
          ? `Row ${e.id} changed during the wait. READ COMMITTED moves on to the newest version, checks the WHERE again and it still matches.`
          : `Row ${e.id} changed during the wait. READ COMMITTED checks the WHERE again on the newest version, and it no longer matches, so the row is left out.`;
      case 'row-gone':
        return `Row ${e.id} was deleted during the wait, so it is left out.`;
      case 'row-skipped':
        return `Row ${e.id} is locked${e.on ? ` by ${e.on}` : ''}. SKIP LOCKED steps over it.`;
      case 'locked':
        return `Locks row ${e.id} ${e.mode === 'update' ? 'for update: nobody else can change or lock it' : 'for share: others can share it, nobody can change it'} until the end of the transaction.`;
      case 'wrote':
        if (e.op === 'insert') return `Adds row ${e.id}, stamped xmin ${e.xid}. Others cannot see it before the commit.`;
        if (e.op === 'delete')
          return `Stamps row ${e.id} with xmax ${e.xid}. It is still there for everyone else until the commit.`;
        return `Writes a new version of row ${e.id} (xmin ${e.xid}) and stamps the old one with xmax ${e.xid}. The row is now locked.`;
      case 'rw-edge':
        return `Dependency noted: ${e.from} read something that ${e.to} changed, so ${e.from} would have to come before ${e.to}.`;
      case 'doomed':
        return `Two dependencies in a row pass through ${e.tx}, so PostgreSQL marks ${e.tx} to fail on its next action.`;
      case 'committed':
        return e.xid === null
          ? 'Commits. It wrote nothing, so it never needed an xid.'
          : `Commits. From now on, new snapshots see the work of xid ${e.xid}, and its row locks are gone.`;
      case 'rolled-back':
        return e.afterError
          ? 'So everything it did is undone and its locks are released.'
          : 'Rolls back. Its versions stay on disk but nobody will ever see them.';
      case 'closed-failed':
        return 'Closes the failed transaction. Everything it did was already undone.';
    }
  },
  sqlError: (e) => {
    switch (e.problem) {
      case 'empty':
        return 'Write a statement.';
      case 'unknown-statement':
        return `"${e.detail}" is not supported here.`;
      case 'expected':
        return `Could not read this. Check near: ${e.detail}`;
      case 'unknown-column':
        return e.detail ? `This table has no column "${e.detail}".` : 'A column name is missing.';
      case 'unknown-table':
        return e.detail ? `There is no table "${e.detail}" in this scenario.` : 'The table name is missing.';
      case 'id-is-fixed':
        return 'Changing id is not supported.';
      case 'number-too-big':
        return 'Use numbers up to 1,000,000.';
      case 'aggregate-lock':
        return 'PostgreSQL does not allow FOR UPDATE or FOR SHARE with count, sum, min or max.';
      case 'aggregate-limit':
        return 'LIMIT with count, sum, min or max is not supported here.';
      case 'value-count':
        return `INSERT needs ${e.detail} values, one per column.`;
      case 'duplicate-column':
        return `"${e.detail}" is set twice.`;
      case 'trailing':
        return `Did not expect "${e.detail}" there.`;
    }
  },
};

const pt: Strings = {
  tagline: 'Duas ou três transações puxam as mesmas linhas. Avance passo a passo e veja quem ganha no PostgreSQL, e por quê.',
  source: 'Código-fonte',
  langSwitch: 'Idioma',
  theme: { label: 'Tema', auto: 'Automático', light: 'Claro', dark: 'Escuro' },
  scenario: 'Cenário',
  custom: 'Seu próprio roteiro',
  customStory: 'Você mudou o roteiro. O link copiado leva a sua versão.',
  groups: {
    reads: 'O que uma leitura enxerga',
    'lost-update': 'Atualização perdida e correções',
    serializable: 'Além dos snapshots',
    locks: 'Locks e filas',
  },
  tryThis: 'Experimente:',
  timeline: 'Linha do tempo',
  levelFor: (lane) => `Nível de isolamento de T${lane}`,
  start: 'Início',
  addStep: (lane) => `Adicionar passo a T${lane}`,
  addLane: 'Adicionar uma terceira transação',
  removeLane: 'Remover T3',
  reset: 'Desfazer minhas mudanças',
  share: 'Copiar link',
  shared: 'Link copiado',
  shareFailed: 'Copie da barra de endereço',
  first: 'Ir para o início',
  back: 'Voltar um passo',
  forward: 'Avançar',
  last: 'Ir para o fim',
  position: (step, total) => (step === 0 ? `Início, ${total} passos` : `Passo ${step} de ${total}`),
  edit: {
    open: 'Editar passo',
    sql: 'SQL deste passo',
    apply: 'Aplicar',
    cancel: 'Cancelar',
    remove: 'Excluir',
    up: 'Mover para antes',
    down: 'Mover para depois',
    lane: (lane) => `Mover para T${lane}`,
    hint: 'SELECT, INSERT, UPDATE, DELETE, BEGIN, COMMIT ou ROLLBACK nesta tabela. Só números inteiros.',
  },
  status: { idle: 'sem transação', running: 'em transação', waiting: 'esperando', failed: 'falhou, precisa de ROLLBACK' },
  queued: 'Ainda não enviado: esta sessão continua esperando.',
  waitingFor: (who, id) => `Esperando ${who} (linha ${id})`,
  finishedLater: 'depois da espera',
  slack: 'Corda frouxa: ninguém está esperando.',
  pull: (waiter, holder, id) => `${waiter} espera ${holder} na linha ${id}`,
  snapDeadlock: (who) => `Deadlock: o PostgreSQL cancelou ${who} para quebrar o círculo`,
  snapSerialization: (who) => `${who} foi cancelada: não dava para serializar`,
  explain: 'O que acabou de acontecer',
  explainStart: 'Nada rodou ainda. A tabela tem as linhas iniciais, todas gravadas por uma transação anterior já confirmada.',
  versions: {
    title: 'Versões das linhas',
    help: 'Um UPDATE nunca sobrescreve: carimba a versão antiga com xmax e cria uma nova com xmin.',
    version: 'Linha',
    live: 'nenhum',
    seenBy: 'Visível para',
    nobody: 'nenhuma transação aberta',
    lockedBy: 'com lock de',
    aborted: 'desfeita',
    running: 'sem commit',
    deletedBy: 'apagada',
    setup: 'inicial',
  },
  snapshots: {
    title: 'Snapshots',
    help: 'Um snapshot é a lista de quais transações já tinham terminado. Todo o resto fica invisível.',
    none: 'Ainda sem snapshot. Quem o tira é a primeira consulta, não o BEGIN.',
    noXid: 'ainda sem xid (não gravou nada)',
    xid: 'xid',
    sees: 'enxerga o que foi confirmado por',
    doomed: 'Marcada para falhar: a próxima ação dela vai dar erro.',
  },
  dependencies: {
    title: 'Controle do SERIALIZABLE',
    help: 'Uma seta quer dizer que a primeira leu algo que a segunda mudou, então a primeira precisa vir antes. Duas setas seguidas podem fechar um círculo, e o PostgreSQL prefere cancelar alguém a arriscar.',
    none: 'Nenhuma dependência de leitura e escrita.',
    readLocks: 'Locks de leitura (nunca bloqueiam)',
    scope: { table: 'tabela inteira', page: 'página inteira', row: 'linha', index: 'página da chave primária' },
    edge: (from, to) => `${from} leu o que ${to} mudou`,
  },
  compare: {
    title: 'Os mesmos passos em cada nível',
    help: 'O roteiro inteiro, até o fim, com todas as transações no mesmo nível.',
    level: 'Nível',
    verdict: 'Resultado',
    final: 'Linhas finais',
    use: 'Usar este nível',
    current: 'em uso',
    errors: (list) => `Erros: ${list}`,
    stuck: (list) => `Ainda esperando: ${list}`,
    empty: 'vazia',
  },
  startRows: {
    title: 'Linhas iniciais',
    add: 'Adicionar linha',
    remove: (id) => `Remover linha ${id}`,
    cell: (col, id) => `${col} da linha ${id}`,
  },
  keyboard: {
    title: 'Teclado',
    keys: [
      ['← →', 'voltar e avançar um passo'],
      ['Home End', 'início e fim'],
      ['Tab', 'chegar a um passo; Enter abre a edição'],
      ['Alt + ↑ ↓', 'mover o passo em foco para antes ou depois'],
      ['Alt + ← →', 'mover para outra transação'],
      ['Delete', 'excluir'],
    ],
  },
  about: {
    title: 'Até onde confiar nisto',
    body: 'Isto é um modelo do PostgreSQL, não o PostgreSQL. Ele é testado repetindo roteiros num servidor real e comparando resultados, erros, esperas e versões das linhas. O modelo supõe que id = n usa a chave primária, que qualquer outro filtro varre a tabela e que a tabela cabe numa página. Numa tabela grande o PostgreSQL pode escolher outros planos, então o SERIALIZABLE pode cancelar em casos diferentes.',
  },
  verdict: (v) => {
    switch (v.kind) {
      case 'serial':
        return {
          short: `Igual a ${v.order.join(' e depois ')}`,
          long: `Seguro: tudo o que foi confirmado parece ter rodado uma transação por vez, ${v.order.join(' e depois ')}.`,
        };
      case 'anomaly':
        return {
          short: 'Anomalia',
          long: 'Anomalia: não há como rodar as transações confirmadas uma por vez e chegar a estes resultados.',
        };
      case 'trivial':
        return v.committed === 0
          ? { short: 'Nada confirmado', long: 'Nenhuma transação foi confirmada.' }
          : { short: 'Só uma confirmada', long: 'Só uma transação foi confirmada, então não há o que reordenar.' };
      case 'too-many':
        return { short: 'Não verificado', long: 'Transações demais para testar todas as ordens.' };
    }
  },
  result: (r) => {
    if (r.kind === 'tag') return r.tag;
    if (r.kind === 'count') return `${r.count} ${r.count === 1 ? 'linha' : 'linhas'}`;
    return r.rows.length === 0 ? 'nenhuma linha' : values(r);
  },
  error: (e) => {
    switch (e.kind) {
      case 'concurrent-update':
        return 'A linha foi alterada por uma transação confirmada depois deste snapshot. Sobrescrever apagaria essa mudança, então o PostgreSQL recusa. Rode a transação inteira de novo.';
      case 'concurrent-delete':
        return 'A linha foi apagada por uma transação confirmada depois deste snapshot. Rode a transação inteira de novo.';
      case 'rw-dependency':
        return 'Leituras e escritas de transações simultâneas formaram um padrão que pode não caber em nenhuma ordem serial. O PostgreSQL cancela uma delas, mesmo quando o padrão era inofensivo. Rode a transação inteira de novo.';
      case 'unique':
        return 'Já existe uma linha com este id, confirmada ou criada por esta mesma transação, então a chave primária recusa o insert.';
      case 'deadlock':
        return 'Esperar aqui fecharia um círculo de transações esperando umas pelas outras. O PostgreSQL quebra o círculo cancelando a sessão cuja checagem o encontra, aqui a última que começou a esperar.';
      case 'lock-not-available':
        return 'Outra transação segura a linha, e NOWAIT pede um erro em vez de esperar.';
      case 'in-failed-transaction':
        return 'Um erro anterior já estragou esta transação. Nada roda até ela terminar com ROLLBACK.';
    }
  },
  event: (e) => {
    switch (e.type) {
      case 'begin':
        return e.level === 'rc' || e.level === 'ru'
          ? `Abre uma transação em ${levelNames[e.level]}. ${e.level === 'ru' ? 'O PostgreSQL trata como READ COMMITTED. ' : ''}Cada comando vai tirar o próprio snapshot.`
          : `Abre uma transação em ${levelNames[e.level]}. O snapshot vem com a primeira consulta, não agora.`;
      case 'nested-begin':
        return 'Já existe uma transação aberta, então este BEGIN só gera um aviso.';
      case 'no-transaction':
        return 'Não há transação aberta, então isto só gera um aviso.';
      case 'autocommit':
        return 'Sem BEGIN antes, este comando é uma transação por si só.';
      case 'snapshot':
        return e.scope === 'statement'
          ? 'Tira um snapshot novo para este comando.'
          : 'Primeira consulta: tira o único snapshot que a transação vai usar até o fim.';
      case 'snapshot-reused':
        return 'Reaproveita o snapshot da primeira consulta, então commits posteriores continuam invisíveis.';
      case 'sees-old-version':
        return `Linha ${e.id}: ${e.writer} ${e.deleted ? 'apagou' : 'alterou'}, ${e.writerState === 'running' ? 'mas ainda não confirmou' : 'mas confirmou tarde demais para este snapshot'}, então este comando lê a versão mais antiga.`;
      case 'row-hidden':
        return `A linha ${e.id} de ${e.writer} continua invisível: ${e.writerState === 'running' ? 'ainda não foi confirmada' : 'foi confirmada depois do snapshot'}.`;
      case 'wait':
        if (e.reason === 'unique')
          return `${e.on} tem uma mudança inacabada no id ${e.id}. Se isto é duplicata depende de como ${e.on} terminar, então espera.`;
        if (e.reason === 'queue') return `${e.on} já é a primeira da fila pela linha ${e.id}, então esta sessão entra atrás.`;
        return `${e.on} segura a linha ${e.id}. Esta sessão espera até ${e.on} terminar.`;
      case 'woke':
        if (e.outcome === 'queue') return `Agora é a primeira da fila pela linha ${e.id}.`;
        return `${e.on} ${e.outcome === 'committed' ? 'confirmou' : 'desfez tudo'}, então acabou a espera pela linha ${e.id}.`;
      case 'recheck':
        return e.passed
          ? `A linha ${e.id} mudou durante a espera. O READ COMMITTED passa para a versão mais nova, reavalia o WHERE e ela ainda atende.`
          : `A linha ${e.id} mudou durante a espera. O READ COMMITTED reavalia o WHERE na versão mais nova e ela não atende mais, então fica de fora.`;
      case 'row-gone':
        return `A linha ${e.id} foi apagada durante a espera, então fica de fora.`;
      case 'row-skipped':
        return `A linha ${e.id} está com lock${e.on ? ` de ${e.on}` : ''}. SKIP LOCKED passa por cima.`;
      case 'locked':
        return `Pega o lock da linha ${e.id} ${e.mode === 'update' ? 'para update: ninguém mais pode alterar nem pegar lock' : 'para share: outros podem compartilhar, ninguém pode alterar'} até o fim da transação.`;
      case 'wrote':
        if (e.op === 'insert') return `Cria a linha ${e.id} com xmin ${e.xid}. Os outros só a veem depois do commit.`;
        if (e.op === 'delete') return `Carimba a linha ${e.id} com xmax ${e.xid}. Para os outros ela continua lá até o commit.`;
        return `Grava uma nova versão da linha ${e.id} (xmin ${e.xid}) e carimba a antiga com xmax ${e.xid}. A linha agora está com lock.`;
      case 'rw-edge':
        return `Dependência anotada: ${e.from} leu algo que ${e.to} mudou, então ${e.from} teria que vir antes de ${e.to}.`;
      case 'doomed':
        return `Duas dependências seguidas passam por ${e.tx}, então o PostgreSQL marca ${e.tx} para falhar na próxima ação.`;
      case 'committed':
        return e.xid === null
          ? 'Confirma. Não gravou nada, então nem precisou de xid.'
          : `Confirma. A partir daqui, novos snapshots enxergam o trabalho do xid ${e.xid}, e os locks dele somem.`;
      case 'rolled-back':
        return e.afterError
          ? 'Então tudo o que ela fez é desfeito e os locks são liberados.'
          : 'Desfaz tudo. As versões dela ficam no disco, mas ninguém nunca vai vê-las.';
      case 'closed-failed':
        return 'Fecha a transação que falhou. O que ela fez já tinha sido desfeito.';
    }
  },
  sqlError: (e) => {
    switch (e.problem) {
      case 'empty':
        return 'Escreva um comando.';
      case 'unknown-statement':
        return `"${e.detail}" não é aceito aqui.`;
      case 'expected':
        return `Não deu para entender. Confira perto de: ${e.detail}`;
      case 'unknown-column':
        return e.detail ? `Esta tabela não tem a coluna "${e.detail}".` : 'Falta o nome de uma coluna.';
      case 'unknown-table':
        return e.detail ? `Não existe a tabela "${e.detail}" neste cenário.` : 'Falta o nome da tabela.';
      case 'id-is-fixed':
        return 'Não é possível alterar o id.';
      case 'number-too-big':
        return 'Use números até 1.000.000.';
      case 'aggregate-lock':
        return 'O PostgreSQL não aceita FOR UPDATE nem FOR SHARE com count, sum, min ou max.';
      case 'aggregate-limit':
        return 'LIMIT com count, sum, min ou max não é aceito aqui.';
      case 'value-count':
        return `O INSERT precisa de ${e.detail} valores, um por coluna.`;
      case 'duplicate-column':
        return `"${e.detail}" aparece duas vezes no SET.`;
      case 'trailing':
        return `Não esperava "${e.detail}" ali.`;
    }
  },
};

export const strings: Record<Lang, Strings> = { en, pt };

export function preferredLang(): Lang {
  const languages = navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  for (const l of languages) {
    if (l.toLowerCase().startsWith('pt')) return 'pt';
    if (l.toLowerCase().startsWith('en')) return 'en';
  }
  return 'en';
}
