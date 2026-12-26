import { openSync, closeSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// SQLite derives new journal and WAL permissions from the database file.
export function openDatabase(path: string): DatabaseSync {
  if (process.platform !== "win32" && path !== ":memory:" && path !== "") {
    try {
      closeSync(openSync(path, "wx", 0o600));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
  return new DatabaseSync(path);
}
