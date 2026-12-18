import type { AttributionReport, EffectReport, InterventionReport, RateReport } from "./report.js";
import type { SuspicionReport } from "./suspicion.js";

const pct = (x: number | undefined): string =>
  x === undefined ? "n/a" : `${Math.round(x * 100)}%`;
const pp = (x: number | undefined): string =>
  x === undefined ? "n/a" : `${x >= 0 ? "+" : "-"}${Math.abs(Math.round(x))} pp`;
const rateText = (r: RateReport): string =>
  r.total === 0
    ? "no runs"
    : `${r.successes}/${r.total} = ${pct(r.rate)} [${pct(r.intervalLow)}-${pct(r.intervalHigh)}]`;
const effectText = (e: EffectReport): string =>
  e.effectPp === undefined
    ? "no estimate"
    : `${pp(e.effectPp)} [${pp(e.intervalLowPp)}, ${pp(e.intervalHighPp)}]`;
export const pad = (text: string, width: number): string =>
  text.length >= width ? text : text + " ".repeat(width - text.length);
export const rule = (out: (l: string) => void, char = "-"): void => out(char.repeat(100));
const wrap = (text: string, width: number, indent: string): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line.length + word.length + 1 > width && line !== "") {
      lines.push(indent + line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  if (line !== "") lines.push(indent + line);
  return lines;
};

function printReport(report: AttributionReport, title: string, out: (l: string) => void): void {
  rule(out, "=");
  out(`INVESTIGATION: ${title}   [${report.evidence.kind.toUpperCase()}]`);
  out(
    `  id ${report.investigationId}  state ${report.state}  seed ${report.seed}  method ${report.methodVersion}`,
  );
  out(
    `  source run: ${report.source.result}${report.source.diagnostic ? " (diagnostic: not an established failure)" : ""}; comparable with source: ${report.comparability.comparable ? "yes" : "NO"}; ` +
      `baseline fidelity ${report.baselineFidelity}; matched settings ${report.matchedSettings}`,
  );
  out(`  model requests: ${report.requests.observed} used, cap ${report.requests.cap}`);
  rule(out);
  out(
    `${pad("condition", 16)}${pad("planned", 8)}${pad("tried", 7)}${pad("concl.", 8)}${pad("inconcl.", 9)}${pad("pass among conclusive [95% CI]", 34)}${pad("pass among all tried [95% CI]", 34)}`,
  );
  const rows = [report.baseline, ...report.interventions].flatMap((c) =>
    c === undefined ? [] : [c],
  );
  for (const c of rows) {
    out(
      `${pad(c.conditionId, 16)}${pad(String(c.counts.planned), 8)}${pad(String(c.counts.attempted), 7)}${pad(String(c.counts.conclusive), 8)}${pad(String(c.counts.inconclusive), 9)}${pad(rateText(c.conclusivePassRate), 34)}${pad(rateText(c.operationalPassRate), 34)}`,
    );
  }
  const extra = rows.filter((c) => c.counts.infrastructureErrors + c.counts.incompleteRuns > 0);
  for (const c of extra)
    out(
      `  note ${c.conditionId}: ${c.counts.infrastructureErrors} infrastructure error(s), ${c.counts.incompleteRuns} incomplete run(s). They count as not passing operationally and are left out of the semantic rate.`,
    );
  if (report.interventions.length > 0) {
    rule(out);
    out(
      "Effect versus the fresh baseline (percentage points, 95% interval). The two effects are separate questions.",
    );
    out(
      `${pad("condition", 16)}${pad("semantic: right when conclusive", 36)}${pad("operational: pass among all tried", 36)}evidence`,
    );
    for (const i of report.interventions as readonly InterventionReport[])
      out(
        `${pad(i.conditionId, 16)}${pad(effectText(i.semantic), 36)}${pad(effectText(i.operational), 36)}${i.evidence}`,
      );
    for (const i of report.interventions)
      out(
        `  ${i.conditionId}: ${i.interventionType}${i.targetRevisionId === undefined ? "" : ` ${i.targetRevisionId}`}. ${i.semantic.wording}`,
      );
  }
  rule(out);
  out(`Conclusion: ${report.conclusion.replaceAll("_", " ")}.`);
  for (const line of wrap(report.headline, 94, "  ")) out(line);
  out("Limitations of this evidence:");
  for (const l of report.limitations)
    for (const [i, line] of wrap(l, 92, "  ").entries())
      out(i === 0 ? `  - ${line.trim()}` : `    ${line.trim()}`);
}

function printRanking(ranking: SuspicionReport, out: (l: string) => void): void {
  out("Candidate ranking (transparent rules; a hypothesis to test, never a verdict):");
  const shown = ranking.candidates.slice(0, 4);
  for (const [i, c] of shown.entries()) {
    out(
      `  #${i + 1} ${pad(c.revisionId, 12)} score ${c.score.toFixed(2)}  position ${c.position}${c.selectedManually ? "  (selected by hand)" : ""}`,
    );
    for (const s of c.signals) {
      out(`       ${s.kind}: ${s.explanation}`);
      const ev = Object.entries(s.evidence)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join("  ");
      if (ev !== "") out(`         evidence: ${ev}`);
    }
  }
  if (ranking.ambiguousTop)
    out(
      "  AMBIGUOUS: the top candidates have the same score. The rules cannot say which one is the problem, so each gets its own removal test.",
    );
  if (ranking.insufficient)
    out("  Not enough evidence to suspect any item. Items must be chosen by hand.");
}

/** The terminal text of a report, as lines. Plain ASCII, no color. */
export function formatReport(report: AttributionReport, title: string): string[] {
  const lines: string[] = [];
  printReport(report, title, (l) => lines.push(l));
  return lines;
}

/** The terminal text of a candidate ranking, as lines. */
export function formatRanking(ranking: SuspicionReport): string[] {
  const lines: string[] = [];
  printRanking(ranking, (l) => lines.push(l));
  return lines;
}
