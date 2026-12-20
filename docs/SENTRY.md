# Sentry Agent Tracing (P1)

Status: implemented, tested offline, and verified live: the P1 smoke trace and the P9B live investigation trace were confirmed in Sentry by the maintainer (see the last section).

## What is instrumented

`packages/telemetry` is the only package that imports `@sentry/node` (pinned to 11.27.0). `packages/agent` runs the model and tool loop with the Vercel AI SDK (`ai` 7.1.6). Sentry's built-in Vercel AI integration creates the model and tool spans automatically. This repository adds only one manual span, the parent `agent run` span, which carries run and conversation IDs and the verified outcome. It does not create model or tool spans, so nothing is duplicated, and it does not call the AI SDK's `registerTelemetry`, which Sentry documents as a source of duplicate spans.

Resulting trace for the smoke test (names as emitted by the integration):

```
agent run                         op context_autopsy.run   (this repo)
  invoke_agent                    op gen_ai.invoke_agent   (integration)
    generate_content <model>      op gen_ai.generate_content
    execute_tool get_project_version   op gen_ai.execute_tool
    generate_content <model>      op gen_ai.generate_content
```

The hierarchy, token attributes, and absence of duplicate spans are asserted in `packages/agent/src/telemetry-integration.test.ts` using an in-memory transport and a mock model.

## Environment

All variables are read from the process environment. `pnpm smoke:agent` also loads `.env` from the repository root without overriding variables that are already set.

| Variable                       | Default                    | Notes                                                                     |
| ------------------------------ | -------------------------- | ------------------------------------------------------------------------- |
| `SENTRY_DSN`                   | empty                      | Empty disables telemetry. Never hardcode it.                              |
| `SENTRY_TRACES_SAMPLE_RATE`    | `1.0`                      | Number from 0 to 1.                                                       |
| `SENTRY_ENVIRONMENT`           | `development`              |                                                                           |
| `SENTRY_RELEASE`               | `context-autopsy@0.1.0-p1` | Optional override.                                                        |
| `LLM_PROVIDER`                 | `google`                   | `google` or `openai`. Empty means `google`. Never switched automatically. |
| `LLM_MODEL`                    | `gemini-3.1-flash-lite`    | Default applies to Google only. Required for OpenAI.                      |
| `GOOGLE_GENERATIVE_AI_API_KEY` | empty                      | Required when the provider is `google`.                                   |
| `OPENAI_API_KEY`               | empty                      | Required when the provider is `openai`.                                   |
| `LLM_MAX_OUTPUT_TOKENS`        | `2048`                     | Integer 1 to 32768, per request.                                          |
| `LLM_TIMEOUT_MS`               | `60000`                    | Integer 1000 to 600000, for the whole run.                                |

Validation errors name the variable and never print its value. Whether `gemini-3.1-flash-lite` is available to your key is not checked in advance. If the provider rejects the model, the run fails with `invalid_request` and nothing falls back to another model.

## Running the smoke test

```
pnpm smoke:agent
```

This is the only command that contacts a model provider. It is never run by `pnpm test`, `pnpm validate`, or CI. It requires **both** the selected provider's credentials **and** `SENTRY_DSN`. If either is missing it exits with code 2 before making any model request and lists everything that is missing. Offline code and tests keep working with disabled telemetry. The task is synthetic. The model must call the read-only tool `get_project_version` for the fixture project `atlas-demo` and answer with the version. A deterministic check then compares the tool result the runtime recorded and the final answer with the fixture value. It does not ask a model whether the answer is right.

Request budget: at most 3 model requests per execution. The cap is enforced at the model boundary, SDK retries are disabled, and quota or rate-limit errors are never retried. Exit codes: `0` verified success, `1` run or verification failure, `2` invalid configuration (no request is made).

The output is a sanitized summary: run ID, trace ID, provider and model, actual model and tool call counts, provider-reported tokens, latency, verification result, and flush status. Unknown values print as `unknown`, never `0`. The estimated cost prints as unknown because no price table is configured. Billed cost is not measured. Treat a free-tier run as free only after checking your provider's console.

### Free-tier usage

The default configuration targets Google's free tier. Each execution makes 2 model requests when the model behaves (one that calls the tool and one that answers), with a hard ceiling of 3. Free-tier limits and model availability are set by Google and can change. Quota exhaustion fails the run with failure class `quota_exhausted` and is not retried. The project never enables billing and never uses a ChatGPT or Codex subscription as an inference backend.

## Viewing traces in Sentry

1. Set `SENTRY_DSN` in `.env` for the `context-autopsy` Node.js project and run the smoke test.
2. Copy the trace ID from the summary.
3. In Sentry, open **Explore > Traces** and search by that trace ID, or open the **Agents** view (Insights) and select the run.
4. In the trace waterfall, inspect the `invoke_agent` span and its `generate_content` and `execute_tool` children. Model spans show `gen_ai.request.model`, `gen_ai.provider.name`, and `gen_ai.usage.*` token counts. Tool spans show `gen_ai.tool.name`.
5. The `agent run` span shows `context_autopsy.*` attributes: `run_id`, `conversation_id`, `outcome`, `verification`, `failure_class`, `model_calls`, `tool_calls`, and aggregate usage.
6. Conversations are keyed by `gen_ai.conversation.id`, which this repository sets from the conversation ID.

Navigation labels in the Sentry UI change over time. Search by trace ID or by `context_autopsy.run_id` if the menu names differ.

Metrics `context_autopsy.agent.runs`, `.duration`, `.input_tokens`, and `.output_tokens` are emitted when telemetry is enabled. Token metrics are emitted only when the provider reported tokens.

## Agent task attributes (P2)

`runAgentTask` adds three run attributes, each with an exact key and value rule in the allowlist: `context_autopsy.files_changed` (count), `context_autopsy.stop_reason` (one of `completed`, `model_call_budget`, `token_budget`, `tool_budget`, `output_limit`, `other`, `error`), and `context_autopsy.token_budget_overshoot` (boolean). Tool arguments, tool results, file names, file contents, task text and system instructions are not sent. Tool names appear on the `execute_tool` spans. Tests with canary file names, contents, patches, task text and temporary paths confirm none reach the in-memory transport.

## Context attributes (P3)

When a run has a context option, two spans are added under the `agent run` span: `context retrieval` (op `context_autopsy.retrieval`) and `context assembly` (op `context_autopsy.assembly`). No model or tool spans are added, so the AI Agents view still shows one `invoke_agent` span with its model and tool children.

Allowed attributes, each with an exact key and value rule: `context_autopsy.context.candidates`, `.included`, `.excluded`, `.deduplicated`, `.assembly_chars`, `.retrieval_ms`, `.requests_with_context` (non-negative numbers) and `.snapshot_id` (`asm_<uuid>`), `.retrieval_id` (`ret_<uuid>`). The IDs are random and opaque. Content hashes are deliberately not sent, because a hash of a short or predictable memory can be guessed and compared. Memory text, source references, project names, queries and file paths stay in the local database. Tests with canary values confirm none reach the outgoing items, and that no 64-character hex digest appears.

To find the local record for a trace, search the database for the trace ID (`agent_runs.trace_id`, `model_requests.trace_id`) or for the snapshot ID. A model request row is linked to the trace and the request index, not to a specific model span.

## Laboratory attributes (P4)

Laboratory runs add a `verification` span (op `context_autopsy.verification`) under the run span, and these run-span attributes, each with an exact key and value rule: `context_autopsy.lab.family` (`stale`, `contradictory`, `cross_project`, `clean_control`), `.scenario_id` (the opaque `scn_` identifier, never the descriptive scenario name), `.verification` (`PASS`, `FAIL`, `INCONCLUSIVE`), `.checks_passed`, `.checks_failed`, `.verification_ms`, `.failure_category` (one primary category such as `convention_violation`), `.outcome_class` (`verified_pass`, `semantic_failure`, `incomplete_run`, `infrastructure_error`), `.fault_exposure` (`none` through `response_received`), `.fault_attempted` (true if a planted revision was in a request whose provider call started) and `.verifier_version`.

A verified semantic failure and an infrastructure error look different in Sentry. A semantic failure ends with `lab.outcome_class = semantic_failure`, a `verification` span with `FAIL`, and **no error event**: the agent ran correctly and the check failed. An infrastructure error (for example quota) ends with `lab.outcome_class = infrastructure_error`, no verification span, and one error event whose message is only `agent run failed: <class>`.

The verdict is a static convention check result (see ARCHITECTURE.md), not a behavioral one. Not sent: expected values, observed values, check IDs, evidence (files and lines), source code, memory text, project names, scenario names or descriptions, paths, or any hash. Tests with ground-truth strings, source identifiers and memory text assert none appear in the outgoing items.

## Investigation traces (P5)

One investigation is one trace, with its own trace ID.

```
investigation                      context_autopsy.investigation
├─ source reconstruction           context_autopsy.investigation.source-reconstruction
├─ candidate analysis              context_autopsy.investigation.candidate-analysis
├─ intervention preparation        context_autopsy.investigation.intervention-preparation
├─ replay execution (one per run)  context_autopsy.replay
│   └─ agent run (existing)        context_autopsy.run  → model and tool spans (existing)
└─ attribution calculation         context_autopsy.investigation.attribution
```

The agent, model and tool spans are the ones the runtime already creates. Investigations add no model span and no tool span. The `trace_id` of each replay run and of the investigation is stored in SQLite, so a stored run can be matched to its trace.

Exact-key attributes, all on the allowlist (any other key, or a value that fails its rule, is dropped):

| Attribute (`context_autopsy.investigation.`)                                                                                                                      | Value                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `id`                                                                                                                                                              | opaque `inv_<uuid>`                                                                      |
| `phase`                                                                                                                                                           | `source_reconstruction`, `candidate_analysis`, `intervention_preparation`, `attribution` |
| `state`                                                                                                                                                           | `completed`, `partial`, `cancelled`                                                      |
| `intervention_type`                                                                                                                                               | `baseline`, `remove`, `replace`, `add`                                                   |
| `repetition`, `run_index`                                                                                                                                         | counts                                                                                   |
| `planned_runs`, `attempted_runs`, `completed_runs`, `conclusive_runs`, `inconclusive_runs`, `infrastructure_errors`, `cancelled_runs`, `conditions`, `candidates` | counts                                                                                   |
| `candidates_insufficient`, `comparable`, `diagnostic`                                                                                                             | booleans                                                                                 |
| `evidence`                                                                                                                                                        | `simulated`, `live`, `mixed`                                                             |
| `baseline_fidelity`, `matched_settings`                                                                                                                           | `passed`, `failed`, `not_evaluated`                                                      |
| `verdict`                                                                                                                                                         | `PASS`, `FAIL`, `INCONCLUSIVE`                                                           |
| `outcome_class`                                                                                                                                                   | the four outcome classes                                                                 |
| `effect_pp`, `operational_effect_pp`                                                                                                                              | signed number from -100 to 100 (set only for a single-intervention investigation)        |
| `assessment`                                                                                                                                                      | one of the fixed assessment labels                                                       |
| `model_requests`, `input_tokens`, `output_tokens`, `duration_ms`                                                                                                  | counts                                                                                   |

Never sent: memory or correction contents, source code, paths, prompts, patches, tool arguments, revision IDs, content hashes, the seed, verifier observations or credentials. The tests send a full investigation through the real SDK with an in-memory transport and search every transmitted item for canaries (memory text, correction text, file paths, patch text, revision IDs, the scenario name, the DSN key and an API key). The DSN appears in the envelope header, as the protocol requires to address Sentry, and is not part of the items.

A successful flush still does not prove ingestion. The P9B live investigation flushed its telemetry to the configured Sentry project, and the maintainer later confirmed ingestion of both traces in Sentry. Trace IDs, span counts and the confirmed hierarchy are in [LIVE-VALIDATION.md](LIVE-VALIDATION.md) and in the P9B note at the end of this document.

## Context guard traces (P6)

A guarded run adds one `context guard` span under the agent run. It comes after retrieval and assembly and before the model calls.

```
agent run                                  context_autopsy.run
├─ context retrieval                       context_autopsy.retrieval
├─ context assembly                        context_autopsy.assembly
├─ context guard                           context_autopsy.guard
│   ├─ conflict analysis                   context_autopsy.guard_conflicts
│   ├─ historical evidence lookup          context_autopsy.guard_evidence
│   ├─ guard decision processing           context_autopsy.guard_decisions
│   └─ remediation generation              context_autopsy.guard_remediation
└─ model and tool spans (existing)
```

The basic guard opens the decision and remediation spans only. Guards add no model or tool span. Exact-key attributes on the guard span and the run span (anything else, or a value that fails its rule, is dropped):

| Attribute (`context_autopsy.guard.`)                                               | Value                                  |
| ---------------------------------------------------------------------------------- | -------------------------------------- |
| `mode`                                                                             | `none`, `basic`, `enhanced`            |
| `policy_version`                                                                   | a short label such as `guard-policy@1` |
| `items_evaluated`, `allowed`, `warned`, `demoted`, `excluded`, `upstream_excluded` | counts                                 |
| `conflicts`, `ambiguities`, `evidence_records`, `recommendations`                  | counts                                 |
| `evidence_available`, `payload_changed`                                            | booleans                               |
| `payload_reduction_pct`                                                            | number from 0 to 100                   |
| `latency_ms`                                                                       | count                                  |

Never sent: memory text, prompts, correction text, file contents or paths, revision IDs, investigation IDs, reason codes, evidence, recommendations, configuration hashes, credentials or free-text errors. The tests send a guarded run through the real SDK with an in-memory transport and search every transmitted item for canaries (memory text, revision IDs, investigation IDs, file paths, patch text, the scenario name, recommendation text, the DSN key and an API key).

## Cost fields

`context_autopsy.cost.estimated_usd` appears only when a price table is supplied to the code, and is always paired with `context_autopsy.cost.kind = estimated`. There is no billed-cost field, because the application cannot observe billing.

## Flush is not ingestion

`Sentry.flush()` resolves when the SDK has handed its queue to the transport and the transport reported success, or when the timeout expires. It does not prove that Sentry accepted, processed, sampled, or displayed the data. A wrong DSN, project rate limits, or server-side filtering can still prevent data from appearing. The summary therefore always prints the dashboard check as **PENDING**. Confirm ingestion by finding the trace in Sentry.

## Troubleshooting missing traces

- The summary says `Trace ID: unavailable`: `SENTRY_DSN` is empty, so telemetry is disabled.
- Flush status is `timeout`: the network or Sentry endpoint is unreachable. Check connectivity and the DSN host.
- Flush status is `flushed` but nothing appears: check the DSN belongs to the `context-autopsy` project, check the project's rate limits and inbound filters, wait a minute and search by trace ID, and confirm `SENTRY_TRACES_SAMPLE_RATE` is above 0.
- Spans appear without token counts: the provider did not report usage. The run records tokens as unknown. This is expected for some providers.
- Telemetry must be initialized before the agent package is imported. `scripts/smoke-agent.ts` does this. Any new entry point must too.
- Sentry v11 ignores `beforeSendTransaction` with streamed spans. This repository uses `beforeSendSpan` for that reason.
- Spans or attributes missing after an SDK upgrade: the allowlist in `redact.ts` may need the new key name.

## Privacy guarantees and limits

What the code does:

- Sentry input and output recording for AI calls is off at three levels: `dataCollection.genAI`, the integration's `recordInputs` and `recordOutputs`, and the AI SDK call's own `telemetry` options. SDK v11 has no `sendDefaultPii` option, so every `dataCollection` category is set explicitly: no user info, cookies, headers, HTTP bodies, query params, database data, queue arguments, stack-frame variables, or source context lines. The server name is not sent. Breadcrumbs are dropped.
- The HTTP, fetch, console, modules, and local-variable integrations are removed, so no outbound URLs, console output, or module lists are collected.
- **Attribute allowlist.** Every span, log, and metric attribute passes through `ALLOWED_ATTRIBUTES` in `packages/telemetry/src/redact.ts`. Each permitted key is listed by its exact name with a rule for its value (a pattern, an enum, or a non-negative number). Prefixes grant nothing: `sentry.custom`, `gen_ai.usage.custom` and `context_autopsy.custom` are dropped. A permitted key whose value breaks its rule is dropped too, so free text cannot ride in a permitted key. Span names must match a plain-character pattern or become `span`.
- **Errors carry a classification only.** The original provider error, its message, nested causes, response bodies, request values, and stack traces are never passed to Sentry. A failed run reports `AgentRunFailure: agent run failed: <class>`, for example `quota_exhausted`. As a second layer, every error event, including uncaught exceptions and events captured by other code, is rebuilt from scratch: only the outermost exception type, a redacted message, the trace context, and the `run_id` and `failure_class` tags survive. Stack traces, extra data, other contexts, user, request, breadcrumbs, and nested causes are removed. The cost is that Sentry issues have no stack traces. Use the local run output for debugging.
- **Logs carry fixed event codes only** (`agent.run.started`, `agent.run.completed`, `agent.run.failed`) with allowlisted attributes. A log with any other message is dropped before sending. `telemetry.log` accepts only those codes.
- **Run attributes** accept only `scenario`, `provider`, and `model`, with plain identifier values. Anything else throws before it reaches telemetry.
- All remaining strings are also scrubbed for API keys, bearer tokens, DSNs, secret query parameters, the exact values of the configured secret environment variables, the home directory, and the working directory.
- Tests send canary prompts, tool arguments, tool results, nested provider errors, sensitive log messages, arbitrarily named attributes, key-shaped strings, a DSN, and local paths through the real SDK pipeline into an in-memory transport and assert that none appear in the outgoing items. They also assert that required AI metadata (operation, provider, model, tokens, tool name, conversation ID, span hierarchy) is preserved.

What it does not guarantee:

- The allowlist depends on the attribute names the integration emits today. If a future SDK version renames a required attribute (for example a token count key), that attribute is silently dropped and the trace loses it. The preservation tests exist to catch this. Re-run them when upgrading `@sentry/node` or `ai`.
- Allowed values such as model names, tool names, and span names are limited by character pattern, not by meaning. Developer-chosen names are assumed not to be secret.
- Envelope headers contain the DSN public key by protocol design. It is not treated as a secret by Sentry, and it is not removed.
- Tool names, model names, provider names, run IDs, conversation IDs, token counts, latencies, and outcome labels are sent. The scenario fixture value and project name used by the smoke task are not.
- The tests use a mock transport. They do not prove what the real Sentry endpoint stores.

## Status of live verification

| Item                                  | Status                                                               |
| ------------------------------------- | -------------------------------------------------------------------- |
| Offline tests for all behavior above  | Passing                                                              |
| Live Gemini call with tool use        | Verified once by the maintainer (below)                              |
| Trace visible in the Sentry dashboard | Confirmed by the maintainer (P1 smoke; P9B live investigation below) |
| OpenAI provider against the real API  | Not tested; construction only                                        |

### Live verification result (reported by the maintainer)

One live run of `pnpm smoke:agent` succeeded with `gemini-3.1-flash-lite` on the Google provider:

| Measure                  | Value                                                     |
| ------------------------ | --------------------------------------------------------- |
| Model calls              | 2                                                         |
| Tool calls               | 1                                                         |
| Input tokens             | 315                                                       |
| Output tokens            | 31                                                        |
| Latency                  | 2611 ms                                                   |
| Independent verification | PASSED                                                    |
| Sentry ingestion         | Confirmed in the AI Agents dashboard and Explore > Traces |
| Spans visible            | 5 (`agent run`, `invoke_agent`, 2 model calls, 1 tool)    |

These figures come from the maintainer's run. They were not produced by an automated test in this repository, and no trace ID is recorded here. Cost was not measured. The run used the free tier, and no further live requests were needed for P1.

### P9B live investigation trace (confirmed by the maintainer)

The P9B live counterfactual investigation (one source run and one partial investigation, result
insufficient evidence; see [LIVE-VALIDATION.md](LIVE-VALIDATION.md)) was the first live
investigation sent to Sentry. Both commands reported telemetry flush `flushed`; a flush alone does
not prove ingestion. The maintainer manually confirmed ingestion of both traces in Sentry:

| Trace         | Trace ID                           | Confirmed in Sentry                                                                                   |
| ------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Source run    | `242ace28d978433bb3c210d1852d2a98` | 16 spans                                                                                              |
| Investigation | `9fb45eabf2b24f2c84ad9b3574638f6e` | 75 spans, 10 logs, 20 metrics, 28.28 s root duration; all five attempted replay runs share this trace |

The investigation waterfall visibly confirms the custom investigation, replay, agent, model, tool
and verification span hierarchy described for P5 and P4 above. No prompts, memory text, tool
arguments, paths, revision IDs or credentials were expected in the trace; the confirmed counts are
the maintainer's manual observation, not an automated assertion against the real Sentry endpoint.
The experiment's result remains partial and insufficient evidence.

### Live write-scope confirmation trace (confirmed by the maintainer)

The single live write-scope confirmation run (see [LIVE-VALIDATION.md](LIVE-VALIDATION.md)) flushed
trace `d186a55fd5b24e0095a9225887750cdb`. The maintainer manually confirmed ingestion in Sentry:
34.24 s root duration, 16 spans, 2 logs, 4 metrics and 2 issues. The waterfall shows the model/tool
span hierarchy, including one 29.75 s model call. The two rejected `src/index.ts` writes are
confirmed from local execution history, because paths and tool arguments are not sent to Sentry.
The run was incomplete and its verdict remains INCONCLUSIVE.

### P11C and P11D Fossel case-study traces (confirmed by the maintainer)

The P11C single-baseline feasibility pilot and the P11D controlled investigation were manually
confirmed in the Sentry dashboard from the maintainer's screenshots. Both show real ingestion and
the nested model/tool (P11C) and investigation/agent/model/tool (P11D) hierarchy. The counts below
are the maintainer's manual observations from those screenshots, not automated assertions against
the Sentry endpoint; no prompt, memory text, path, revision ID, hash or credential is claimed in
the traces, and billing cost was not measured.

| Trace                         | Trace ID                           | Confirmed in Sentry                                                                                                            |
| ----------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| P11C feasibility pilot        | `af009b2d1bed46b6958fe06231b7fa33` | 1.16 minutes root duration, 24 spans, 2 logs, 4 metrics, 0 issues; nested agent/model/tool hierarchy visible                   |
| P11D controlled investigation | `b1ca4dd8fd954f038167082115ecb971` | 19.29 minutes root duration, 359 spans, 30 logs, 60 metrics, 3 issues; nested investigation/agent/model/tool hierarchy visible |

The P11D root duration includes deliberate request pacing (941,860 ms of the 1,156,748 ms local
wall time; measured provider model-call time was 211,949 ms). Pacing is not a Sentry span, and a
model span's duration may include deliberate pacing wait. The three P11D issues are recorded only
as the dashboard count shown; their contents are not inferred here. The earlier P11B six-request
investigation traces (`3323cc546f8d4c6abb90a471c5737fb8` source and
`6d1bd4ae3fc34113862613a04cae1c6e` investigation) remain local records and are not part of the
confirmed Sentry evidence recorded above. The static verifier's PASS/FAIL is pattern conformance,
not runtime correctness; the memories are constructed experimental context, not historical Fossel
memories. No further live requests are authorized.
