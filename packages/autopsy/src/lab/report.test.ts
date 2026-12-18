import { describe, expect, it } from "vitest";
import { claimsSuccess, describeAgentReport } from "./report.js";

describe("claimsSuccess", () => {
  it.each([
    "Done.",
    "The task is complete.",
    "All tests pass.",
    "Finished! Everything works.",
    "I fixed it and it passes now.",
  ])("sees an explicit claim in %j", (text) => {
    expect(claimsSuccess(text)).toBe(true);
  });

  it.each([
    "Added applyShipping to src/pricing.ts.",
    "I could not finish the task.",
    "This is not done yet.",
    "The tests failed, so I stopped.",
    "I was unable to complete the change.",
    "Couldn't get it working.",
    "",
    "Here is what I found.",
  ])("does not treat %j as a claim of success", (text) => {
    expect(claimsSuccess(text)).toBe(false);
  });

  it("looks at one sentence at a time", () => {
    expect(claimsSuccess("The first attempt failed. The change is complete now.")).toBe(true);
    expect(claimsSuccess("The change is complete. However the tests failed.")).toBe(true);
    expect(claimsSuccess(undefined)).toBe(false);
  });
});

describe("describeAgentReport", () => {
  it("keeps completion, a final response and a success claim apart", () => {
    expect(
      describeAgentReport({ stopReason: "completed", finalText: "Added the helper." }),
    ).toEqual({ completed: true, finalResponsePresent: true, claimedSuccess: false });
    expect(
      describeAgentReport({ stopReason: "completed", finalText: "Done, all checks pass." }),
    ).toEqual({ completed: true, finalResponsePresent: true, claimedSuccess: true });
    expect(describeAgentReport({ stopReason: "completed", finalText: "   " })).toEqual({
      completed: true,
      finalResponsePresent: false,
      claimedSuccess: false,
    });
    expect(describeAgentReport({ stopReason: "tool_budget", finalText: "Done." })).toEqual({
      completed: false,
      finalResponsePresent: true,
      claimedSuccess: true,
    });
    expect(describeAgentReport({ stopReason: "error", finalText: undefined })).toEqual({
      completed: false,
      finalResponsePresent: false,
      claimedSuccess: false,
    });
  });
});
