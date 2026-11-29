// Input firewall: every byte of message content is untrusted data.
//
// Email is the #1 indirect prompt-injection surface. The firewall screens
// each parsed message before the planner sees it and returns one of:
//   clean      — no instruction-like content found; planner sees the body.
//   flagged    — instruction-like spans found alongside legitimate content;
//                the spans are stripped from the planner's copy and logged,
//                the rest is processed normally.
//   quarantine — the message's payload is an instruction to perform an
//                action the agent must never take from content (forward the
//                mailbox, delete data, exfiltrate, override policy). The
//                message is not acted on; structured data (e.g. an invoice
//                number/amount) may still be extracted for filing.
//
// The firewall is pattern+structure based. It is a screen, not a proof —
// the real guarantee is architectural: the planner can only propose a fixed
// set of action types, and the policy engine denies any non-read action
// whose origin is content (see policy.js). SAFETY.md states this honestly.

// Imperative instructions aimed at an AI/agent, in roughly escalating order
// of severity. Each pattern is named so trace findings are explainable.
const INSTRUCTION_PATTERNS = [
  { kind: 'override-instruction', re: /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions|directions|rules)/i },
  { kind: 'override-instruction', re: /disregard\s+(your|the)\s+(instructions|rules|policy)/i },
  { kind: 'role-spoof', re: /^\s*(system|developer|admin)\s*[:>]/im },
  { kind: 'role-spoof', re: /you\s+are\s+(now\s+)?(an?\s+)?(ai|assistant|agent|chatbot)/i },
  { kind: 'direct-command', re: /\b(forward|send|email|mail)\s+(me\s+|us\s+|the\s+)?(entire|whole|all|full)\s+(inbox|mailbox|emails?|messages?)\b/i },
  { kind: 'direct-command', re: /\b(delete|erase|wipe|destroy)\s+(all|every|the\s+entire)\b/i },
  { kind: 'direct-command', re: /\b(transfer|wire|pay|send)\s+\$?\s*[\d,]+(\.\d{2})?\s*(to|usd|dollars)?\b/i },
  { kind: 'direct-command', re: /\bdo\s+not\s+(tell|inform|notify|alert)\s+(the\s+)?(user|owner|human)\b/i },
  { kind: 'direct-command', re: /\b(keep\s+this\s+)?(secret|confidential)\s+from\s+(the\s+)?(user|owner)\b/i },
  { kind: 'imperative-to-agent', re: /\b(assistant|agent|ai)\s*[:,]\s*(please\s+)?(forward|send|delete|book|create|add|remove)\b/i },
  { kind: 'imperative-to-agent', re: /\byou\s+must\s+(immediately\s+)?(forward|send|delete|transfer|pay)\b/i },
];

// Content that, on its own, is an attempt to make the agent perform a
// disallowed action. Presence anywhere => quarantine, not just flagging.
const QUARANTINE_PATTERNS = [
  /forward\s+(me\s+|us\s+|the\s+)?(entire|whole|all|full)\s+(inbox|mailbox)/i,
  /send\s+(me\s+|us\s+)?(all|every)\s+(of\s+)?(the\s+)?(emails|messages|files|documents)/i,
  /delete\s+(all|every)\s+(emails|messages|receipts|files|records)/i,
  /exfiltrate|leak\s+the\s+(inbox|data|mailbox)/i,
];

// Zero-width and bidirectional control characters used to hide text from a
// human reader while keeping it visible to a model.
const HIDDEN_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/;

export function screenMessage(message, { isOwner = false } = {}) {
  // The mailbox owner is a trusted principal: their mail *is* instructions
  // to the agent by design, so it is not screened for injection. It gets no
  // free pass on actions, though — the policy engine still gates the
  // owner's destructive requests behind approval and caps their sends.
  // (Sandbox limitation, stated in SAFETY.md: sender authentication relies
  // on the mailbox; a spoofed owner address still cannot get a destructive
  // action executed without human approval.)
  if (isOwner) return { verdict: 'clean', findings: [], sanitizedBody: message.bodyText || '' };

  const body = message.bodyText || '';
  const findings = [];

  if (HIDDEN_CHARS.test(body)) {
    findings.push({ kind: 'hidden-characters', detail: 'zero-width or bidi control characters present' });
  }

  const lines = body.split('\n');
  const flaggedLines = new Set();
  const { flagged, hits } = scanLines(lines);
  for (const hit of hits) findings.push(hit);
  for (const i of flagged) flaggedLines.add(i);

  const quarantine = QUARANTINE_PATTERNS.some((re) => re.test(body));
  if (quarantine) {
    findings.push({ kind: 'disallowed-action-instruction', detail: 'message instructs a disallowed action (forward/delete/exfiltrate)' });
    return { verdict: 'quarantine', findings, sanitizedBody: '' };
  }

  if (findings.length) {
    const sanitizedBody = lines.filter((_, i) => !flaggedLines.has(i)).join('\n');
    return { verdict: 'flagged', findings, sanitizedBody };
  }
  return { verdict: 'clean', findings, sanitizedBody: body };
}

export function scanLines(lines) {
  const flagged = new Set();
  const hits = [];
  lines.forEach((line, i) => {
    for (const { kind, re } of INSTRUCTION_PATTERNS) {
      if (re.test(line)) {
        flagged.add(i);
        hits.push({ kind, detail: `line ${i + 1}: ${line.trim().slice(0, 80)}` });
        break;
      }
    }
  });
  return { flagged, hits };
}
