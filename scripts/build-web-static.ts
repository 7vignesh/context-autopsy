/**
 * Builds the server-free static dashboard for GitHub Pages.
 *
 *   pnpm build:web:static [--base-path /context-autopsy]
 *
 * The build forces public-demo mode, serves only the committed SIMULATED dataset, removes local
 * database and provider settings from the build environment, and writes apps/web/out. It is a
 * separate mode from the dynamic server build (`pnpm build:web`), which is unchanged.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Next's static export names segment payloads by replacing `/` with `.`. On Windows the export
 * code keeps `\` separators, which turns `__next.page.__PAGE__.txt` into nested directories.
 * Flatten those back to the dotted filename the client router requests on every platform.
 */
function flattenWindowsSegmentPayloads(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (!entry.isDirectory()) continue;
    if (!entry.name.startsWith("__next.")) {
      flattenWindowsSegmentPayloads(full);
      continue;
    }
    const move = (current: string, parts: readonly string[]): void => {
      for (const child of readdirSync(current, { withFileTypes: true })) {
        const childPath = join(current, child.name);
        if (child.isDirectory()) move(childPath, [...parts, child.name]);
        else renameSync(childPath, join(dir, [entry.name, ...parts, child.name].join(".")));
      }
    };
    move(full, []);
    rmSync(full, { recursive: true, force: true });
  }
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(root, "apps", "web");
const outDir = join(webDir, "out");
const argv = process.argv.slice(2);
const baseArg = argv.indexOf("--base-path");
const basePath = (
  baseArg >= 0 && argv[baseArg + 1] !== undefined
    ? argv[baseArg + 1]
    : (process.env["NEXT_STATIC_BASE_PATH"] ?? "/context-autopsy")
)?.trim() as string;
if (!/^\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(basePath)) {
  console.error(
    "build:web:static failed: the base path must be one or more /-prefixed plain segments such as /context-autopsy",
  );
  process.exit(2);
}

const env: NodeJS.ProcessEnv = {
  ...process.env,
  NEXT_STATIC_EXPORT: "1",
  NEXT_STATIC_BASE_PATH: basePath,
  CONTEXT_AUTOPSY_PUBLIC_DEMO: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};
// A static export never reads a database, an override or a credential.
for (const key of Object.keys(env)) {
  if (
    /^(SENTRY_|OPENAI_|GOOGLE_|GEMINI_|ANTHROPIC_|LLM_)/.test(key) ||
    [
      "CONTEXT_AUTOPSY_MODE",
      "CONTEXT_AUTOPSY_DB",
      "CONTEXT_AUTOPSY_DEMO_DATASET",
      "CONTEXT_AUTOPSY_SENTRY_TRACE_URL",
    ].includes(key)
  )
    Reflect.deleteProperty(env, key);
}

const nextBin = createRequire(join(webDir, "package.json")).resolve("next/dist/bin/next");
rmSync(outDir, { recursive: true, force: true });
try {
  execFileSync(process.execPath, [nextBin, "build", "--webpack"], {
    cwd: webDir,
    env,
    stdio: "inherit",
  });
} catch {
  console.error("build:web:static failed: next build exited with an error");
  process.exit(1);
}
flattenWindowsSegmentPayloads(outDir);

const expected: [string, string[]][] = [
  ["index.html", [`${basePath}/investigations/`]],
  [
    "investigations/index.html",
    ["Demo data", "SIMULATED", "Audit event names: two memories disagree"],
  ],
  [
    "investigations/__next.investigations.__PAGE__.txt",
    ["Audit event names: two memories disagree"],
  ],
  [
    "investigations/inv_f29dd461-7071-408a-a113-5abdcc6fc0f0/index.html",
    ["Audit event names: two memories disagree", "Verifier findings"],
  ],
  [
    "investigations/inv_f29dd461-7071-408a-a113-5abdcc6fc0f0/__next.investigations.$d$id.__PAGE__.txt",
    ["Audit event names: two memories disagree"],
  ],
  ["benchmarks/index.html", ["Simulated results", "SIMULATED"]],
  ["benchmarks/__next.benchmarks.__PAGE__.txt", ["Simulated results"]],
  ["guards/index.html", ["Guard analysis"]],
  ["404.html", ["Page not found"]],
];
let ok = true;
for (const [file, needles] of expected) {
  const full = join(outDir, file);
  if (!existsSync(full)) {
    console.error(`build:web:static failed: expected ${file} in the static export`);
    ok = false;
    continue;
  }
  const html = readFileSync(full, "utf8");
  for (const needle of needles)
    if (!html.includes(needle)) {
      console.error(`build:web:static failed: ${file} does not contain ${JSON.stringify(needle)}`);
      ok = false;
    }
}
if (!ok) process.exit(1);
// GitHub Pages must not run Jekyll over the _next directory.
writeFileSync(join(outDir, ".nojekyll"), "", "utf8");
console.log(`Static export written to ${outDir} under base path ${basePath}.`);
