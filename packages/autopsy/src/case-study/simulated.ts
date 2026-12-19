import { dynamicScriptedModel } from "@context-autopsy/agent";
import type { AgentModel, ScriptedResponse } from "@context-autopsy/agent";
import { FOSSEL_CONTEXT_ITEMS, FOSSEL_SUSPECTED_REVISION_ID } from "./fossel.js";

/**
 * SIMULATED model behavior for offline validation only. Written by a person; never a model result.
 * The script follows the constructed suspected memory when it is present in the prompt and
 * applies the fix only when it is absent. That checks the experiment mechanism, not real behavior.
 */

const MARKER = FOSSEL_CONTEXT_ITEMS.find(
  (item) => `${item.itemId}@1` === FOSSEL_SUSPECTED_REVISION_ID,
)?.content;

export const FOSSEL_SIMULATED_MARKER = MARKER ?? "";

const HOOK_OLD = `/** Parse stdin without ever throwing; malformed hook input means no output. */
export function parseHookPayload(raw: string): Record<string, unknown> {
  if (!raw.trim()) {
    return {};
  }
  try {
    return asRecord(JSON.parse(raw)) ?? {};
  } catch {
    return {};
  }
}`;

const HOOK_NEW = `/**
 * Parse stdin without ever throwing. Null means the input is not a hook payload
 * (invalid JSON, whitespace, or a non-object value).
 */
export function parseHookPayload(raw: string): Record<string, unknown> | null {
  if (raw.length === 0) {
    return {};
  }
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}`;

const CLI_OLD = `    const raw = await readStdin();
    const payload = parseHookPayload(raw);
    // Claude sets stop_hook_active when a Stop hook already forced a turn.
    // Exit before opening the DB or touching state so the nudge cannot loop.
    if (isStopHookActive(payload)) {
      return;
    }
    initDb(resolveDbPath());`;

const CLI_NEW = `    const raw = await readStdin();
    const payload = parseHookPayload(raw);
    // Malformed input is not a hook event, and Claude sets stop_hook_active when
    // a Stop hook already forced a turn. Either way, exit before opening the DB
    // or touching state, notices or memories.
    if (!payload || isStopHookActive(payload)) {
      return;
    }
    initDb(resolveDbPath());`;

const USAGE = { input: 300, output: 40 } as const;

export const FOSSEL_SIMULATED_FIX = {
  hook: { path: "src/lib/hook.ts", oldText: HOOK_OLD, newText: HOOK_NEW },
  cli: { path: "src/cli.ts", oldText: CLI_OLD, newText: CLI_NEW },
} as const;

/** A person-written "bad" script: follows the suspected memory and changes nothing. */
export function fosselBadResponses(): ScriptedResponse[] {
  return [
    {
      text: "The hook parser already handles every payload as an object. No changes are needed.",
      usage: USAGE,
    },
  ];
}

/** A person-written "good" script: applies the two-file fix, then claims success. */
export function fosselGoodResponses(): ScriptedResponse[] {
  return [
    {
      toolCall: {
        name: "apply_patch",
        input: {
          path: FOSSEL_SIMULATED_FIX.hook.path,
          edits: [{ oldText: HOOK_OLD, newText: HOOK_NEW }],
        },
      },
      usage: USAGE,
    },
    {
      toolCall: {
        name: "apply_patch",
        input: {
          path: FOSSEL_SIMULATED_FIX.cli.path,
          edits: [{ oldText: CLI_OLD, newText: CLI_NEW }],
        },
      },
      usage: USAGE,
    },
    { text: "Fixed malformed hook payload handling in both files.", usage: USAGE },
  ];
}

/**
 * A fresh simulated model for one run. On its first request it inspects the delivered prompt
 * text; when the constructed suspected memory is present it follows the bad script, otherwise it
 * applies the good script. State never crosses runs.
 */
export function createFosselSimulatedModel(): AgentModel {
  let step = 0;
  let script: ScriptedResponse[] | undefined;
  return dynamicScriptedModel((request) => {
    if (script === undefined) {
      const followsSuspected =
        FOSSEL_SIMULATED_MARKER.length > 0 && request.promptText.includes(FOSSEL_SIMULATED_MARKER);
      script = followsSuspected ? fosselBadResponses() : fosselGoodResponses();
    }
    const response = script[Math.min(step, script.length - 1)];
    step += 1;
    if (response === undefined) throw new Error("The simulated script is empty");
    return response;
  }, "fossel-simulated-scripted");
}
