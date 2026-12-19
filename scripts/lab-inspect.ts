/**
 * Read-only inspection of stored investigations in a Context Autopsy database.
 *
 *   pnpm lab:inspect --db <file>
 *
 * Opens the database read-only, prints each stored investigation and rebuilds its attribution
 * report from the stored rows. It reads no `.env`, makes no model request, sends no Sentry event
 * and never writes to the database. Exit code 0 only when every report matches its rows.
 */
import { runLabInspect } from "./lab-inspect-core.js";

const code = runLabInspect(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
process.exit(code);
