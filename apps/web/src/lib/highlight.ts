export interface Part {
  readonly text: string;
  readonly hit: boolean;
}

/**
 * Splits text so that each occurrence of one of the identifiers can be marked. Matching is exact
 * and case-sensitive, and longer identifiers win over shorter ones that they contain.
 */
export function highlightParts(text: string, identifiers: readonly string[]): Part[] {
  const wanted = [...new Set(identifiers)]
    .filter((s) => s !== "")
    .sort((a, b) => b.length - a.length);
  if (wanted.length === 0) return [{ text, hit: false }];
  const escaped = wanted.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(${escaped.join("|")})`, "g");
  const set = new Set(wanted);
  return text
    .split(pattern)
    .filter((part) => part !== "")
    .map((part) => ({ text: part, hit: set.has(part) }));
}
