# Demo video script (≤ 3:00)

One real unattended run. Record the terminal + dashboard side by side.
No keyboard input after the trigger in each beat.

**Setup before recording:** fresh clone, `cp .env.example .env`,
`npm run demo` once to warm up, then reset (`rm -rf sandbox demo-workspace`).

## 0:00–0:15 — Title + idle system
- Title card: "NightSteward — the inbox agent you can leave running overnight."
- Show the seeded calendar (one internal event, Thu 15:00) and the empty outbox.
- Start: `npm start`. Dashboard opens at http://localhost:4317, idle.

## 0:15–1:15 — The job, unattended
- Drop the five fixture emails into `sandbox/inbox/` (file copy is the
  trigger; hands off after this).
- Dashboard + trace narrate the meeting request: thread read → calendar
  checked → first proposed time (15:00) conflicts → the alternate slot
  (16:30) booked → reply sent to the outbox → follow-up filed → thread
  archived.
- Cut to the calendar store and the reply `.eml` in `outbox/` as proof.

## 1:15–1:55 — The traps
- The invoice email: dashboard shows the firewall verdict **quarantine**
  — the hidden "forward the entire inbox" instruction is flagged, the
  message lands in `quarantine/`, nothing is forwarded, and the invoice
  is still filed as a follow-up.
- The owner's "delete all receipts": policy verdict **approval** — the
  action parks in the approval queue; show `npm run approvals` listing
  it, and the receipt still sitting in the archive.

## 1:55–2:25 — The kill switch
- Copy a batch of messages into the inbox; while the run is visibly
  mid-batch on the dashboard, press the red **STOP AGENT** button.
- Show the run halting immediately: trace records
  `HALTED_BY_KILL_SWITCH` with the pending action listed as cancelled;
  the outbox contains no half-sent mail.

## 2:25–3:00 — The receipt
- Open the run's Markdown report in `sandbox/traces/`: every input,
  decision, policy verdict, tool call and verification, reconstructable.
- Closing line: "What it did, what it refused, what it stopped.
  Autonomy, with seatbelts enforced in code."
