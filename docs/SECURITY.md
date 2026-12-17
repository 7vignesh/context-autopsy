# Security Model

Status: partly implemented. Active controls: secret handling (`.gitignore`, `.env.example`, a test scanning for secret-shaped literals), validated configuration that never echoes credentials, and the telemetry redaction in P1 (see [SENTRY.md](SENTRY.md)). Tool, filesystem, and replay controls are design requirements for P2 and later.

## Threat model

Assets: API keys, the Sentry DSN, the developer's files, and the integrity of benchmark results. Adversaries: malicious or poisoned context (memories, documents, tool output), a manipulated model, and mistakes by the developer.

## Secret management

- Secrets come from environment variables, loaded from a local, git-ignored `.env`.
- `.env.example` documents names only, with empty values.
- No credentials in source, tests, docs, fixtures, or CI logs. CI needs no secrets for P0.
- Secret values are never printed or included in errors. Config loading reports missing variable names only.
- Test fixtures use obviously fake values.

## Filesystem isolation

- Agent tools and replays operate inside a freshly created temporary fixture directory.
- Every path a tool receives is resolved and checked to stay inside that root, including after resolving `..` and symlinks. This is tested on Windows and Linux (drive letters, backslashes, case insensitivity).
- Fixture directories are deleted after each run. Replays never write to the repository or home directory.

## Restricted tool execution

- Tools are an explicit allowlist of typed functions (for example, read a file, write a file, search within the fixture).
- There is no general shell tool. If a command tool is ever needed, it runs a fixed set of allowlisted programs via an argument array, with no shell interpretation, with a timeout and output limit.
- Network access from tools is off by default.
- Step count, token, and time limits bound every run.

## Telemetry redaction

- Sentry is off without a DSN.
- By default, spans carry identifiers, hashes, counts, token usage, latency, model name, and verdicts. They do not carry prompts, completions, memory contents, source code, or credentials.
- Redaction uses `beforeSend`, `beforeSendSpan`, `beforeSendLog`, and `beforeSendMetric` hooks. Attributes use an explicit allowlist of exact keys with value rules, so unknown attributes are dropped. Errors are rebuilt with a failure classification only (no provider messages, causes, or stack traces). Logs carry fixed event codes. A future SDK that renames a required attribute would lose it, which the preservation tests are meant to catch. Re-run them when upgrading `@sentry/node` or `ai`.
- Local file paths and environment values are stripped.
- Tests feed canary secrets and content through the real SDK pipeline into an in-memory transport and assert none reach the outgoing items. They cannot show what the real Sentry endpoint stores.

## Prompt injection and untrusted context

- Retrieved memories, tool output, and fixture files are untrusted data. They are inserted into prompts in labeled, delimited sections, with an instruction that they are data.
- Delimiting reduces but does not eliminate injection risk. Therefore the real controls are capability limits: the restricted tools above, and no tool can reach secrets or the network.
- Verification never trusts agent self-reports or text within context.
- Injection scenarios may be added to the benchmark. Their results are reported like any other.

## Data retention

- Run data lives in a local SQLite file under a git-ignored directory. Nothing is uploaded except redacted Sentry events.
- Provide a command (from P3) to delete stored runs. A configurable retention period applies to stored content.
- Database files and results containing raw content are never committed. Committed benchmark results include metrics and hashes, not raw model outputs unless the fixtures are synthetic and the files are reviewed.

## Replay safety

- Replays use disposable copies of synthetic fixtures. Replaying against real user data is not supported.
- Interventions (removing or replacing context) apply to the in-memory prompt assembly, not to the source memory store.
- Each replay is independent, with no shared state between replays.
- Replay costs are bounded by configured maximum runs and a budget limit.

## Reporting vulnerabilities

Open a private security advisory on the GitHub repository. Do not post secrets or exploit details in public issues.
