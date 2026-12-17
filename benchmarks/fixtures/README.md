# benchmarks/fixtures

Synthetic projects used as disposable agent workspaces. Every fixture must contain `fixture.json` with `"synthetic": true`. Fixtures are copied, never modified, and are excluded from lint and formatting.

- `ts-notes-demo`: a tiny TypeScript text-helper library used by the P2 demo task and tests.- `lab-orders`: a small order-handling library used by the failure laboratory scenarios. Its hash is recorded in every scenario that uses it.
