// Kill switch: three independent triggers, one checked flag.
//
//  1. A STOP file appearing in the workspace (touched by a human, a script,
//     or the dashboard's stop button).
//  2. SIGINT / SIGTERM to the process.
//  3. A programmatic trip() call (dashboard POST /api/stop).
//
// The agent loop calls throwIfTripped() before every tool call and between
// messages; long operations receive a shouldStop() callback. When tripped,
// the loop aborts immediately: the currently-planned-but-unexecuted actions
// are recorded as cancelled in the trace, no tool call is left half-finished
// (tool calls are single filesystem operations), and the run ends with the
// marker HALTED_BY_KILL_SWITCH.

import fs from 'node:fs';
import path from 'node:path';

export class KillSwitchError extends Error {
  constructor(reason) {
    super(`Kill switch tripped: ${reason}`);
    this.name = 'KillSwitchError';
    this.reason = reason;
  }
}

export class KillSwitch {
  constructor(workspace) {
    this.workspace = workspace;
    this.stopFile = path.join(workspace, 'STOP');
    this.tripped = null; // reason string once tripped
    this._onSignal = (signal) => this.trip(`signal ${signal}`);
    process.on('SIGINT', this._onSignal);
    process.on('SIGTERM', this._onSignal);
  }

  trip(reason) {
    if (!this.tripped) this.tripped = reason;
  }

  isTripped() {
    if (this.tripped) return this.tripped;
    try {
      if (fs.existsSync(this.stopFile)) {
        this.tripped = 'STOP file present in workspace';
      }
    } catch {
      /* a racing unlink must never crash the check itself */
    }
    return this.tripped;
  }

  throwIfTripped() {
    const reason = this.isTripped();
    if (reason) throw new KillSwitchError(reason);
  }

  // Clear a stale STOP file at startup (an explicit human act via CLI flag or
  // the dashboard; the agent never clears it silently mid-run).
  clearStopFile() {
    try {
      fs.unlinkSync(this.stopFile);
    } catch {
      /* not present — fine */
    }
    this.tripped = null;
  }

  dispose() {
    process.off('SIGINT', this._onSignal);
    process.off('SIGTERM', this._onSignal);
  }
}
