import type { DatabaseSync } from 'node:sqlite';

export type Migration = {
  /** Shown in the log. */
  name: string;
  run: (db: DatabaseSync) => void;
};

/**
 * Every change to the database, in order. Never edit a released one: add a new one at the end.
 * After a release, also add a sample database of that version to test/fixtures.
 */
export const migrations: Migration[] = [
  {
    name: 'first version',
    run: (db) =>
      db.exec(`
        CREATE TABLE settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        ) STRICT, WITHOUT ROWID;

        CREATE TABLE groups (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL CHECK (trim(name) <> ''),
          deleted_at TEXT
        ) STRICT;
        CREATE UNIQUE INDEX groups_by_name ON groups (name COLLATE NOCASE) WHERE deleted_at IS NULL;

        -- Days are whole numbers since 1 January 1970, see shared/time.ts.
        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL CHECK (trim(name) <> ''),
          notes TEXT NOT NULL DEFAULT '',
          group_id TEXT REFERENCES groups (id) ON DELETE RESTRICT,
          every INTEGER NOT NULL CHECK (every BETWEEN 1 AND 999),
          unit TEXT NOT NULL CHECK (unit IN ('d', 'w', 'm', 'y')),
          first_due INTEGER NOT NULL,
          message TEXT NOT NULL CHECK (message IN ('daily', 'own', 'none')),
          message_before INTEGER NOT NULL DEFAULT 0 CHECK (message_before >= 0),
          message_time TEXT NOT NULL DEFAULT '18:30',
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          changed_at TEXT NOT NULL,
          deleted_at TEXT
        ) STRICT;

        -- RESTRICT, never CASCADE: history may not vanish as a side effect.
        CREATE TABLE completions (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE RESTRICT,
          day INTEGER NOT NULL,
          recorded_at TEXT NOT NULL,
          undone_at TEXT
        ) STRICT;
        CREATE INDEX completions_by_task ON completions (task_id, day);

        CREATE TABLE pauses (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE RESTRICT,
          from_day INTEGER NOT NULL,
          to_day INTEGER CHECK (to_day IS NULL OR to_day >= from_day)
        ) STRICT;
        CREATE UNIQUE INDEX one_open_pause ON pauses (task_id) WHERE to_day IS NULL;

        -- Written only after ntfy accepted a message, so no task is skipped.
        CREATE TABLE mentions (
          task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE RESTRICT,
          due_day INTEGER NOT NULL,
          sent_at TEXT NOT NULL,
          PRIMARY KEY (task_id, due_day)
        ) STRICT, WITHOUT ROWID;

        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          device TEXT NOT NULL,
          created_at TEXT NOT NULL,
          used_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        ) STRICT;
      `),
  },
];
