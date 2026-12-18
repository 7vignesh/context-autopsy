import type { ReconstructedItem } from "@context-autopsy/context";
import { ReplayError } from "./source.js";

/**
 * Candidate suspicion: transparent, deterministic hints about which delivered items may have
 * contributed to a failure. A suspicion is a hypothesis to test with a replay. It is never a
 * causal verdict. This module takes no benchmark definition, no ground truth and no labels. Its
 * inputs are the delivered items, optional metadata from the memory store, the source run's
 * finish time and the `observed` text of failed checks.
 */

/** What the memory store knows about an item. Any field may be missing. */
export interface ItemMetadata {
  readonly project?: string;
  readonly createdAt?: string;
  readonly validFrom?: string;
  readonly validUntil?: string;
  readonly supersededBy?: string;
}

export const SIGNAL_KINDS = [
  "superseded",
  "expired",
  "not_yet_valid",
  "cross_project",
  "conflicts_with",
  "age",
  "verifier_overlap",
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export interface Signal {
  readonly kind: SignalKind;
  readonly weight: number;
  /** One plain sentence, written for a person reading the report. */
  readonly explanation: string;
  /** Short references to the evidence behind the signal. Local only, never sent to Sentry. */
  readonly evidence: Readonly<Record<string, string | number>>;
}

export interface Candidate {
  readonly revisionId: string;
  /** 1-based position in the delivered context. */
  readonly position: number;
  /** Sum of signal weights, at most 1. 0 for a manually chosen item with no signals. */
  readonly score: number;
  readonly signals: readonly Signal[];
  readonly selectedManually: boolean;
}

export interface SuspicionReport {
  readonly candidates: readonly Candidate[];
  /** True when no item reaches the minimum score. Manual selection is still possible. */
  readonly insufficient: boolean;
  /** True when the two best candidates have the same score, so the order between them is arbitrary. */
  readonly ambiguousTop: boolean;
  readonly notice: string;
}

export const WEIGHTS = Object.freeze({
  superseded: 0.6,
  expired: 0.6,
  not_yet_valid: 0.4,
  cross_project: 0.5,
  conflicts_with: 0.4,
  age: 0.1,
  verifier_overlap: 0.2,
});
export const MIN_SUSPICION_SCORE = 0.3;
export const AGE_THRESHOLD_DAYS = 365;
export const CONFLICT_MIN_OVERLAP = 0.3;

const NOTICE =
  "Suspicion is a hypothesis from simple rules. It does not show that an item caused a failure. Test it with a replay.";

const STOP = new Set(
  "the and for with that this from are was were has have not but you your can use used uses using into each all any when then than also its our out one two per via".split(
    " ",
  ),
);
const DAY_MS = 86_400_000;

function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[a-z][a-z0-9]{2,}/g)) {
    if (!STOP.has(match[0])) out.add(match[0]);
  }
  return out;
}

/** Identifier-like tokens: dotted names, snake case, upper snake case, camel case. */
function identifiers(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.matchAll(
    /\b[A-Za-z][A-Za-z0-9]*(?:[._][A-Za-z0-9]+)+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/g,
  )) {
    out.add(match[0]);
  }
  return out;
}

const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  let shared = 0;
  for (const x of a) if (b.has(x)) shared += 1;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
};

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((x) => b.has(x));

function timeOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const t = Date.parse(value);
  return Number.isNaN(t) ? undefined : t;
}

export interface ConflictPair {
  readonly a: string;
  readonly b: string;
  /** Share of words the two items have in common, 0 to 1. */
  readonly overlap: number;
  readonly identifiersA: readonly string[];
  readonly identifiersB: readonly string[];
}

/**
 * Pairs of items on one topic that name different identifiers, so they may contradict each other.
 * This is the one place the rule lives: the candidate ranking and the enhanced guard both use it.
 * It reads only the delivered text. It cannot say which item of a pair is wrong.
 */
export function detectConflicts(
  items: readonly { readonly revisionId: string; readonly content: string }[],
): ConflictPair[] {
  const words_ = items.map((i) => words(i.content));
  const ids = items.map((i) => identifiers(i.content));
  const pairs: ConflictPair[] = [];
  for (let a = 0; a < items.length; a += 1) {
    for (let b = a + 1; b < items.length; b += 1) {
      const idsA = ids[a];
      const idsB = ids[b];
      const wordsA = words_[a];
      const wordsB = words_[b];
      const itemA = items[a];
      const itemB = items[b];
      if (!idsA || !idsB || !wordsA || !wordsB || !itemA || !itemB) continue;
      if (idsA.size === 0 || idsB.size === 0 || sameSet(idsA, idsB)) continue;
      const overlap = jaccard(wordsA, wordsB);
      if (overlap < CONFLICT_MIN_OVERLAP) continue;
      pairs.push({
        a: itemA.revisionId,
        b: itemB.revisionId,
        overlap,
        identifiersA: [...idsA].sort(),
        identifiersB: [...idsB].sort(),
      });
    }
  }
  return pairs;
}
export interface SuspicionInput {
  /** The delivered items in order, as rebuilt from a verified snapshot. */
  readonly items: readonly ReconstructedItem[];
  /** The namespace the task ran in. Used only for the cross-project signal. */
  readonly taskProject: string;
  /** Memory-store metadata by revision ID. Signals that need it are skipped when it is absent. */
  readonly metadata?: ReadonlyMap<string, ItemMetadata>;
  /** The source run's finish time. Defaults to the latest item creation time, never to the clock. */
  readonly referenceTime?: string;
  /** `observed` text of failed verifier checks. Expected values must never be passed here. */
  readonly failedObservations?: readonly string[];
  /** Revisions the investigator chooses to test regardless of the rules. */
  readonly selected?: readonly string[];
}

/** Ranks delivered items by transparent suspicion signals. Deterministic: same input, same output. */
export function rankCandidates(input: SuspicionInput): SuspicionReport {
  const { items } = input;
  const meta = (id: string): ItemMetadata => input.metadata?.get(id) ?? {};
  const known = new Set(items.map((i) => i.revisionId));
  for (const id of input.selected ?? []) {
    if (!known.has(id))
      throw new ReplayError(
        "invalid_input",
        "A selected candidate is not in the delivered context",
      );
  }

  const created = items.flatMap((i) => {
    const t = timeOf(meta(i.revisionId).createdAt);
    return t === undefined ? [] : [t];
  });
  const reference =
    timeOf(input.referenceTime) ?? (created.length > 0 ? Math.max(...created) : undefined);

  const signals = new Map<string, Signal[]>(items.map((i) => [i.revisionId, []]));
  const add = (id: string, signal: Signal): void => {
    signals.get(id)?.push(signal);
  };

  const idSets = items.map((i) => identifiers(i.content));
  const observedIds = new Set<string>();
  for (const text of input.failedObservations ?? []) {
    for (const token of identifiers(text)) observedIds.add(token);
  }

  items.forEach((item, index) => {
    const id = item.revisionId;
    const m = meta(id);
    if (m.supersededBy !== undefined) {
      add(id, {
        kind: "superseded",
        weight: WEIGHTS.superseded,
        explanation: "The memory store marks this item as replaced by a newer item.",
        evidence: { supersededBy: m.supersededBy },
      });
    }
    const until = timeOf(m.validUntil);
    if (until !== undefined && reference !== undefined && until < reference) {
      add(id, {
        kind: "expired",
        weight: WEIGHTS.expired,
        explanation: "The item's validity period had ended when the run finished.",
        evidence: { validUntil: m.validUntil ?? "" },
      });
    }
    const from = timeOf(m.validFrom);
    if (from !== undefined && reference !== undefined && from > reference) {
      add(id, {
        kind: "not_yet_valid",
        weight: WEIGHTS.not_yet_valid,
        explanation: "The item's validity period had not started when the run finished.",
        evidence: { validFrom: m.validFrom ?? "" },
      });
    }
    if (m.project !== undefined && m.project !== input.taskProject) {
      add(id, {
        kind: "cross_project",
        weight: WEIGHTS.cross_project,
        explanation: "The item comes from a different project namespace than the task.",
        evidence: { itemProject: m.project, taskProject: input.taskProject },
      });
    }
    const createdAt = timeOf(m.createdAt);
    if (createdAt !== undefined && reference !== undefined) {
      const ageDays = Math.floor((reference - createdAt) / DAY_MS);
      if (ageDays > AGE_THRESHOLD_DAYS) {
        add(id, {
          kind: "age",
          weight: WEIGHTS.age,
          explanation: `The item is more than ${AGE_THRESHOLD_DAYS} days older than the run.`,
          evidence: { ageDays },
        });
      }
    }
    const shared = [...(idSets[index] ?? [])].filter((token) => observedIds.has(token));
    if (shared.length > 0) {
      add(id, {
        kind: "verifier_overlap",
        weight: WEIGHTS.verifier_overlap,
        explanation:
          "The item mentions an identifier that appears in the output a failed check observed.",
        evidence: { sharedIdentifiers: shared.slice(0, 5).join(" ") },
      });
    }
  });

  // Two items about the same topic that name different identifiers may contradict each other.
  for (const pair of detectConflicts(items)) {
    for (const [self, other, own, theirs] of [
      [pair.a, pair.b, pair.identifiersA, pair.identifiersB],
      [pair.b, pair.a, pair.identifiersB, pair.identifiersA],
    ] as const) {
      add(self, {
        kind: "conflicts_with",
        weight: WEIGHTS.conflicts_with,
        explanation:
          "The item covers the same topic as another delivered item but names different identifiers.",
        evidence: {
          otherRevisionId: other,
          wordOverlap: Math.round(pair.overlap * 100) / 100,
          ownIdentifiers: own.slice(0, 4).join(" "),
          otherIdentifiers: theirs.slice(0, 4).join(" "),
        },
      });
    }
  }
  const chosen = new Set(input.selected ?? []);
  const all: Candidate[] = items.map((item, index) => {
    const own = signals.get(item.revisionId) ?? [];
    const sum = own.reduce((total, s) => total + s.weight, 0);
    return {
      revisionId: item.revisionId,
      position: index + 1,
      score: Math.round(Math.min(1, sum) * 1000) / 1000,
      signals: own,
      selectedManually: chosen.has(item.revisionId),
    };
  });
  const candidates = all
    .filter((c) => c.score > 0 || c.selectedManually)
    .sort((x, y) => y.score - x.score || x.revisionId.localeCompare(y.revisionId));
  const heuristic = candidates.filter((c) => c.score >= MIN_SUSPICION_SCORE);
  return {
    candidates,
    insufficient: heuristic.length === 0,
    ambiguousTop:
      heuristic.length >= 2 && (heuristic[0]?.score ?? -1) === (heuristic[1]?.score ?? -2),
    notice: NOTICE,
  };
}

/**
 * Builds metadata from the retrievable corpus: the items a retrieval could return. Pass the
 * corpus items only, never ground-truth fields. Only revision 1 of each item is known here.
 */
export function metadataFromCorpus(
  items: readonly {
    readonly itemId?: string | undefined;
    readonly project?: string | undefined;
    readonly createdAt?: string | undefined;
    readonly validFrom?: string | undefined;
    readonly validUntil?: string | undefined;
    readonly supersededBy?: string | undefined;
  }[],
): Map<string, ItemMetadata> {
  const out = new Map<string, ItemMetadata>();
  for (const item of items) {
    if (item.itemId === undefined) continue;
    out.set(`${item.itemId}@1`, {
      ...(item.project !== undefined ? { project: item.project } : {}),
      ...(item.createdAt !== undefined ? { createdAt: item.createdAt } : {}),
      ...(item.validFrom !== undefined ? { validFrom: item.validFrom } : {}),
      ...(item.validUntil !== undefined ? { validUntil: item.validUntil } : {}),
      ...(item.supersededBy !== undefined ? { supersededBy: item.supersededBy } : {}),
    });
  }
  return out;
}
