import { describe, expect, it } from "vitest";
import {
  DASH,
  count,
  dateText,
  duration,
  intervalText,
  percent,
  pp,
  ppInterval,
  rateText,
} from "./format";
import { highlightParts } from "./highlight";
import { evidenceLabel } from "./labels";
import { effectAxis, position, ratePosition } from "./scales";

describe("format", () => {
  it("shows a missing value as a dash, never as zero", () => {
    expect(percent(null)).toBe(DASH);
    expect(pp(undefined)).toBe(DASH);
    expect(ppInterval(null, 3)).toBe(DASH);
    expect(intervalText({ low: 0.1, high: null })).toBe(DASH);
    expect(count(null)).toBe(DASH);
    expect(dateText("not a date")).toBe(DASH);
    expect(duration(null)).toBe("not recorded");
  });

  it("always shows the numerator and denominator of a rate", () => {
    expect(rateText({ successes: 13, total: 20, rate: 0.65 })).toBe("65.0% (13/20)");
    expect(rateText({ successes: 0, total: 0, rate: null })).toBe(`${DASH} (0/0)`);
  });

  it("signs effects so a drop is not read as a gain", () => {
    expect(pp(35)).toBe("+35.0 pp");
    expect(pp(-12.25)).toBe("\u221212.3 pp");
    expect(pp(0)).toBe("0.0 pp");
    expect(ppInterval(-5, 20)).toBe("\u22125.0 to 20.0 pp");
  });

  it("formats durations and dates without depending on the locale or time zone", () => {
    expect(duration(0.5)).toBe("0.50 ms");
    expect(duration(4.25)).toBe("4.3 ms");
    expect(duration(250)).toBe("250 ms");
    expect(duration(2500)).toBe("2.50 s");
    expect(dateText("2026-12-18T22:14:13.425Z")).toBe("2026-12-18 22:14 UTC");
  });
});

describe("scales", () => {
  it("builds a symmetric axis that contains every effect and centres zero", () => {
    expect(effectAxis([12, -30, null])).toEqual({
      min: -50,
      max: 50,
      ticks: [-50, -25, 0, 25, 50],
    });
    expect(effectAxis([])).toMatchObject({ min: -10, max: 10 });
    expect(effectAxis([130]).max).toBe(130);
    const axis = effectAxis([40]);
    expect(position(0, axis)).toBe(50);
    expect(position(500, axis)).toBe(100);
    expect(ratePosition(-1)).toBe(0);
    expect(ratePosition(0.65)).toBeCloseTo(65);
  });
});

describe("highlightParts", () => {
  it("marks exact identifiers and prefers the longer of two overlapping ones", () => {
    expect(highlightParts("use rev_12 not rev_1", ["rev_1", "rev_12"])).toEqual([
      { text: "use ", hit: false },
      { text: "rev_12", hit: true },
      { text: " not ", hit: false },
      { text: "rev_1", hit: true },
    ]);
    expect(highlightParts("a.b", ["."])).toEqual([
      { text: "a", hit: false },
      { text: ".", hit: true },
      { text: "b", hit: false },
    ]);
    expect(highlightParts("plain", [])).toEqual([{ text: "plain", hit: false }]);
  });
});

describe("evidenceLabel", () => {
  it("describes an observed effect and falls back to readable words", () => {
    expect(evidenceLabel("improvement_supported").text).toBe("Improvement observed");
    expect(evidenceLabel(null).text).toBe("No report");
    expect(evidenceLabel("something_new")).toEqual({ text: "something new", tone: "neutral" });
  });
});
