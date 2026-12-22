# cabo-de-guerra

A playground that shows what PostgreSQL does when two or three transactions run at the same time. Step through a script, move steps around, change the isolation level, and see who waits, who fails and why.

**Try it: <https://guireboko.github.io/cabo-de-guerra/>**

![A deadlock in the playground: two timelines drawn as ropes, an explanation of the step beside them, and a snapped rope on top](docs/screenshot.png)

*Cabo de guerra* is Portuguese for tug of war. The rope at the top is taut when one transaction waits for another, and snaps when PostgreSQL cancels one.

## What you can see

- Every physical version of every row, with its `xmin` and `xmax`, and which transactions can see it.
- Each transaction's snapshot, and when it was taken.
- Who waits for whose lock, queues behind a lock, and deadlocks.
- The read/write dependencies behind SERIALIZABLE errors.
- Whether the result matches any way of running the committed transactions one at a time.
- The same script at READ COMMITTED, REPEATABLE READ and SERIALIZABLE, side by side.

There are thirteen scenarios: non-repeatable read, phantom, a `DELETE` that misses its row, lost update and three fixes, write skew, the read-only anomaly, a needless SERIALIZABLE cancellation, deadlock, a `SKIP LOCKED` job queue, and two inserts racing for one key. You can edit any of them and share the result as a link.

Steps can be dragged between lanes or moved with the keyboard. The page is in English and Brazilian Portuguese, and makes no requests to other sites.

## How the engine is checked

The engine in `src/engine` is plain TypeScript with no dependencies. It takes a script and returns every intermediate state. It is a model, so it could be wrong, and the conformance test exists to find out.

The test sends each script to a real PostgreSQL over separate connections. After every step it compares:

- rows, counts and command tags
- SQLSTATE and message of every error
- which sessions are blocked, and by whom (`pg_blocking_pids`)
- the committed table
- each row version on the page, with its `xmin` and `xmax` (`pageinspect`)

Scripts are the thirteen scenarios, each as written and at four levels, plus seeded random ones that mix levels, locks, waits and errors.

Last local run, on Windows, with no disagreement left:

| PostgreSQL | Scripts | Of them random | Steps |
| --- | --- | --- | --- |
| 16.16 | 2,565 | 2,500 | 32,896 |
| 17.12 | 2,565 | 2,500 | 33,160 |
| 18.7 | 2,565 | 2,500 | 33,118 |
| 19.0 | 2,565 | 2,500 | 32,923 |

Two details about that comparison:

- When one commit wakes two sessions, they really run at the same time and either may go first. The engine lists every order it considers possible, and PostgreSQL must match one of them exactly. This came up in 271 of those 10,260 scripts.
- PostgreSQL 19 reworded one error, for locking a row that was deleted. The engine uses the older wording, and the test expects the new one on 19.

Run it yourself with `npm run conformance:local`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Limitations

**It covers a small part of SQL.** One table, integer columns, a primary key on `id`, up to three sessions. No foreign keys, `ON CONFLICT`, savepoints, `READ ONLY` transactions, `FOR NO KEY UPDATE` or `FOR KEY SHARE`.

**SERIALIZABLE depends on the query plan.** PostgreSQL cancels transactions based on what they *might* have read, so it sometimes cancels one that did no harm. How often depends on how much each read covers. The model assumes:

- `id = n` uses the primary key. It covers that row plus the index page, so it conflicts with any insert into a table this small. In a large table the index has many pages and most inserts would not conflict.
- Any other filter scans and covers the whole table. With a suitable index, PostgreSQL could cover less.
- The table fits on one page. A third row read by `id` turns the row locks into a page lock, as with the default `max_pred_locks_per_page`.

The test forces PostgreSQL to use these same plans. On your tables the planner decides, so expect cancellations in different places.

**Deadlock victims depend on timing.** PostgreSQL cancels whichever session first runs its check after `deadlock_timeout` and finds the circle. The model assumes steps are further apart than that, which makes it the last session to start waiting.

**No vacuum.** Old versions stay listed forever.

## Alternatives

Several projects explore the same subject, and one of them may suit you better:

- [Hermitage](https://github.com/ept/hermitage) documents what the isolation levels of many databases really do, as scripts to run by hand.
- [IsoLab](https://github.com/anishmehta24/isolab) compares two-phase locking and MVCC engines, with a polished visualizer, a lock table and links to exact steps. Pick it to learn the general theory. Its operations are reads and writes of keys, not PostgreSQL statements.
- [txscope](https://github.com/birthdates/txscope) analyses schedules in a small language of its own at six levels and draws the dependency graph.
- [boringSQL's MVCC visualizer](https://boringsql.com/visualizers/mvcc/) shows two sessions on one heap page, including `VACUUM`.
- [Phantom Read](https://github.com/ctkrug/phantom-read) and [TransactionLab](https://github.com/Lishhhh07/Transactionlabfinal) teach the classic anomalies step by step.
- [PostgreSQL isolation levels](https://dev.solita.fi/2026/02/13/postgresql-isolation-levels.html) is an article with interactive demos.

What this one adds is PostgreSQL's own row-level behaviour in an editable script, checked against the real server.

The scenario of the `DELETE` that misses its row comes from the [PostgreSQL manual](https://www.postgresql.org/docs/current/transaction-iso.html). The read-only anomaly was described by Fekete, O'Neil and O'Neil in 2004.

## Development

```sh
npm install
npm run dev
```

Node 22 or newer. The page uses [Preact](https://preactjs.com) and the [Barlow](https://github.com/jpt/barlow) typeface (SIL Open Font License), both served with it.

## Em português

O cabo-de-guerra mostra o que o PostgreSQL faz quando duas ou três transações rodam ao mesmo tempo. Você avança passo a passo, muda a ordem dos comandos e o nível de isolamento, e vê quem espera, quem falha e por quê, com as versões das linhas (`xmin` e `xmax`), os snapshots e os locks. A página tem versão em português e escolhe o idioma pelo navegador.

O motor é um modelo, não o PostgreSQL. Ele é testado repetindo os cenários e milhares de roteiros aleatórios num servidor real e comparando resultados, erros, esperas e versões das linhas. As limitações estão descritas acima, em inglês, e resumidas no rodapé da página.

## License

[MIT](LICENSE). Built with AI assistance.
