import { readFileSync } from "node:fs";
import { join } from "node:path";

import { database } from "./database";

const migrationsDirectory = join(import.meta.dir, "migrations");

const migrationFiles = [
  "001_create_tasks.sql",
  "002_add_workspace_path.sql",
  "003_create_task_logs.sql",
  "004_create_task_phases.sql",
  "005_allow_awaiting_approval.sql",
];

database.exec(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );
`);

const isMigrationApplied = database.query(
  "SELECT name FROM schema_migrations WHERE name = ?",
);

for (const migrationFile of migrationFiles) {
  const applied = isMigrationApplied.get(migrationFile);

  if (applied) continue;

  const sql = readFileSync(
    join(migrationsDirectory, migrationFile),
    "utf-8",
  );

  const applyMigration = database.transaction(() => {
    database.exec(sql);

    database
      .query(
        "INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)",
      )
      .run(migrationFile, new Date().toISOString());
  });

  applyMigration();

  console.log(`Applied migration: ${migrationFile}`);
}