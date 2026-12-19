import { describe, expect, it } from "vitest";
import { DEFAULT_STATIC_BASE_PATH, isStaticExport, staticBasePath } from "./static-export";

describe("static export helpers", () => {
  it("is active only with the build flag", () => {
    expect(isStaticExport({})).toBe(false);
    expect(isStaticExport({ NEXT_STATIC_EXPORT: "0" })).toBe(false);
    expect(isStaticExport({ NEXT_STATIC_EXPORT: "1" })).toBe(true);
  });

  it("returns an empty base path for server builds and a normalized prefix for static builds", () => {
    expect(staticBasePath({})).toBe("");
    expect(staticBasePath({ NEXT_STATIC_EXPORT: "1" })).toBe(DEFAULT_STATIC_BASE_PATH);
    expect(staticBasePath({ NEXT_STATIC_EXPORT: "1", NEXT_STATIC_BASE_PATH: "/demo/" })).toBe(
      "/demo",
    );
    expect(staticBasePath({ NEXT_STATIC_EXPORT: "1", NEXT_STATIC_BASE_PATH: "demo" })).toBe(
      "/demo",
    );
    expect(staticBasePath({ NEXT_STATIC_EXPORT: "1", NEXT_STATIC_BASE_PATH: "/" })).toBe("");
  });
});
