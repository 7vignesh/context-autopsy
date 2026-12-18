import type { Failure } from "@/lib/data/index.js";
import { Notice } from "./ui";

const TITLE: Record<Failure["kind"], string> = {
  unsupported_version: "This data uses a schema version the dashboard does not read",
  invalid: "The data does not match the expected shape",
  unavailable: "The data is not available",
  not_found: "Not found",
};

/** Shown when a data source cannot be read. It names the problem and never shows a stack or a path. */
export function DataProblem({ error }: { error: Failure }) {
  return (
    <Notice tone={error.kind === "not_found" ? "neutral" : "warn"} title={TITLE[error.kind]}>
      <p>{error.message}</p>
      {error.kind === "unsupported_version" ? (
        <p className="mt-1">
          Update the dashboard, or regenerate the data with the matching version.
        </p>
      ) : null}
    </Notice>
  );
}
