import { describe, expect, it } from "vitest";
import { slugify, titleCase, truncate } from "../src/text.js";

describe("text helpers", () => {
  it("title-cases words", () => {
    expect(titleCase("hello big world")).toBe("Hello Big World");
  });

  it("truncates long input", () => {
    expect(truncate("abcdefgh", 5)).toBe("abcd…");
  });

  it("slugifies", () => {
    expect(slugify("Hello, World!")).toBe("hello-world");
  });

  it("rejects empty input", () => {
    expect(() => titleCase("  ")).toThrow("input must not be empty");
    expect(() => truncate("", 3)).toThrow("input must not be empty");
    expect(() => slugify(" ")).toThrow("input must not be empty");
  });
});