import { describe, expect, it } from "vitest";
import { demoDatasetOverride, isPublicDemo, sourceMode } from "./mode";

describe("dashboard data source mode", () => {
  it("defaults to demo data and switches to local only when asked on the server", () => {
    expect(sourceMode({})).toBe("demo");
    expect(sourceMode({ CONTEXT_AUTOPSY_MODE: "demo" })).toBe("demo");
    expect(sourceMode({ CONTEXT_AUTOPSY_MODE: "local" })).toBe("local");
    expect(sourceMode({ CONTEXT_AUTOPSY_MODE: "local", CONTEXT_AUTOPSY_DB: "C:/x.db" })).toBe(
      "local",
    );
  });

  it("a public demo always serves demo data and cannot be switched to a local database", () => {
    for (const flag of ["1", "true", " TRUE "]) {
      expect(isPublicDemo({ CONTEXT_AUTOPSY_PUBLIC_DEMO: flag })).toBe(true);
      expect(
        sourceMode({
          CONTEXT_AUTOPSY_PUBLIC_DEMO: flag,
          CONTEXT_AUTOPSY_MODE: "local",
          CONTEXT_AUTOPSY_DB: "/tmp/private.db",
        }),
      ).toBe("demo");
    }
    for (const flag of ["", "0", "false", "yes"]) {
      expect(isPublicDemo({ CONTEXT_AUTOPSY_PUBLIC_DEMO: flag })).toBe(false);
      expect(sourceMode({ CONTEXT_AUTOPSY_PUBLIC_DEMO: flag, CONTEXT_AUTOPSY_MODE: "local" })).toBe(
        "local",
      );
    }
  });

  it("a static export is always a public demo, whatever the environment says", () => {
    const env = {
      NEXT_STATIC_EXPORT: "1",
      CONTEXT_AUTOPSY_MODE: "local",
      CONTEXT_AUTOPSY_DB: "/tmp/private.db",
      CONTEXT_AUTOPSY_DEMO_DATASET: "other.json",
    };
    expect(isPublicDemo(env)).toBe(true);
    expect(sourceMode(env)).toBe("demo");
    expect(demoDatasetOverride(env)).toBeUndefined();
  });

  it("ignores a dataset path override in a public demo, and keeps it for development", () => {
    expect(demoDatasetOverride({})).toBeUndefined();
    expect(demoDatasetOverride({ CONTEXT_AUTOPSY_DEMO_DATASET: "" })).toBeUndefined();
    expect(demoDatasetOverride({ CONTEXT_AUTOPSY_DEMO_DATASET: "other.json" })).toBe("other.json");
    expect(
      demoDatasetOverride({
        CONTEXT_AUTOPSY_PUBLIC_DEMO: "1",
        CONTEXT_AUTOPSY_DEMO_DATASET: "other.json",
      }),
    ).toBeUndefined();
  });
});
