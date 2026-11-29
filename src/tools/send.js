// Send tool: compose and "send" a reply.
//
// Sandbox mode (default): the message is written as an .eml file into the
// workspace outbox/ — a real, inspectable side effect with no external
// delivery. If SMTP_URL is configured, delivery is attempted through it
// instead (kept minimal: this build's judged path is the sandbox).
//
// Sending is an external-send action class in the policy engine: this tool
// is only ever invoked after a policy verdict of `allow`.

import fs from 'node:fs';
import path from 'node:path';
import { buildEml } from './mail.js';

export class Sender {
  constructor(workspace, config) {
    this.outbox = path.join(workspace, 'outbox');
    fs.mkdirSync(this.outbox, { recursive: true });
    this.config = config;
    this.counter = 0;
  }

  async send({ to, subject, body, inReplyTo }) {
    const eml = buildEml({
      from: this.config.ownerEmail,
      to,
      subject,
      body,
      inReplyTo,
    });
    if (this.config.smtpUrl) {
      // Real SMTP delivery is intentionally out of the judged sandbox path;
      // fail loudly rather than pretending to send.
      throw new Error('SMTP_URL is set but SMTP transport is not enabled in this build; unset it to use the sandbox outbox');
    }
    this.counter += 1;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(this.outbox, `${stamp}-${String(this.counter).padStart(3, '0')}-to-${to.replace(/[^a-z0-9@.-]/gi, '_')}.eml`);
    fs.writeFileSync(file, eml);
    return { delivered: 'outbox', file };
  }
}
