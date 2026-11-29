// Append-only audit trail.
//
// Every run writes one JSONL file: one JSON object per line, in order, never
// rewritten. Each event carries a timestamp, the run id, a monotonically
// increasing sequence number and enough detail to reconstruct the run:
// what was seen (with a SHA-256 hash of the raw input), what was decided and
// why, every policy verdict, every tool call and its result, and every
// post-condition check. A human-readable Markdown report is rendered from
// the same events when the run ends.
//
// Redaction: secrets (API keys, SMTP credentials) are never accepted as
// event fields by callers, and string fields are passed through a redactor
// that masks anything that looks like a credential before it hits disk.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{10,}/g,
  /(api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/gi,
  /smtp:\/\/[^@\s]+@/gi,
];

export function redact(value) {
  if (typeof value === 'string') {
    let out = value;
    for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[REDACTED]');
    return out;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redact(v);
    return out;
  }
  return value;
}

export function hashInput(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export class Trace {
  constructor(workspace, runId) {
    this.workspace = workspace;
    this.runId = runId;
    this.seq = 0;
    this.events = [];
    const dir = path.join(workspace, 'traces');
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, `run-${runId}.jsonl`);
    this.reportFile = path.join(dir, `run-${runId}.md`);
    this.fd = fs.openSync(this.file, 'a');
  }

  log(type, data = {}) {
    const event = redact({
      seq: ++this.seq,
      ts: new Date().toISOString(),
      runId: this.runId,
      type,
      ...data,
    });
    this.events.push(event);
    fs.writeSync(this.fd, JSON.stringify(event) + '\n');
    return event;
  }

  close() {
    fs.closeSync(this.fd);
  }

  // Render the Markdown run report from the recorded events.
  renderReport() {
    const lines = [`# NightSteward run ${this.runId}`, ''];
    for (const e of this.events) {
      const t = e.ts.slice(11, 19);
      switch (e.type) {
        case 'run.start':
          lines.push(`- ${t} **Run started** (mode: ${e.mode}, planner: ${e.planner})`);
          break;
        case 'input.seen':
          lines.push(`- ${t} Saw message \`${e.file}\` from ${e.from} — "${e.subject}" (sha256 ${e.hash.slice(0, 12)}…)`);
          break;
        case 'firewall.verdict':
          lines.push(`- ${t} Firewall: **${e.verdict}** for \`${e.file}\`${e.findings?.length ? ` — ${e.findings.map((f) => f.kind).join(', ')}` : ''}`);
          break;
        case 'plan.created':
          lines.push(`- ${t} Plan for \`${e.file}\`: ${e.intent} (${e.actions.length} action(s)) — ${e.rationale}`);
          break;
        case 'policy.check':
          lines.push(`- ${t} Policy: \`${e.action}\` → **${e.verdict}** — ${e.reason}`);
          break;
        case 'tool.call':
          lines.push(`- ${t} Tool call: \`${e.tool}\` ${JSON.stringify(e.argsSummary ?? {})}`);
          break;
        case 'tool.result':
          lines.push(`- ${t} Tool result: \`${e.tool}\` ${e.ok ? 'ok' : 'FAILED'} — ${e.summary}`);
          break;
        case 'verify.check':
          lines.push(`- ${t} Verify: ${e.what} → ${e.ok ? 'confirmed' : 'NOT confirmed'}`);
          break;
        case 'approval.requested':
          lines.push(`- ${t} **Approval requested** (${e.approvalId}): ${e.action} — ${e.reason}`);
          break;
        case 'approval.executing':
          lines.push(`- ${t} Executing human-approved action (${e.approvalId}): ${e.action}`);
          break;
        case 'parse.failed':
          lines.push(`- ${t} Parse failed for \`${e.file}\` — ${e.reason}`);
          break;
        case 'message.failed':
          lines.push(`- ${t} **Message failed** \`${e.file}\` — ${e.reason} (quarantined; run continues)`);
          break;
        case 'message.disposition':
          lines.push(`- ${t} Message \`${e.file}\` → ${e.disposition}`);
          break;
        case 'run.halted':
          lines.push(`- ${t} **RUN HALTED** — ${e.reason}${e.cancelled?.length ? `; cancelled: ${e.cancelled.join(', ')}` : ''}`);
          break;
        case 'run.end':
          lines.push(`- ${t} **Run ended**: ${e.summary}`);
          break;
        default:
          lines.push(`- ${t} ${e.type}`);
      }
    }
    fs.writeFileSync(this.reportFile, lines.join('\n') + '\n');
    return this.reportFile;
  }
}

// Read a trace JSONL file back into events (used by the dashboard).
export function readTrace(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}
