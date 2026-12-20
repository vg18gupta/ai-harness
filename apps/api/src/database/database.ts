import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const databasePath = resolve(
  import.meta.dir,
  "../../../../.data/ai-harness.db",
);

mkdirSync(dirname(databasePath), { recursive: true });

const database = new Database(databasePath, {
  create: true,
});

database.exec("PRAGMA journal_mode = WAL;");
database.exec("PRAGMA foreign_keys = ON;");

export { database };