CREATE TABLE tasks_new (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (
      status IN (
        'pending',
        'running',
        'awaiting_approval',
        'completed',
        'failed',
        'cancelled'
      )
    ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  workspace_path TEXT NOT NULL DEFAULT ''
);

INSERT INTO tasks_new (
  id,
  title,
  description,
  status,
  created_at,
  updated_at,
  workspace_path
)
SELECT
  id,
  title,
  description,
  status,
  created_at,
  updated_at,
  workspace_path
FROM tasks;

DROP TABLE tasks;

ALTER TABLE tasks_new RENAME TO tasks;

CREATE INDEX IF NOT EXISTS idx_tasks_created_at
ON tasks(created_at);