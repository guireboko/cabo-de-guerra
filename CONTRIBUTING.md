# Contributing

You need Node 22 or newer.

```sh
npm install
npm run dev                 # the playground, with reload
npm run typecheck
npm test                    # engine, SQL subset, links and texts
npm run conformance:local   # compares the engine with a real PostgreSQL
```

`conformance:local` starts a throwaway server from the `embedded-postgres` package in a temporary folder. To use your own server instead, set `CABO_PG_URL` and run `npm run conformance`. Use an empty database: the test drops and creates tables, and it needs superuser rights to shorten `deadlock_timeout` and read raw pages. Turn `autovacuum` off and run nothing else on that server meanwhile, because other transactions change the xids being compared.

| Variable | Meaning | Default |
| --- | --- | --- |
| `CABO_PG_URL` | connection string; without it the test is skipped | none |
| `CABO_SCHEDULES` | number of random schedules | 500 |
| `CABO_SEED` | first seed | 1 |

## Changing the engine

`src/engine` has no dependency on the page. The code follows the structure of PostgreSQL's own (`heapam.c`, `heapam_visibility.c`, `nodeLockRows.c`, `predicate.c`), and comments name the function each part mirrors.

When the engine and PostgreSQL disagree, PostgreSQL is right. Fix the engine, or document the difference in the README. Please do not loosen the comparison. A failure prints the seed and the schedule, so `CABO_SEED=848 CABO_SCHEDULES=1` replays it.

## Adding a scenario

Add it to `src/scenarios.ts` with text in both languages, and add a test in `test/engine.test.ts` for everything the text claims, including the "Try this" hint. The conformance test picks it up by itself.
