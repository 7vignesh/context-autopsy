import { runProvenanceDemo } from "./provenance-demo.js";

const report = await runProvenanceDemo();
const { result, snapshot } = report;

console.log("Context provenance demo (offline, mock model, synthetic data)");
console.log(`  Run ID:              ${result.runId}`);
console.log(
  `  Status:              ${result.status} (verification ${result.verification?.passed ? "passed" : "failed"})`,
);
console.log("  Retrieved candidates (rank, score, item):");
for (const c of report.ranking)
  console.log(`    ${c.rank}. ${c.score}  ${c.itemId}  [${c.matchedTerms.join(", ")}]`);
console.log("  Included in the model request:");
for (const e of snapshot.included) console.log(`    ${e.position}. ${e.revisionId}`);
console.log("  Excluded:");
for (const e of snapshot.excluded) console.log(`    ${e.revisionId}: ${e.reason}`);
console.log("  Model requests:");
for (const r of report.store.listRequests(result.runId)) {
  console.log(
    `    #${r.requestIndex} ${r.status}  attempted=${r.attempted}  context=${r.snapshotId === undefined ? "none" : r.deliveredRevisionIds.join(",")}`,
  );
}
console.log(`  Memories changed afterward: ${JSON.stringify(report.itemsAfterChanges)}`);
console.log(
  `  Original context reconstructed from snapshot matches what the model received: ${report.reconstructionMatches}`,
);
report.db.close();
process.exit(result.status === "completed" && report.reconstructionMatches ? 0 : 1);
