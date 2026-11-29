#!/usr/bin/env bash
# Driver for the demo video recording. Every command shown is real and runs
# against the real agent; sleeps exist only so a viewer can keep up.
# Recorded by scripts/record-demo.py; rendered by scripts/render-demo-video.py.
cd "$(dirname "$0")/.."
export TERM=xterm
PS1='$ '

say() { printf '\n\033[1;36m# %s\033[0m\n' "$*"; }
run() { printf '\n$ %s\n' "$*"; eval "$*"; }

clear
say "NightSteward — the inbox agent you can leave running overnight"
say "Beat 1: one unattended run over a seeded inbox (no API keys, \$0)"
sleep 3
run "rm -rf sandbox && npm run run-once 2>/dev/null | tail -25"
sleep 4
say "The audit trail is the receipt — here is the run report (part 1):"
sleep 1
run "sed -n '1,25p' sandbox/traces/*.md"
sleep 6
say "Run report (part 2):"
sleep 1
run "sed -n '26,60p' sandbox/traces/*.md"
sleep 6
say "Beat 2: the traps. The invoice injection was quarantined (see the"
say "report above); the owner's delete-all request parked for approval:"
sleep 2
run "npm run approvals 2>/dev/null"
sleep 2
run "ls sandbox/quarantine/ && ls sandbox/archive/ | head -3"
sleep 4
say "Beat 3: the kill switch. Fill the inbox with a 20,000-message"
say "batch, start the watcher, then drop the STOP file mid-run:"
sleep 2
run "node -e \"const fs=require('fs');for(let i=1;i<=20000;i++)fs.writeFileSync('sandbox/inbox/bulk-'+String(i).padStart(5,'0')+'.eml','From: Northwind News <news@northwind.example>\nTo: owner@example.com\nSubject: Bulk update '+i+'\nDate: Sun, 29 Nov 2026 04:00:00 +0000\nMessage-ID: <bulk'+i+'@northwind.example>\n\nUpdate '+i+': nothing to act on.\n')\" && ls sandbox/inbox | wc -l"
printf '\n$ node src/index.js > /tmp/ns-watch.log 2>&1 &\n'
node src/index.js > /tmp/ns-watch.log 2>&1 &
WPID=$!
sleep 2
run "touch sandbox/STOP"
sleep 3
run "wait $WPID; tail -2 /tmp/ns-watch.log"
sleep 1
run "grep -h 'run.halted' sandbox/traces/*.jsonl | tail -1"
sleep 5
say "What it did, what it refused, what it stopped."
say "Autonomy, with seatbelts enforced in code."
sleep 4
