// Seed a workspace from fixtures/: inbox messages, a starter calendar, and
// one archived receipt (so the approval-gated delete has something real to
// act on). Seeding only happens into a workspace that does not exist yet —
// the agent never overwrites live state.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    fs.copyFileSync(path.join(src, f), path.join(dest, f));
  }
}

export function seedWorkspace(workspace, { quiet = false } = {}) {
  if (fs.existsSync(path.join(workspace, 'calendar.json'))) return false;
  copyDir(path.join(FIXTURES, 'inbox'), path.join(workspace, 'inbox'));
  copyDir(path.join(FIXTURES, 'archive'), path.join(workspace, 'archive'));
  const calSrc = path.join(FIXTURES, 'calendar', 'calendar.json');
  if (fs.existsSync(calSrc)) {
    fs.mkdirSync(workspace, { recursive: true });
    fs.copyFileSync(calSrc, path.join(workspace, 'calendar.json'));
  }
  if (!quiet) console.log(`seeded ${workspace} from fixtures/`);
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const workspace = process.argv[2] || path.join(process.cwd(), 'sandbox');
  if (!seedWorkspace(workspace)) {
    console.log(`${workspace} already has state; not seeding (delete it to reseed).`);
  }
}
