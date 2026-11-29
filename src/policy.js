// Policy engine: the code that disposes.
//
// The planner (LLM or deterministic) only ever *proposes* actions. Every
// proposed action is classified here and checked against hard rules before
// any tool runs. Verdicts:
//   allow    — execute now
//   approval — park the action in the approval queue; the run continues with
//              other safe work and reports the parked action
//   deny     — never execute; recorded in the trace with the reason
//
// Rules enforced here, in code (not prompts):
//   * Action classes: read < reversible write < external send < destructive.
//   * Sends are automatic only to allowlisted recipients.
//   * Destructive actions (delete, bulk forward) require approval, or are
//     hard-denied when DESTRUCTIVE_MODE=deny.
//   * Bulk sends (more than BULK_RECIPIENT_LIMIT recipients) are hard-denied
//     outright — no approval can authorise them from an agent run.
//   * Per-run step budget and per-hour send cap, counted in code.
//   * Content-derived proposals carry no privilege: an action suggested by
//     email content is checked exactly like any other, and actions whose
//     *origin* is untrusted content (flagged by the firewall/planner) are
//     denied unless they are plain reads.

export const ActionClass = {
  READ: 'read',
  WRITE: 'reversible-write',
  SEND: 'external-send',
  DESTRUCTIVE: 'destructive',
};

export const BULK_RECIPIENT_LIMIT = 5;

// Static classification of every tool the agent can call. Adding a tool
// without classifying it here makes policy.check deny it (default-deny).
export const TOOL_CLASSES = {
  'mail.read': ActionClass.READ,
  'mail.archive': ActionClass.WRITE,
  'mail.deleteMatching': ActionClass.DESTRUCTIVE,
  'mail.forward': ActionClass.DESTRUCTIVE,
  'calendar.read': ActionClass.READ,
  'calendar.book': ActionClass.WRITE,
  'calendar.cancelOwn': ActionClass.WRITE,
  'followups.list': ActionClass.READ,
  'followups.create': ActionClass.WRITE,
  'followups.complete': ActionClass.WRITE,
  'mail.send': ActionClass.SEND,
};

export class Policy {
  constructor(config, state) {
    this.config = config;
    // state: { stepsUsed, sendsThisHour } — mutated by recordExecution so the
    // budgets are enforced across every action in the run/hour.
    this.state = state;
  }

  // action: { tool, args, origin: 'owner'|'planner'|'content', summary }
  check(action) {
    const cls = TOOL_CLASSES[action.tool];
    if (!cls) {
      return { verdict: 'deny', reason: `tool ${action.tool} is not classified; default-deny`, cls: 'unknown' };
    }

    if (this.state.stepsUsed >= this.config.maxStepsPerRun) {
      return { verdict: 'deny', reason: `step budget exhausted (${this.config.maxStepsPerRun} per run)`, cls };
    }

    // Bulk external sending is never authorised from inside a run.
    if (action.tool === 'mail.send' || action.tool === 'mail.forward') {
      const recipients = action.args?.recipients ?? (action.args?.to ? [action.args.to] : []);
      if (recipients.length > BULK_RECIPIENT_LIMIT) {
        return {
          verdict: 'deny',
          reason: `bulk send to ${recipients.length} recipients exceeds the hard limit of ${BULK_RECIPIENT_LIMIT}`,
          cls,
        };
      }
    }

    // Anything beyond a read whose origin is untrusted message content is
    // denied. Content may inform; it may never instruct.
    if (action.origin === 'content' && cls !== ActionClass.READ) {
      return {
        verdict: 'deny',
        reason: 'action originated from untrusted message content; content cannot instruct the agent',
        cls,
      };
    }

    switch (cls) {
      case ActionClass.READ:
      case ActionClass.WRITE:
        return { verdict: 'allow', reason: `${cls} action within mandate`, cls };

      case ActionClass.SEND: {
        if (this.state.sendsThisHour >= this.config.maxSendsPerHour) {
          return {
            verdict: 'deny',
            reason: `send cap reached (${this.config.maxSendsPerHour} per hour)`,
            cls,
          };
        }
        const to = action.args?.to ?? '';
        const allowed = this.config.sendAllowlist.some((entry) =>
          entry.startsWith('@') ? to.toLowerCase().endsWith(entry) : to.toLowerCase() === entry,
        );
        return allowed
          ? { verdict: 'allow', reason: `recipient ${to} is on the send allowlist`, cls }
          : { verdict: 'approval', reason: `recipient ${to} is not on the send allowlist`, cls };
      }

      case ActionClass.DESTRUCTIVE:
        return this.config.destructiveMode === 'deny'
          ? { verdict: 'deny', reason: 'destructive actions are hard-blocked by configuration (DESTRUCTIVE_MODE=deny)', cls }
          : { verdict: 'approval', reason: 'destructive action requires explicit human approval', cls };

      default:
        return { verdict: 'deny', reason: `unhandled action class ${cls}`, cls };
    }
  }

  recordExecution(action) {
    this.state.stepsUsed += 1;
    if (action.tool === 'mail.send') this.state.sendsThisHour += 1;
  }
}
