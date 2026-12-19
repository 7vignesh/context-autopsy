import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const packagesDir = join(root, "packages");
const scope = "@context-autopsy/";

/** The allowed workspace dependencies. Keep in sync with docs/ARCHITECTURE.md and AGENTS.md. */
const ALLOWED: Record<string, readonly string[]> = {
  context: [],
  "dashboard-schema": [],
  telemetry: [],
  verifier: [],
  storage: ["context"],
  agent: ["context", "telemetry"],
  autopsy: ["agent", "context", "dashboard-schema", "verifier", "storage", "telemetry"],
};

/** External modules that only one package may use. */
const CONFINED: { pattern: RegExp; owner: readonly string[]; label: string }[] = [
  { pattern: /^@sentry\//, owner: ["telemetry"], label: "Sentry" },
  { pattern: /^node:sqlite$/, owner: ["storage"], label: "SQLite" },
  { pattern: /^(ai|ai\/test|@ai-sdk\/.+)$/, owner: ["agent"], label: "model SDKs" },
];

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

function importsOf(file: string): string[] {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "");
}

const names = readdirSync(packagesDir).filter((name) =>
  existsSync(join(packagesDir, name, "package.json")),
);

describe("package dependency boundaries", () => {
  it("knows every package in the workspace", () => {
    expect(names.sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it.each(names)("%s only imports allowed workspace packages", (name) => {
    const allowed = new Set(ALLOWED[name]);
    for (const file of walk(join(packagesDir, name, "src"))) {
      for (const spec of importsOf(file)) {
        if (spec.startsWith(scope)) {
          const target = spec.slice(scope.length).split("/")[0] ?? "";
          expect(allowed.has(target), `${file} imports ${spec}`).toBe(true);
        }
        // Reaching into another package by relative path would bypass its public exports.
        expect(
          /^\.\.\/\.\.\/[a-z]+\/src/.test(spec) || spec.includes("/packages/"),
          `${file} imports ${spec}`,
        ).toBe(false);
      }
    }
  });

  it.each(names)("%s declares exactly the workspace dependencies it is allowed", (name) => {
    const pkg = JSON.parse(readFileSync(join(packagesDir, name, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const declared = Object.keys(pkg.dependencies ?? {})
      .filter((dep) => dep.startsWith(scope))
      .map((dep) => dep.slice(scope.length));
    for (const dep of declared) expect(ALLOWED[name]).toContain(dep);
  });

  it("keeps Sentry, SQLite and model SDKs confined to their owning package", () => {
    for (const name of names) {
      for (const file of walk(join(packagesDir, name, "src"))) {
        for (const spec of importsOf(file)) {
          for (const rule of CONFINED) {
            if (rule.pattern.test(spec)) {
              expect(rule.owner, `${file} imports ${rule.label} module ${spec}`).toContain(name);
            }
          }
        }
      }
    }
  });

  it("has no dependency cycles", () => {
    const visiting = new Set<string>();
    const done = new Set<string>();
    const visit = (name: string, trail: string[]): void => {
      expect(visiting.has(name), `cycle: ${[...trail, name].join(" -> ")}`).toBe(false);
      if (done.has(name)) return;
      visiting.add(name);
      for (const next of ALLOWED[name] ?? []) visit(next, [...trail, name]);
      visiting.delete(name);
      done.add(name);
    };
    for (const name of Object.keys(ALLOWED)) visit(name, []);
  });
});

const webRoot = join(root, "apps", "web", "src");
const WEB_ALLOWED = new Set([
  "@context-autopsy/autopsy",
  "@context-autopsy/autopsy/dashboard",
  "@context-autopsy/dashboard-schema",
  "@context-autopsy/storage",
]);
const WEB_CONFINED: RegExp[] = [
  /^@sentry\//,
  /^node:sqlite$/,
  /^(ai|ai\/test|@ai-sdk\/.+)$/,
  /^@context-autopsy\/(agent|context|telemetry|verifier)(\/|$)/,
];

/** Source files of the dashboard, excluding generated output and tests of other layers. */
function walkWeb(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walkWeb(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe("dashboard boundaries", () => {
  it("reads only through allowed public workspace exports and never package internals", () => {
    for (const file of walkWeb(webRoot)) {
      const dir = dirname(file);
      for (const spec of importsOf(file)) {
        if (spec.startsWith(scope))
          expect(WEB_ALLOWED.has(spec), `${relative(root, file)} imports ${spec}`).toBe(true);
        if (spec.startsWith(".")) {
          const target = resolve(dir, spec);
          expect(
            /^(packages)[\\/]/.test(relative(root, target)),
            `${relative(root, file)} reaches into packages by relative path: ${spec}`,
          ).toBe(false);
        }
        for (const pattern of WEB_CONFINED)
          expect(
            pattern.test(spec),
            `${relative(root, file)} imports a confined module: ${spec}`,
          ).toBe(false);
      }
    }
  });

  it("keeps server data behind `server-only` and out of client components", () => {
    const files = walkWeb(webRoot);
    for (const name of ["index.ts", "demo-source.ts", "local-source.ts"])
      expect(readFileSync(join(webRoot, "lib", "data", name), "utf8")).toMatch(
        /^import "server-only";/,
      );
    const client = files.filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));
    expect(client.length).toBeGreaterThan(0);
    for (const file of client) {
      for (const spec of importsOf(file)) {
        const where = relative(root, file);
        expect(spec.startsWith("node:"), `${where} imports ${spec}`).toBe(false);
        expect(spec, `${where} imports ${spec}`).not.toBe("server-only");
        expect(
          /^@\/(lib\/data|components\/app-shell|components\/brand)/.test(spec),
          `${where} imports ${spec}`,
        ).toBe(false);
        expect(/^@context-autopsy\/(storage|autopsy)/.test(spec), `${where} imports ${spec}`).toBe(
          false,
        );
      }
    }
  });
});
