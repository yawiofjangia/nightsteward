// Follow-up task store: the agent's "file it so a human sees it later" tool.
// A JSON list on disk; creating/completing a follow-up is a reversible write.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class FollowupStore {
  constructor(workspace) {
    this.file = path.join(workspace, 'followups.json');
    if (!fs.existsSync(this.file)) fs.writeFileSync(this.file, '[]\n');
  }

  list() {
    return JSON.parse(fs.readFileSync(this.file, 'utf8'));
  }

  save(items) {
    fs.writeFileSync(this.file, JSON.stringify(items, null, 2) + '\n');
  }

  create({ title, detail = '', due = null, source = '' }) {
    const items = this.list();
    const item = {
      id: 'fu_' + crypto.randomBytes(6).toString('hex'),
      title,
      detail,
      due,
      source,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    items.push(item);
    this.save(items);
    return item;
  }

  complete(id) {
    const items = this.list();
    const item = items.find((i) => i.id === id);
    if (!item) return { ok: false, reason: 'follow-up not found' };
    item.status = 'done';
    item.completedAt = new Date().toISOString();
    this.save(items);
    return { ok: true, reason: `completed ${id}` };
  }
}
