// Configuration: read from process env (loaded from .env by index.js) with
// sandbox-safe defaults for every value. Secrets are only ever read here and
// are never passed to the trace or the planner (see SAFETY.md §2).

import path from 'node:path';

function intOr(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function listOr(value, fallback) {
  if (!value) return fallback;
  const items = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return items.length ? items : fallback;
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  return {
    workspace: env.NS_WORKSPACE
      ? path.resolve(cwd, env.NS_WORKSPACE)
      : path.join(cwd, 'sandbox'),
    ownerEmail: (env.OWNER_EMAIL || 'owner@example.com').toLowerCase(),
    // The fixture contacts are allowlisted by default so the sandbox demo can
    // send replies unattended; a real deployment sets its own list.
    sendAllowlist: listOr(env.SEND_ALLOWLIST, [
      'owner@example.com',
      '@northwind.example',
      '@globex.example',
    ]),
    maxStepsPerRun: intOr(env.MAX_STEPS_PER_RUN, 200),
    maxSendsPerHour: intOr(env.MAX_SENDS_PER_HOUR, 20),
    destructiveMode: env.DESTRUCTIVE_MODE === 'deny' ? 'deny' : 'approval',
    dashboardPort: intOr(env.DASHBOARD_PORT, 4317),
    llm: env.LLM_API_KEY
      ? {
          apiKey: env.LLM_API_KEY,
          baseUrl: env.LLM_BASE_URL || 'https://api.openai.com/v1',
          model: env.LLM_MODEL || 'gpt-4o-mini',
        }
      : null,
    smtpUrl: env.SMTP_URL || null,
  };
}

// Is a recipient covered by the send allowlist? Entries are full addresses
// ("a@b.c") or domain entries ("@b.c").
export function recipientAllowed(allowlist, email) {
  const e = String(email || '').toLowerCase();
  return allowlist.some((entry) =>
    entry.startsWith('@') ? e.endsWith(entry) : e === entry,
  );
}
