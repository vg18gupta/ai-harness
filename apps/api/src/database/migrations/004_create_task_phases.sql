
CREATE TABLE IF NOT EXISTS task_phases (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  phase_type TEXT NOT NULL CHECK (
    phase_type IN ('brainstorm', 'planning', 'implementation')
  ),
  status TEXT NOT NULL CHECK (
    status IN (
      'pending',
      'running',
      'awaiting_approval',
      'completed',
      'failed',
      'skipped'
    )
  ),
  sequence INTEGER NOT NULL,
  input_json TEXT NOT NULL DEFAULT '{}',
  output_text TEXT,
  feedback TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  UNIQUE (task_id, phase_type)
);

CREATE INDEX IF NOT EXISTS idx_task_phases_task_sequence
ON task_phases(task_id, sequence);
