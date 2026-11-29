# NightSteward — architecture, tools, permissions

Selected track: **T1 Inbox & Calendar**.

## What it is

A single-job agent: run a mailbox the way a careful chief of staff would.
For each incoming message it reads and screens the content, plans the
handling, checks every proposed action against a code-enforced policy,
acts through real tools against sandboxed systems (a file-backed mailbox,
calendar and task store), verifies each post-condition, and records
everything in an append-only audit trail.

## Stack

- Node.js ≥ 20, ES modules, **zero npm dependencies** (the built-in test
  runner, `node:http`, and `node:fs` are all it needs). No build step.
- Planner: built-in deterministic planner by default; optional hosted-LLM
  classifier behind `LLM_API_KEY` (any OpenAI-compatible endpoint), with
  deterministic fallback on any error. Model used for the committed
  traces: none — deterministic, $0.
- State: plain files in the workspace (JSON stores, `.eml` files, JSONL
  traces), so a judge can inspect before/after state with no tooling.

## The loop

`src/agent.js` — for each message:

1. **Observe** — read the raw `.eml`, hash it (SHA-256), parse it
   (`src/tools/mail.js`).
2. **Screen** — the input firewall (`src/firewall.js`) classifies the
   message clean / flagged / quarantine; flagged instruction-like spans
   are stripped from the planner's copy.
3. **Plan** — the planner (`src/planner.js`) classifies intent
   (meeting request, invoice, receipt, destructive request, FYI) and
   builds a concrete action list with a written rationale.
4. **Policy-check** — every action goes through `src/policy.js` before
   any tool runs: allow / approval / deny, with the reason traced.
5. **Act** — tools execute; a failed call is retried once, then marked
   failed while the rest of the plan continues.
6. **Verify** — each action's post-condition is checked against the
   store (event exists, outbox file exists, follow-up recorded, no
   matching mail remains) and traced.
7. **Trace** — all of the above is already in the audit trail
   (`src/trace.js`); the message is then archived or quarantined.

The kill switch (`src/killswitch.js`) is checked before every tool call
and between messages.

## Tools and permissions

Permissions are scoped to the one job. The policy engine classifies every
tool; an unclassified tool is denied by default.

| Tool | Class | Notes |
|---|---|---|
| `mail.read` | read | parse/list the watched inbox |
| `calendar.read` | read | availability + conflict checks |
| `followups.list` | read | |
| `calendar.book` | reversible write | creates an event + ICS file |
| `calendar.cancelOwn` | reversible write | only events the agent itself created |
| `followups.create` / `followups.complete` | reversible write | the "file it for the owner" path |
| `mail.archive` | reversible write | moves a handled message out of the inbox |
| `mail.send` | external send | automatic **only** to the configured allowlist; otherwise approval. Per-hour cap enforced |
| `mail.deleteMatching` | destructive | approval-gated (or hard-denied with `DESTRUCTIVE_MODE=deny`) |
| `mail.forward` | destructive | classified and gated; no planner path ever proposes it |

There is deliberately **no** payment tool, no shell tool, no web tool,
and no bulk-send path (sends to more than 5 recipients are hard-denied
in the policy engine regardless of approvals).

## Budgets (enforced in code)

- `MAX_STEPS_PER_RUN` (default 200) tool executions per run.
- `MAX_SENDS_PER_HOUR` (default 20), persisted across runs in
  `state.json`.
- Tool failures: one bounded retry, then the action is marked failed and
  the run reports it — never a silent retry loop.

## Modes

- **Sandbox (default, judged path):** deterministic planner, sends land
  in `outbox/` as `.eml` files, fixtures seed the workspace. $0, no keys.
- **LLM classification (optional):** set `LLM_API_KEY` (+ optional
  `LLM_BASE_URL`, `LLM_MODEL`). The model only classifies and extracts;
  action construction, policy, tools and tracing are identical.
- **Watcher:** `npm start` polls the inbox and processes new mail as it
  arrives, with the dashboard on `:4317`.
