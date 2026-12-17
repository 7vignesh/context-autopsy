import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCatalog } from "@context-autopsy/autopsy";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = writeCatalog(root, resolve(root, "benchmarks", "scenarios"));
console.log(`Wrote ${files.length} sealed scenario files to benchmarks/scenarios`);
