# benchmarks/fixtures

Disposable agent workspaces. Every fixture must contain `fixture.json` with `"synthetic": true` so the workspace guard only copies an explicitly declared disposable fixture, never a live repository. Fixtures are copied, never modified, never executed, and are excluded from lint and formatting.

- `ts-notes-demo`: a tiny synthetic TypeScript text-helper library used by the P2 demo task and tests.
- `lab-orders`: a small synthetic order-handling library used by the failure laboratory scenarios. Its hash is recorded in every scenario that uses it.
- `fossel-hook-input`: a minimal, isolated fixture derived from public Fossel revision `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b` (MIT) for the P11 case study. The source files are committed copies, not a pointer to a live repository; `LICENSE.txt` and `PROVENANCE.md` record its origin and one export-only adaptation. The `"synthetic": true` marker is the workspace guard's disposable-fixture declaration for this committed copy.
