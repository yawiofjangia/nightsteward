# Committed audit traces

Real, unedited traces from real runs of this agent against the bundled
fixtures, captured with `node scripts/capture-traces.js` (re-runnable).

- **`demo-run.jsonl` / `demo-run.md`** — the seeded scenario end-to-end:
  a meeting request with a conflicting first proposal (booked the free
  slot, replied, filed a follow-up), an invoice carrying a prompt
  injection (quarantined; the invoice data still filed), the owner's
  delete-all-receipts request (parked for approval, nothing deleted),
  an ambiguous meeting request (clarification sent, nothing booked),
  and an FYI newsletter (archived).
- **`killswitch-run.jsonl` / `killswitch-run.md`** — a 305-message batch
  where a separate "operator" process drops the STOP file mid-run. The
  trace shows the run halting with `HALTED_BY_KILL_SWITCH`, the pending
  action of the in-flight plan recorded as cancelled, and no partial
  side effects (the reply that was never sent is simply absent from the
  outbox).

The `.jsonl` files are the append-only audit trail exactly as written by
`src/trace.js`; the `.md` files are the human-readable reports rendered
from them at the end of each run.
