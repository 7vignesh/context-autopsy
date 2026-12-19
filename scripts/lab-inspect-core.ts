import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { formatReport, verifyStoredReport } from "@context-autopsy/autopsy";
import type { AttributionReport } from "@context-autopsy/autopsy";
import { Db, SqliteInvestigationStore, StorageError } from "@context-autopsy/storage";
import type { StoredInvestigation } from "@context-autopsy/storage";

export interface InspectContext {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface InspectArgs {
  readonly db: string | undefined;
  readonly errors: readonly string[];
}

/** Strict parsing: only `--db <file>` is accepted; an unknown option is an error, never a guess. */
export function parseInspectArgs(argv: readonly string[]): InspectArgs {
  const errors: string[] = [];
  const values = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i] ?? "";
    if (flag === "--db") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) errors.push("--db needs a value");
      else {
        values.set(flag, [...(values.get(flag) ?? []), value]);
        i += 1;
      }
    } else errors.push(`unknown option "${flag.slice(0, 40)}"`);
  }
  const all = values.get("--db") ?? [];
  if (all.length > 1) errors.push("--db may be given only once");
  return { db: all[0], errors };
}

/**
 * Lists every stored investigation in a database opened read-only and rebuilds its attribution
 * report from the stored rows. Reads no `.env`, makes no model request, initializes no Sentry and
 * never writes to the database. Exit code 0 only when every stored report is reproduced exactly.
 */
export function runLabInspect(argv: readonly string[], ctx: InspectContext): number {
  const fail = (message: string, issues: readonly string[] = []): number => {
    ctx.err(`lab:inspect failed: ${message}`);
    for (const issue of issues) ctx.err(`  - ${issue}`);
    return 2;
  };
  const { db: dbArg, errors } = parseInspectArgs(argv);
  if (errors.length > 0) return fail("invalid command line; nothing was read", errors);
  if (dbArg === undefined) return fail("--db <file> is required: name the database to inspect");
  const path = resolve(dbArg);
  if (!existsSync(path))
    return fail("the database does not exist", [`looked for ${basename(path)}`]);

  let db: Db;
  try {
    db = Db.openReadOnly(path, 5);
  } catch (error) {
    const message =
      error instanceof StorageError ? error.message : "The database could not be opened";
    return fail("the database could not be opened for reading", [message]);
  }
  try {
    const store = new SqliteInvestigationStore(db);
    const stored = store
      .list()
      .map((summary) => store.get(summary.investigationId))
      .filter((record): record is StoredInvestigation => record !== undefined);
    if (stored.length === 0) {
      ctx.out("No stored investigations in this database.");
      return 1;
    }
    ctx.out("STORED INVESTIGATIONS (read only; report rebuilt from rows; no model request)");
    let allReproducible = true;
    for (const s of stored) {
      const check = verifyStoredReport(s);
      const report = s.report?.body as AttributionReport | undefined;
      const consistent =
        report !== undefined && report.investigationId === s.investigationId && check.reproducible;
      if (!consistent) allReproducible = false;
      ctx.out("");
      ctx.out(`Investigation ${s.investigationId}`);
      ctx.out(`  scenario         ${s.scenarioId}`);
      ctx.out(`  state            ${s.state}`);
      ctx.out(`  source           ${s.sourceProvider} / ${s.sourceModel} (${s.sourceMode} mode)`);
      ctx.out(`  source verdict   ${s.sourceResult}${s.diagnostic ? " (diagnostic)" : ""}`);
      ctx.out(`  evidence kind    ${report?.evidence.kind ?? "no report"}`);
      ctx.out(`  trace ID         ${s.traceId ?? "none recorded"}`);
      ctx.out(
        `  statistical      ${check.methodVersion ?? "no report"} (current ${check.currentMethodVersion})`,
      );
      ctx.out(`  report rebuilt from rows: ${consistent ? "identical" : "MISMATCH"}`);
      if (report === undefined)
        ctx.out("  No attribution report is stored for this investigation.");
      else for (const line of formatReport(report, s.investigationId)) ctx.out(line);
    }
    ctx.out("");
    ctx.out(
      allReproducible
        ? "Every stored investigation report was reproduced exactly from its rows."
        : "At least one stored investigation report could not be reproduced.",
    );
    return allReproducible ? 0 : 1;
  } finally {
    try {
      db.close();
    } catch {
      // Already closed.
    }
  }
}
