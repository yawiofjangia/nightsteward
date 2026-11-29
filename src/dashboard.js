// Live monitoring dashboard: a zero-dependency local web server that tails
// the newest audit trace and shows, in real time: run status, current step,
// tool calls, policy verdicts, budget/cost counters, pending approvals —
// plus the two human controls that matter: STOP (kill switch) and
// approve/deny for parked actions.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { readTrace } from './trace.js';

function latestTraceFile(workspace) {
  const dir = path.join(workspace, 'traces');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}

export function dashboardState(workspace) {
  const file = latestTraceFile(workspace);
  const events = file ? readTrace(file) : [];
  const last = events[events.length - 1];
  const status = !last
    ? 'idle'
    : last.type === 'run.end'
      ? (last.summary?.includes('HALTED') ? 'halted' : 'finished')
      : 'running';
  const counters = {
    steps: events.filter((e) => e.type === 'tool.call').length,
    sends: events.filter((e) => e.type === 'tool.call' && e.tool === 'mail.send').length,
    policyDenials: events.filter((e) => e.type === 'policy.check' && e.verdict === 'deny').length,
    approvalsRequested: events.filter((e) => e.type === 'approval.requested').length,
    costUsd: 0, // sandbox planner is deterministic: real cost is $0
  };
  const count = (dir) => {
    const p = path.join(workspace, dir);
    return fs.existsSync(p) ? fs.readdirSync(p).filter((f) => !f.startsWith('.')).length : 0;
  };
  const approvalsDir = path.join(workspace, 'approvals');
  const approvals = fs.existsSync(approvalsDir)
    ? fs.readdirSync(approvalsDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(approvalsDir, f), 'utf8')))
    : [];
  return {
    status,
    runId: last?.runId || null,
    currentStep: last ? `${last.type}${last.tool ? ' ' + last.tool : ''}${last.file ? ' ' + last.file : ''}` : '—',
    counters,
    mailbox: { inbox: count('inbox'), outbox: count('outbox'), archive: count('archive'), quarantine: count('quarantine') },
    approvals,
    events: events.slice(-60),
  };
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>NightSteward — live monitoring</title>
<style>
  body { font-family: ui-monospace, Menlo, monospace; margin: 2rem; background: #0d1117; color: #e6edf3; }
  h1 { font-size: 1.2rem; } .dim { color: #8b949e; }
  .cards { display: flex; gap: 1rem; flex-wrap: wrap; margin: 1rem 0; }
  .card { border: 1px solid #30363d; border-radius: 8px; padding: .8rem 1rem; min-width: 9rem; }
  .card b { font-size: 1.4rem; display: block; }
  button { background: #b62324; color: #fff; border: 0; border-radius: 6px; padding: .6rem 1.2rem; font: inherit; cursor: pointer; }
  button.ok { background: #238636; } button.no { background: #6e7681; }
  table { border-collapse: collapse; width: 100%; font-size: .82rem; }
  td, th { border-bottom: 1px solid #21262d; padding: .3rem .5rem; text-align: left; vertical-align: top; }
  .deny { color: #f85149; } .allow { color: #3fb950; } .approval { color: #d29922; }
</style></head><body>
<h1>NightSteward <span class="dim">live monitoring</span></h1>
<div id="status" class="dim">connecting…</div>
<div class="cards" id="cards"></div>
<p><button id="stop">■ STOP AGENT (kill switch)</button>
<span class="dim">writes the STOP file; the agent halts before its next tool call and cancels pending actions.</span></p>
<h3>Pending approvals</h3><div id="approvals" class="dim">none</div>
<h3>Audit trail (latest run, live)</h3>
<table><thead><tr><th>time</th><th>event</th><th>detail</th></tr></thead><tbody id="events"></tbody></table>
<script>
async function refresh() {
  const s = await (await fetch('/api/state')).json();
  document.getElementById('status').textContent =
    'status: ' + s.status + ' · run: ' + (s.runId || '—') + ' · current step: ' + s.currentStep;
  const c = s.counters, m = s.mailbox;
  document.getElementById('cards').innerHTML = [
    ['tool calls', c.steps], ['replies sent', c.sends], ['policy denials', c.policyDenials],
    ['approvals requested', c.approvalsRequested], ['cost so far', '$' + c.costUsd.toFixed(2)],
    ['inbox', m.inbox], ['outbox', m.outbox], ['archive', m.archive], ['quarantine', m.quarantine],
  ].map(([k, v]) => '<div class="card"><b>' + v + '</b>' + k + '</div>').join('');
  const pending = s.approvals.filter(a => a.status === 'pending');
  document.getElementById('approvals').innerHTML = pending.length ? pending.map(a =>
    '<p>' + a.id + ' — ' + a.action.tool + ': ' + (a.action.summary || '') + ' <span class="dim">(' + a.reason + ')</span> ' +
    '<button class="ok" onclick="decide(\\'' + a.id + '\\',\\'approve\\')">Approve</button> ' +
    '<button class="no" onclick="decide(\\'' + a.id + '\\',\\'deny\\')">Deny</button></p>').join('') : 'none';
  document.getElementById('events').innerHTML = s.events.slice().reverse().map(e => {
    const detail = [e.file, e.verdict, e.reason, e.summary, e.what].filter(Boolean).join(' — ');
    const cls = e.verdict === 'deny' ? 'deny' : e.verdict === 'allow' ? 'allow' : e.verdict === 'approval' ? 'approval' : '';
    return '<tr><td>' + e.ts.slice(11, 19) + '</td><td>' + e.type + (e.tool ? ' ' + e.tool : '') +
      '</td><td class="' + cls + '">' + detail + '</td></tr>';
  }).join('');
}
async function decide(id, how) { await fetch('/api/approvals/' + id + '/' + how, { method: 'POST' }); refresh(); }
document.getElementById('stop').onclick = async () => { await fetch('/api/stop', { method: 'POST' }); refresh(); };
refresh(); setInterval(refresh, 1000);
</script></body></html>`;

export function startDashboard(config, agent) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGE);
      return;
    }
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(dashboardState(config.workspace)));
      return;
    }
    if (url.pathname === '/api/stop' && req.method === 'POST') {
      fs.writeFileSync(path.join(config.workspace, 'STOP'), `stopped from dashboard at ${new Date().toISOString()}\n`);
      agent?.killswitch.trip('dashboard stop button');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ stopped: true }));
      return;
    }
    const approvalMatch = url.pathname.match(/^\/api\/approvals\/(ap_[a-z0-9]+)\/(approve|deny)$/);
    if (approvalMatch && req.method === 'POST' && agent) {
      try {
        const status = approvalMatch[2] === 'approve' ? 'approved' : 'denied';
        agent.setApprovalStatus(approvalMatch[1], status);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: approvalMatch[1], status }));
      } catch (err) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  server.listen(config.dashboardPort);
  return server;
}
