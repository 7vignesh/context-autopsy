import { APICallError } from "ai";
import { describe, expect, it } from "vitest";
import { AgentError, RequestBudgetExceededError, classifyError } from "./errors.js";
import { quotaError } from "./test-helpers.js";

function http(statusCode: number, message = "failure"): APICallError {
  return new APICallError({
    message,
    url: "https://example.invalid",
    requestBodyValues: {},
    statusCode,
  });
}

describe("classifyError", () => {
  it("separates quota exhaustion from generic rate limiting", () => {
    expect(classifyError(quotaError())).toBe("quota_exhausted");
    expect(classifyError(http(429, "slow down"))).toBe("rate_limited");
  });

  it("classifies HTTP failures", () => {
    expect(classifyError(http(401))).toBe("authentication");
    expect(classifyError(http(403))).toBe("authentication");
    expect(classifyError(http(400))).toBe("invalid_request");
    expect(classifyError(http(503))).toBe("provider_unavailable");
  });

  it("classifies timeouts, budgets, wrapped causes and unknowns", () => {
    expect(classifyError(new DOMException("timed out", "TimeoutError"))).toBe("timeout");
    expect(classifyError(new RequestBudgetExceededError(3))).toBe("request_budget_exceeded");
    expect(classifyError(new Error("outer", { cause: quotaError() }))).toBe("quota_exhausted");
    expect(classifyError(new AgentError("tool_error", "x"))).toBe("tool_error");
    expect(classifyError("weird")).toBe("unknown");
  });
});
