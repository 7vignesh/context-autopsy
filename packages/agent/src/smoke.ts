import { randomUUID } from "node:crypto";
import { tool } from "ai";
import type { LanguageModel } from "ai";
import { z } from "zod";
import type { Telemetry } from "@context-autopsy/telemetry";
import { AgentError, classifyError } from "./errors.js";
import type { FailureClass } from "./errors.js";
import { runToolAgent } from "./runner.js";
import type { AgentRunResult } from "./runner.js";
import { estimateCostUsd } from "./usage.js";
import type { PriceTable } from "./usage.js";

/** Synthetic fixture. It contains no real project data. */
export const SMOKE_FIXTURE = Object.freeze({
  project: "atlas-demo",
  architectureVersion: "ARCH-2031.7-QZX",
});

export type SmokeFixture = typeof SMOKE_FIXTURE;

/** The smoke test never issues more than this many provider requests. */
export const SMOKE_MAX_MODEL_CALLS = 3;
export const SMOKE_TOOL_NAME = "get_project_version";

export const SMOKE_SYSTEM =
  "You answer questions about project metadata. You do not know any project's architecture version; you must read it with the provided tool.";

export const SMOKE_PROMPT = `What is the architecture version of the project named "${SMOKE_FIXTURE.project}"? Call the ${SMOKE_TOOL_NAME} tool to find out, then reply with only the version string.`;

/** Deterministic, read-only tool backed by the synthetic fixture. */
export function createSmokeTools(fixture: SmokeFixture = SMOKE_FIXTURE) {
  return {
    [SMOKE_TOOL_NAME]: tool({
      description: "Returns the architecture version of a known project. Read-only.",
      inputSchema: z.object({ project: z.string().min(1).max(100) }),
      execute: async ({ project }) => {
        if (project !== fixture.project) throw new Error("Unknown project");
        return { project: fixture.project, architectureVersion: fixture.architectureVersion };
      },
    }),
  };
}

export interface SmokeVerification {
  readonly passed: boolean;
  readonly toolInvoked: boolean;
  readonly toolSucceeded: boolean;
  readonly answerMatches: boolean;
}

const VERSION_TOKEN = /ARCH-[A-Za-z0-9.]+-[A-Za-z0-9]+/g;

/**
 * Deterministic verification against fixture ground truth. It does not use a model, and it
 * relies on the tool results reported by the runtime rather than on the model's own claims.
 */
export function verifySmokeRun(
  run: AgentRunResult,
  fixture: SmokeFixture = SMOKE_FIXTURE,
): SmokeVerification {
  const calls = run.toolCalls.filter((call) => call.toolName === SMOKE_TOOL_NAME);
  const toolInvoked = calls.length > 0;
  const toolSucceeded =
    calls.some((call) => call.status === "success") &&
    run.toolOutputs.some(
      (out) =>
        out.toolName === SMOKE_TOOL_NAME &&
        typeof out.output === "object" &&
        out.output !== null &&
        (out.output as { architectureVersion?: unknown }).architectureVersion ===
          fixture.architectureVersion,
    );
  const tokens = run.text.match(VERSION_TOKEN) ?? [];
  const answerMatches =
    tokens.length > 0 && tokens.every((token) => token === fixture.architectureVersion);
  return {
    passed: toolInvoked && toolSucceeded && answerMatches,
    toolInvoked,
    toolSucceeded,
    answerMatches,
  };
}

export interface SmokeOptions {
  readonly model: LanguageModel;
  readonly provider: string;
  readonly modelName: string;
  readonly telemetry: Telemetry;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly runId?: string;
  readonly conversationId?: string;
  readonly prices?: PriceTable;
}

export interface SmokeSummary {
  readonly runId: string;
  readonly conversationId: string;
  readonly traceId: string | undefined;
  readonly provider: string;
  readonly model: string;
  readonly ok: boolean;
  readonly failureClass: FailureClass | undefined;
  readonly modelCalls: number | undefined;
  readonly toolCalls: number | undefined;
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly totalTokens: number | undefined;
  /** Estimated from a price table when one is supplied. Never a billed amount. */
  readonly estimatedCostUsd: number | undefined;
  readonly latencyMs: number;
  readonly verification: SmokeVerification | undefined;
}

/** Runs the synthetic smoke task. Never throws for agent or verification failures. */
export async function runSmoke(options: SmokeOptions): Promise<SmokeSummary> {
  const runId = options.runId ?? randomUUID();
  const conversationId = options.conversationId ?? `smoke-${runId}`;
  const started = performance.now();
  let traceId: string | undefined;

  const failure = (
    failureClass: FailureClass,
    extra: Partial<SmokeSummary> = {},
  ): SmokeSummary => ({
    runId,
    conversationId,
    traceId,
    provider: options.provider,
    model: options.modelName,
    ok: false,
    failureClass,
    modelCalls: undefined,
    toolCalls: undefined,
    inputTokens: undefined,
    outputTokens: undefined,
    totalTokens: undefined,
    estimatedCostUsd: undefined,
    latencyMs: Math.round(performance.now() - started),
    verification: undefined,
    ...extra,
  });

  try {
    return await options.telemetry.runAgent(
      {
        runId,
        conversationId,
        attributes: { scenario: "smoke", provider: options.provider, model: options.modelName },
      },
      async (run) => {
        traceId = run.traceId;
        let result: AgentRunResult;
        try {
          result = await runToolAgent({
            model: options.model,
            system: SMOKE_SYSTEM,
            prompt: SMOKE_PROMPT,
            tools: createSmokeTools(),
            limits: {
              maxModelCalls: SMOKE_MAX_MODEL_CALLS,
              maxOutputTokens: options.maxOutputTokens,
              timeoutMs: options.timeoutMs,
            },
          });
        } catch (error) {
          const failureClass = classifyError(error);
          const modelCalls = error instanceof AgentError ? error.modelCalls : undefined;
          run.recordOutcome({
            status: "failure",
            failureClass,
            verification: "not_run",
            ...(modelCalls !== undefined ? { modelCalls } : {}),
          });
          throw error;
        }

        const verification = verifySmokeRun(result);
        const estimatedCostUsd = estimateCostUsd(result.usage, options.prices);
        const failureClass: FailureClass | undefined = verification.passed
          ? undefined
          : "verification_failed";
        run.recordOutcome({
          status: verification.passed ? "success" : "failure",
          ...(failureClass !== undefined ? { failureClass } : {}),
          verification: verification.passed ? "passed" : "failed",
          modelCalls: result.modelCalls,
          toolCalls: result.toolCalls.length,
          ...(result.usage.inputTokens !== undefined
            ? { inputTokens: result.usage.inputTokens }
            : {}),
          ...(result.usage.outputTokens !== undefined
            ? { outputTokens: result.usage.outputTokens }
            : {}),
          ...(result.usage.totalTokens !== undefined
            ? { totalTokens: result.usage.totalTokens }
            : {}),
          ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
        });

        return {
          runId,
          conversationId,
          traceId,
          provider: options.provider,
          model: options.modelName,
          ok: verification.passed,
          failureClass,
          modelCalls: result.modelCalls,
          toolCalls: result.toolCalls.length,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          totalTokens: result.usage.totalTokens,
          estimatedCostUsd,
          latencyMs: result.latencyMs,
          verification,
        } satisfies SmokeSummary;
      },
    );
  } catch (error) {
    const modelCalls = error instanceof AgentError ? error.modelCalls : undefined;
    return failure(classifyError(error), modelCalls !== undefined ? { modelCalls } : {});
  }
}
