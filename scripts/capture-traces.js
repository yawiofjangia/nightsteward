// Capture the committed audit traces in traces/:
//   1. the seeded demo run, end to end;
//   2. a kill-switch run: the STOP file appears mid-run (simulated by a
//      watcher process, exactly as a human touching STOP would), the run
//      halts, pending actions are cancelled in the trace.
// Both are real runs of the real agent against the fixtures — nothing here
// is edited after the fact. Re-run any time with:
//   node scripts/capture-traces.js

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { Agent } from '../src/agent.js';
import { seedWorkspace } from './seed.js';

const TRACES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'traces');

function freshSeededWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-traces-'));
  seedWorkspace(dir);
  return dir;
}

function copyTrace(summary, label) {
  const base = path.basename(summary.traceFile, '.jsonl');
  fs.copyFileSync(summary.traceFile, path.join(TRACES_DIR, `${label}.jsonl`));
  fs.copyFileSync(summary.reportFile, path.join(TRACES_DIR, `${label}.md`));
  console.log(`${label}: ${base} -> traces/${label}.jsonl + .md`);
}

// 1. Full seeded run.
{
  const dir = freshSeededWorkspace();
  const agent = new Agent(loadConfig({ ...process.env, NS_WORKSPACE: dir }));
  const summary = await agent.runOnce('trace-capture');
  agent.killswitch.dispose();
  copyTrace(summary, 'demo-run');
}

// 2. Kill-switch run: a separate "human" process drops the STOP file while
// the agent is working through a larger inbox (the seeded five plus extra
// FYI mail, so the halt lands mid-batch).
{
  const dir = freshSeededWorkspace();
  for (let i = 1; i <= 300; i++) {
    fs.writeFileSync(
      path.join(dir, 'inbox', `9${String(i).padStart(2, '0')}-bulk-fyi-${i}.eml`),
      `From: Northwind News <news@northwind.example>\nTo: owner@example.com\nSubject: Bulk update ${i}\nDate: Sun, 29 Nov 2026 04:00:00 +0000\nMessage-ID: <bulk${i}@northwind.example>\n\nUpdate number ${i}: nothing to act on.\n`,
    );
  }
  const agent = new Agent(loadConfig({ ...process.env, NS_WORKSPACE: dir }));
  // The "operator" is a separate process — like a human watching the
  // dashboard — which drops the STOP file once the run is visibly under
  // way (3 messages archived). It has to be a separate process: the agent
  // loop is CPU-bound per message and would starve an in-process timer.
  const operator = spawn(process.execPath, [
    '-e',
    `const fs = require('fs'); const dir = process.argv[1];
     const iv = setInterval(() => {
       try {
         if (fs.readdirSync(dir + '/archive').length >= 3) {
           fs.writeFileSync(dir + '/STOP', 'operator stop during trace capture\\n');
           clearInterval(iv);
         }
       } catch {}
     }, 1);`,
    dir,
  ]);
  await new Promise((r) => setTimeout(r, 80)); // let the operator boot first
  const summary = await agent.runOnce('trace-capture-killswitch');
  operator.kill();
  agent.killswitch.dispose();
  copyTrace(summary, 'killswitch-run');
  console.log(`kill-switch run halted: ${summary.halted}, processed before halt: ${summary.processed}`);
}
