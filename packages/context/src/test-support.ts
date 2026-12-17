import { createRevision } from "./revision.js";
import type { ContextItemInput, ContextItemRevision } from "./schema.js";

const T0 = new Date("2026-01-01T00:00:00.000Z");

export function revision(
  overrides: Partial<ContextItemInput> = {},
  now: Date = T0,
): ContextItemRevision {
  return createRevision(
    {
      content: "Tag helpers live in src/text.ts.",
      sourceType: "documentation",
      sourceRef: "docs/tags.md",
      project: "notes-demo",
      ...overrides,
    },
    { now },
  );
}
