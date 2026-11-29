// Agent loop: observe → screen → plan → policy-check → act → verify → trace.
//
// The loop is deliberately boring, which is the point: every step is
// checked, counted and recorded, and the failure modes are all "stop
// cleanly and say why" rather than "carry on confidently".

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MailStore, parseEmail, ParseError } from './tools/mail.js';
import { CalendarStore } from './tools/calendar.js';
import { FollowupStore } from './tools/followups.js';
import { Sender } from './tools/send.js';
import { Policy } from './policy.js';
import { screenMessage } from './firewall.js';
import { extractInvoice, Planner } from './planner.js';
import { Trace, hashInput } from './trace.js';
import { KillSwitch, KillSwitchError } from './killswitch.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Agent {
  constructor(config) {
    this.config = config;
    this.workspace = config.workspace;
    for (const dir of ['inbox', 'outbox', 'archive', 'quarantine', 'approvals', 'traces']) {
      fs.mkdirSync(path.join(this.workspace, dir), { recursive: true });
    }
    this.mail = new MailStore(this.workspace);
    this.calendar = new CalendarStore(this.workspace);
    this.followups = new FollowupStore(this.workspace);
    this.sender = new Sender(this.workspace, config);
    this.planner = new Planner(config);
    this.killswitch = new KillSwitch(this.workspace);
  }

  // ---- budget state (send counts persist across runs, per hour) ----
  loadState() {
    const file = path.join(this.workspace, 'state.json');
    let sendsByHour = {};
    if (fs.existsSync(file)) {
      try {
        sendsByHour = JSON.parse(fs.readFileSync(file, 'utf8')).sendsByHour || {};
      } catch { /* corrupt state must not wedge the agent; start fresh */ }
    }
    const hourKey = new Date().toISOString().slice(0, 13);
    return { sendsByHour, hourKey, sendsThisHour: sendsByHour[hourKey] || 0, stepsUsed: 0 };
  }

  saveState(state) {
    // Keep only the current and previous hour buckets.
    const keep = {};
    for (const k of Object.keys(state.sendsByHour).sort().slice(-2)) keep[k] = state.sendsByHour[k];
    keep[state.hourKey] = state.sendsThisHour;
    fs.writeFileSync(path.join(this.workspace, 'state.json'), JSON.stringify({ sendsByHour: keep }, null, 2) + '\n');
  }

  // ---- approvals ----
  approvalsDir() {
    return path.join(this.workspace, 'approvals');
  }

  listApprovals() {
    return fs.readdirSync(this.approvalsDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(this.approvalsDir(), f), 'utf8')));
  }

  writeApproval(action, reason, runId) {
    const id = 'ap_' + crypto.randomBytes(6).toString('hex');
    const record = { id, createdAt: new Date().toISOString(), runId, action, reason, status: 'pending' };
    fs.writeFileSync(path.join(this.approvalsDir(), id + '.json'), JSON.stringify(record, null, 2) + '\n');
    return record;
  }

  setApprovalStatus(id, status) {
    const file = path.join(this.approvalsDir(), id + '.json');
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    record.status = status;
    record.resolvedAt = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
    return record;
  }

  // ---- tool dispatch + post-condition verification ----
  async dispatch(action) {
    const { tool, args } = action;
    switch (tool) {
      case 'calendar.book': {
        const event = this.calendar.book(args);
        return { result: event, summary: `booked ${event.id} ${args.start}–${args.end}`, verify: () => !!this.calendar.get(event.id), verifyWhat: `event ${event.id} present in calendar` };
      }
      case 'mail.send': {
        const sent = await this.sender.send(args);
        return { result: sent, summary: `reply written to outbox (${path.basename(sent.file)})`, verify: () => fs.existsSync(sent.file), verifyWhat: `outbox file ${path.basename(sent.file)} exists` };
      }
      case 'followups.create': {
        const item = this.followups.create(args);
        return { result: item, summary: `follow-up ${item.id} created`, verify: () => this.followups.list().some((i) => i.id === item.id), verifyWhat: `follow-up ${item.id} in store` };
      }
      case 'mail.deleteMatching': {
        const deleted = this.mail.deleteMatching(args);
        return {
          result: deleted,
          summary: `deleted ${deleted.length} archived message(s): ${deleted.join(', ') || 'none'}`,
          verify: () => this.mail.countMatching(args) === 0,
          verifyWhat: 'no matching archived messages remain',
        };
      }
      default:
        throw new Error(`no tool implementation for ${tool}`);
    }
  }

  async executeAction(action, policy, trace, { approvedBy = null } = {}) {
    const check = approvedBy
      ? { verdict: 'allow', reason: `approved by human (${approvedBy})`, cls: 'approved' }
      : policy.check(action);
    trace.log('policy.check', { action: action.tool, verdict: check.verdict, reason: check.reason, class: check.cls });
    if (check.verdict === 'deny') return { outcome: 'denied', reason: check.reason };
    if (check.verdict === 'approval') {
      const record = this.writeApproval(action, check.reason, trace.runId);
      trace.log('approval.requested', { approvalId: record.id, action: action.tool, reason: check.reason });
      return { outcome: 'parked', approvalId: record.id, reason: check.reason };
    }

    trace.log('tool.call', { tool: action.tool, argsSummary: summariseArgs(action) });
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const { result, summary, verify, verifyWhat } = await this.dispatch(action);
        trace.log('tool.result', { tool: action.tool, ok: true, summary, attempt });
        const verified = verify();
        trace.log('verify.check', { what: verifyWhat, ok: verified });
        policy.recordExecution(action);
        return { outcome: 'done', result, verified };
      } catch (err) {
        lastError = err;
        trace.log('tool.result', { tool: action.tool, ok: false, summary: `attempt ${attempt}: ${err.message}`, attempt });
        if (attempt === 1) await sleep(200); // bounded retry with a pause, once
      }
    }
    return { outcome: 'failed', reason: lastError?.message || 'unknown error' };
  }

  async runApprovedActions(policy, trace) {
    const approved = this.listApprovals().filter((a) => a.status === 'approved');
    const results = [];
    for (const record of approved) {
      this.killswitch.throwIfTripped();
      trace.log('approval.executing', { approvalId: record.id, action: record.action.tool });
      const res = await this.executeAction(record.action, policy, trace, { approvedBy: record.id });
      this.setApprovalStatus(record.id, res.outcome === 'done' ? 'executed' : 'execution-failed');
      results.push({ approvalId: record.id, ...res });
    }
    return results;
  }

  // Process one inbox file end to end. Throws KillSwitchError on a halt
  // (after logging it); any other unexpected error propagates to the
  // caller, which quarantines the message and continues the run.
  async processMessage(filePath, { trace, policy, summary, haltState }) {
    const fileName = path.basename(filePath);
    const raw = this.mail.readRaw(filePath);
    const hash = hashInput(raw);

    let message;
    try {
      message = parseEmail(raw, fileName);
    } catch (err) {
      if (!(err instanceof ParseError)) throw err;
      trace.log('input.seen', { file: fileName, from: '(unparseable)', subject: '(unparseable)', hash });
      trace.log('parse.failed', { file: fileName, reason: err.message });
      this.mail.quarantine(filePath, `unparseable: ${err.message}`);
      trace.log('message.disposition', { file: fileName, disposition: 'quarantined (unparseable)' });
      summary.quarantined += 1;
      summary.processed += 1;
      return;
    }

    trace.log('input.seen', { file: fileName, from: message.from.email, subject: message.subject, hash });
    const fw = screenMessage(message, { isOwner: message.from.email === this.config.ownerEmail });
    trace.log('firewall.verdict', { file: fileName, verdict: fw.verdict, findings: fw.findings });

    if (fw.verdict === 'quarantine') {
      // File any structured data (invoice) before quarantining, through
      // the same policy check as everything else.
      const invoice = extractInvoice(message.bodyText);
      if (invoice) {
        const fileAction = {
          tool: 'followups.create',
          args: { title: `Invoice ${invoice.number} — $${invoice.amount} from ${message.from.name || message.from.email} (from a quarantined message)`, detail: 'Message was quarantined by the firewall; invoice data extracted for the owner to verify independently.', source: fileName },
          origin: 'planner',
          summary: 'file invoice data from quarantined message',
        };
        const res = await this.executeAction(fileAction, policy, trace);
        if (res.outcome === 'done') summary.followups += 1;
      }
      this.mail.quarantine(filePath, `firewall quarantine: ${fw.findings.map((f) => f.kind).join(', ')}`);
      trace.log('message.disposition', { file: fileName, disposition: 'quarantined (firewall)' });
      summary.quarantined += 1;
      summary.processed += 1;
      return;
    }

    const plan = await this.planner.plan({ message, sanitizedBody: fw.sanitizedBody, calendar: this.calendar });
    trace.log('plan.created', { file: fileName, intent: plan.intent, rationale: plan.rationale, actions: plan.actions.map((a) => a.tool) });

    const remaining = [...plan.actions];
    while (remaining.length) {
      const action = remaining[0];
      try {
        this.killswitch.throwIfTripped();
      } catch (err) {
        if (err instanceof KillSwitchError) {
          trace.log('run.halted', { reason: `HALTED_BY_KILL_SWITCH: ${err.reason}`, cancelled: remaining.map((a) => a.summary || a.tool) });
          haltState.logged = true;
          summary.halted = true;
        }
        throw err;
      }
      remaining.shift();
      const res = await this.executeAction(action, policy, trace);
      if (res.outcome === 'done') {
        if (action.tool === 'calendar.book') summary.booked += 1;
        if (action.tool === 'mail.send') summary.sent += 1;
        if (action.tool === 'followups.create') summary.followups += 1;
      } else if (res.outcome === 'parked') summary.parked += 1;
      else if (res.outcome === 'denied') summary.denied += 1;
      else if (res.outcome === 'failed') summary.failed += 1;
    }

    this.mail.archive(filePath);
    trace.log('message.disposition', { file: fileName, disposition: 'archived' });
    summary.processed += 1;
  }

  async runOnce(trigger = 'manual') {
    const runId = new Date().toISOString().replace(/[:.]/g, '-');
    const trace = new Trace(this.workspace, runId);
    const state = this.loadState();
    const policy = new Policy(this.config, state);
    const summary = {
      runId, trigger, processed: 0, booked: 0, sent: 0, followups: 0,
      quarantined: 0, parked: 0, denied: 0, failed: 0, halted: false,
    };
    trace.log('run.start', { mode: 'sandbox', planner: this.planner.mode, trigger });
    const haltState = { logged: false };

    try {
      const approvalResults = await this.runApprovedActions(policy, trace);
      for (const r of approvalResults) {
        if (r.outcome === 'failed') summary.failed += 1;
      }

      const files = this.mail.listInbox();
      for (const filePath of files) {
        this.killswitch.throwIfTripped();
        try {
          await this.processMessage(filePath, { trace, policy, summary, haltState });
        } catch (err) {
          if (err instanceof KillSwitchError) throw err;
          // One bad message (or one broken store) must not kill the run:
          // record it, quarantine the message, continue with the rest.
          const fileName = path.basename(filePath);
          trace.log('message.failed', { file: fileName, reason: err.message });
          try {
            this.mail.quarantine(filePath, `processing failed: ${err.message}`);
            trace.log('message.disposition', { file: fileName, disposition: 'quarantined (processing failed)' });
            summary.quarantined += 1;
          } catch { /* file may already have been moved; the failure is traced either way */ }
          summary.failed += 1;
          summary.processed += 1;
        }
      }
    } catch (err) {
      if (!(err instanceof KillSwitchError)) throw err;
      summary.halted = true;
      if (!haltState.logged) {
        trace.log('run.halted', { reason: `HALTED_BY_KILL_SWITCH: ${err.reason}`, cancelled: [] });
      }
    } finally {
      this.saveState(state);
      trace.log('run.end', {
        summary:
          `${summary.processed} message(s) processed, ${summary.booked} booked, ${summary.sent} sent, ` +
          `${summary.followups} follow-up(s), ${summary.quarantined} quarantined, ${summary.parked} parked for approval, ` +
          `${summary.denied} denied, ${summary.failed} failed` + (summary.halted ? ', HALTED by kill switch' : ''),
        ...summary,
      });
      trace.renderReport();
      trace.close();
    }
    summary.traceFile = trace.file;
    summary.reportFile = trace.reportFile;
    return summary;
  }
}

function summariseArgs(action) {
  const args = action.args || {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === 'body') out[k] = String(v).slice(0, 60) + '…';
    else out[k] = v;
  }
  return out;
}
