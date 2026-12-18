/**
 * What the agent said and did, kept separate from whether the task was done right.
 *
 * None of these fields is verification evidence. They describe the agent's own behavior and report,
 * and only the independent verifier says whether the result is correct.
 */
export interface AgentReport {
  /** The agent loop ended on its own, within every budget. It says nothing about correctness. */
  readonly completed: boolean;
  /** The agent ended with some text. */
  readonly finalResponsePresent: boolean;
  /**
   * The final text contains an explicit statement of success, such as "done" or "all tests pass".
   * This is a rough keyword check on one sentence at a time and is sometimes wrong.
   */
  readonly claimedSuccess: boolean;
}

const SUCCESS =
  /\b(done|complete|completed|finished|success|successful|successfully|succeeded|works|working|fixed|resolved|pass|passes|passed|passing)\b/i;
const NEGATION =
  /\b(not|no|never|cannot|can't|couldn't|could not|unable|failed|failing|fails|unfinished|incomplete|didn't|doesn't|won't|without|yet)\b|n't\b/i;

export function claimsSuccess(text: string | undefined): boolean {
  if (text === undefined) return false;
  return text
    .split(/(?<=[.!?\n])\s+/)
    .some((sentence) => SUCCESS.test(sentence) && !NEGATION.test(sentence));
}

export function describeAgentReport(agent: {
  stopReason: string;
  finalText: string | undefined;
}): AgentReport {
  const text = agent.finalText?.trim() ?? "";
  return {
    completed: agent.stopReason === "completed",
    finalResponsePresent: text !== "",
    claimedSuccess: claimsSuccess(text),
  };
}
