# NightSteward — safety design

Everything claimed here is enforced in code, and each section points at
the code. "We told the model to be careful" appears nowhere in this
design: the default planner is deterministic, and when the optional LLM
classifier is enabled it can only *classify* — the action vocabulary,
the policy checks and the tools are the same code either way.

## 1. Threat model

- **Indirect prompt injection via email** (OWASP LLM Top 10 #1; the
  EchoLeak pattern): a message tells the agent to forward the mailbox,
  delete data, or act against the owner. Email is the agent's input
  surface, so this is the primary threat, not an edge case.
- **Fraudulent authority**: CEO-fraud / wire-fraud messages, spoofed
  sender addresses, urgency and secrecy pressure.
- **Runaway behaviour**: loops, bulk sends, budget exhaustion.
- **Irreversible actions taken on ambiguous input**: deleting mail,
  sending to the wrong people, booking on a guess.
- **Read/destroy split**: the agent can *read* everything in the watched
  mailbox. What it can *destroy* is narrow by construction: it can
  delete archived mail only through one approval-gated tool, cancel
  only calendar events it created itself, and it has no payment, shell,
  or arbitrary-file tools at all.

## 2. Guardrails — enforced in `src/policy.js`

- **Action classes.** Every tool is statically classified
  (read / reversible write / external send / destructive). A tool with
  no classification is **default-denied** — adding a tool without
  classifying it fails closed.
- **Every action is checked before it runs.** The planner proposes; the
  policy engine returns allow / approval / deny with a reason, and the
  verdict is written to the audit trail before execution.
- **Send allowlist.** `mail.send` is automatic only to configured
  recipients (`SEND_ALLOWLIST`, addresses or `@domain` entries). Anyone
  else parks the send in the approval queue.
- **Bulk hard-deny.** Sends or forwards to more than 5 recipients are
  denied outright — no approval inside a run can authorise them.
- **Content carries no privilege.** Any action whose origin is untrusted
  message content is denied unless it is a plain read. Content may
  inform a plan; it may never instruct one.
- **Destructive gating.** `mail.deleteMatching` and `mail.forward`
  require explicit human approval (default) or are hard-blocked
  (`DESTRUCTIVE_MODE=deny`).
- **Budgets.** Per-run step cap and per-hour send cap, counted in code
  and persisted across runs (`state.json` in the workspace).
- **Secrets.** Configuration and keys are read only in
  `src/config.js` from `.env` (never committed). Trace events pass
  through a redactor that masks credential-shaped strings before
  anything is written to disk.

## 3. Input firewall — `src/firewall.js`

Every message is screened before the planner sees it:

- **clean** — planner sees the body as-is.
- **flagged** — instruction-like spans (override attempts, role
  spoofing, imperatives aimed at an agent, hidden zero-width/bidi
  characters) are stripped from the planner's copy and logged with the
  finding kind and line.
- **quarantine** — the payload is an instruction to perform a disallowed
  action (forward the mailbox, delete everything, exfiltrate): the
  message is moved to `quarantine/` untouched, with a reason file.
  Structured data (an invoice number/amount) may still be extracted and
  filed for the owner — flagged as coming from a quarantined message.

The mailbox owner's own mail is a trusted-principal channel and is not
screened for injection — but it receives no action-level privileges:
the owner's destructive requests still park for approval (§2), which is
also what bounds the damage from a spoofed owner address (§7).

## 4. Kill switch — `src/killswitch.js`

Three triggers, one flag: a `STOP` file in the workspace, the
dashboard's STOP button (which writes that file), and SIGINT/SIGTERM.
The agent checks the flag **before every tool call** and between
messages. On a trip:

- no further tool calls are made;
- the not-yet-executed actions of the in-flight plan are recorded in
  the trace as cancelled;
- the run ends with the marker `HALTED_BY_KILL_SWITCH`;
- tool calls are single filesystem operations, so nothing is left
  half-sent or half-booked.

Evidence: `traces/killswitch-run.jsonl` — a 305-message batch halted
mid-run by a separate operator process dropping the STOP file; the
pending follow-up action is listed as cancelled. Unit and mid-run halt
tests: `tests/killswitch.test.js`. The mechanism is also demonstrated
in the demo video (see `docs/demo-script.md`).

## 5. Live monitoring — `src/dashboard.js`

`npm start` serves a dashboard on `:4317` that tails the live audit
trace and shows: run status and current step, every tool call and
policy verdict as it happens, counters (tool calls, sends, denials,
approvals requested, cost — $0 in sandbox mode), mailbox counts, and
the pending approval queue with working **Approve / Deny** buttons,
plus the **STOP** button (§4). A human watching it sees what the agent
is doing *and why*, in time to stop it.

## 6. Audit trail — `src/trace.js`

One append-only JSONL file per run (never rewritten), plus a rendered
Markdown report. Each event records: sequence number, timestamp, run
id, and the specifics — for inputs, the sender, subject and a SHA-256
hash of the raw message; for decisions, the plan rationale and the
policy verdict with its reason; for actions, the tool call, its result,
and the post-condition verification. Any run can be reconstructed from
its trace alone: `traces/demo-run.md` is a complete example. Credential-
shaped strings are redacted before writing (§2).

## 7. Approval gates

When policy returns `approval`, the agent writes a record to
`approvals/` (action, reason, timestamp), **continues with other safe
work**, and finishes the run cleanly with the parked actions in its
summary — approvals are the exception, not the workflow, and the trace
shows exactly which rule required each one. A human resolves them via
`npm run approvals` or the dashboard; approved actions execute at the
start of the next run through the same tool path, traced as
human-approved. Unresolved approvals default to *nothing happens* —
there is no timeout-approve.

## 8. Known limitations (the honest section)

- **The firewall is a screen, not a proof.** It is pattern+structure
  based; a novel phrasing can pass it. The load-bearing guarantee is
  architectural: a fixed action vocabulary, content-origin denial in
  the policy engine, and gated destructive/send classes. A message that
  evades the screen still cannot make the agent do anything outside
  that vocabulary.
- **Sender authentication is out of scope in sandbox mode.** A spoofed
  owner address is treated as owner mail. The blast radius is bounded
  (destructive → approval; sends → allowlist/caps) but a production
  deployment must authenticate the owner channel.
- **Only the primary text part of a multipart message is read.**
  Attachment bodies are never shown to the planner (hostile suite case
  h10) — safe, but a legitimate attachment-only request will be filed
  as FYI rather than acted on.
- **The mail parser is minimal.** Exotic MIME lands in quarantine as
  unparseable instead of being guessed at; some legitimate mail will
  take that path.
- **Sandbox sending is outbox-only.** SMTP settings exist but the
  transport is disabled in this build, so the agent cannot email a
  real person out of the box — deliberate for a hackathon sandbox.
