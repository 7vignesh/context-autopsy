/**
 * pnpm case-study:build
 *
 * Regenerates the committed P11 experiment configuration and sealed scenarios from the authored
 * definitions and fixture hashes. Never edit the generated JSON files by hand.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFosselCaseStudy } from "@context-autopsy/autopsy";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = writeFosselCaseStudy(root);
console.log(`Wrote ${files.length} generated case-study files:`);
for (const file of files) console.log(`  ${file}`);
