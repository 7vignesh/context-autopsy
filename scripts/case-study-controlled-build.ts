/**
 * pnpm controlled:build
 *
 * Regenerates the committed P11D controlled-investigation protocol configuration from the
 * unchanged P11 scenario/fixture/task/verifier and the declared P11C source. Never edit the JSON
 * by hand.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFosselControlled } from "@context-autopsy/autopsy";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = writeFosselControlled(root);
console.log(`Wrote ${files.length} generated controlled-protocol file(s):`);
for (const file of files) console.log(`  ${file}`);
