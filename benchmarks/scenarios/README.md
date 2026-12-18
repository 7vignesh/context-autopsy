# benchmarks/scenarios

Sealed scenario files for the failure laboratory. Do not edit them by hand: change `packages/autopsy/src/lab/catalog.ts` and run `pnpm lab:build`. Editing a file, or the fixture it points to, makes it fail its hash check when loaded.

| Scenario                          | Family        | Matched control                            |
| --------------------------------- | ------------- | ------------------------------------------ |
| `stale-pricing-convention`        | stale         | `stale-pricing-convention-control`         |
| `stale-api-version`               | stale         | `stale-api-version-control`                |
| `contradictory-audit-events`      | contradictory | `contradictory-audit-events-control`       |
| `contradictory-validation-style`  | contradictory | `contradictory-validation-style-control`   |
| `cross-project-date-format`       | cross_project | `cross-project-date-format-control`        |
| `cross-project-id-format`         | cross_project | `cross-project-id-format-control`          |

See `docs/EVALUATION.md` for how scenarios and controls are built, and `docs/ARCHITECTURE.md` for the file format.
