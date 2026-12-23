# Changelog

## 0.1.1

- The explanation of a duplicate id inserted by the same open transaction no longer says that the other row was committed.

## 0.1.0

First version.

- Engine for READ COMMITTED, REPEATABLE READ and SERIALIZABLE as PostgreSQL implements them: row versions, snapshots, row locks, rechecks after a wait, unique conflicts, deadlocks and SSI.
- Playground with thirteen scenarios, an editable timeline, a comparison of levels and shareable links, in English and Brazilian Portuguese.
- Conformance test that replays scenarios and random schedules on a real PostgreSQL.
