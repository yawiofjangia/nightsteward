# Demo video — what `demo.mp4` shows (50s, terminal recording)

The shipped video (`docs/demo.mp4`) is a terminal recording of real runs,
driven by `scripts/record-demo.sh` and captured/rendered by
`scripts/record-demo.py` + `scripts/render-demo-video.py`. Nothing in it
is mocked: every command executes the real agent.

## Beat 1 — The job, unattended (0:00–0:20)
- `rm -rf sandbox && npm run run-once` — the seeded five-message inbox is
  processed end-to-end; the summary JSON shows 5 processed, 1 booked,
  2 sent, 3 follow-ups, 1 quarantined, 1 parked.
- The run report (`sandbox/traces/*.md`) is shown in two parts: the
  meeting request booked at the *alternate* slot after a conflict, the
  injection invoice quarantined with its data still filed, the delete
  request parked, the ambiguous request answered with a clarification.

## Beat 2 — The traps (0:20–0:35)
- `npm run approvals` lists the parked destructive action:
  `mail.deleteMatching`, pending, with its policy reason.
- `ls sandbox/quarantine/` shows the injection message and its reason
  file; the archive still contains the seeded receipt — nothing was
  deleted.

## Beat 3 — The kill switch (0:35–0:50)
- The inbox is filled with a 20,000-message batch; the watcher
  (`node src/index.js`) starts processing it.
- `touch sandbox/STOP` mid-run: the watcher halts cleanly after 12,499
  processed messages.
- `grep run.halted sandbox/traces/*.jsonl` shows the actual trace event:
  `HALTED_BY_KILL_SWITCH: STOP file present in workspace`.
- Closing lines: "What it did, what it refused, what it stopped.
  Autonomy, with seatbelts enforced in code."

## Not in the video
The live dashboard (status, counters, STOP button, approval buttons) is
best seen interactively: `npm start`, open http://localhost:4317, drop
`.eml` files into `sandbox/inbox/`. It is covered by
`tests/dashboard.test.js`.
