/**
 * pnpm feasibility:build
 *
 * Regenerates the committed P11C feasibility-protocol configuration from the unchanged P11
 * scenario, task, fixture and hardened verifier. Never edit the generated JSON by hand.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFosselFeasibility } from "@context-autopsy/autopsy";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = writeFosselFeasibility(root);
console.log(`Wrote ${files.length} generated feasibility-protocol file(s):`);
for (const file of files) console.log(`  ${file}`);
