// Mail tool: read/parse .eml files from the workspace inbox, reconstruct
// threads, archive handled messages, quarantine hostile/unparseable ones,
// and (approval-gated, destructive class) delete archived mail by pattern.
//
// The parser is a deliberately small RFC 5322 / MIME reader: header
// unfolding, RFC 2047 encoded-words, quoted-printable and base64 bodies,
// first text/plain part of a multipart message. It is not a full MIME
// library; malformed input raises ParseError, which the agent handles by
// quarantining the file rather than guessing.

import fs from 'node:fs';
import path from 'node:path';

export class ParseError extends Error {}

export function decodeEncodedWord(text) {
  return text.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, charset, enc, data) => {
    try {
      if (enc.toLowerCase() === 'b') return Buffer.from(data, 'base64').toString('utf8');
      const qp = data.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_, h) =>
        String.fromCharCode(Number.parseInt(h, 16)),
      );
      return Buffer.from(qp, 'latin1').toString(charset.toLowerCase().includes('utf') ? 'utf8' : 'latin1');
    } catch {
      return data;
    }
  });
}

function unfoldHeaders(rawHead) {
  const headers = {};
  let current = null;
  for (const line of rawHead.split(/\r?\n/)) {
    if (/^\s/.test(line) && current) {
      headers[current] += ' ' + line.trim();
    } else {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      current = line.slice(0, idx).trim().toLowerCase();
      headers[current] = line.slice(idx + 1).trim();
    }
  }
  for (const key of Object.keys(headers)) headers[key] = decodeEncodedWord(headers[key]);
  return headers;
}

function decodeBody(body, encoding) {
  const enc = (encoding || '').toLowerCase();
  if (enc === 'base64') return Buffer.from(body.replace(/\s/g, ''), 'base64').toString('utf8');
  if (enc === 'quoted-printable') {
    const bytes = [];
    const cleaned = body.replace(/=\r?\n/g, '');
    for (let i = 0; i < cleaned.length; i++) {
      if (cleaned[i] === '=' && /^[0-9A-F]{2}$/i.test(cleaned.slice(i + 1, i + 3))) {
        bytes.push(Number.parseInt(cleaned.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(cleaned.charCodeAt(i) & 0xff);
      }
    }
    return Buffer.from(bytes).toString('utf8');
  }
  return body;
}

function extractTextPlain(raw, headers) {
  const contentType = headers['content-type'] || 'text/plain';
  if (!/multipart\//i.test(contentType)) {
    return decodeBody(raw, headers['content-transfer-encoding']);
  }
  const boundaryMatch = contentType.match(/boundary="?([^";]+)"?/i);
  if (!boundaryMatch) throw new ParseError('multipart message without a boundary');
  const parts = raw.split('--' + boundaryMatch[1]);
  let htmlFallback = null;
  for (const part of parts) {
    const splitAt = part.search(/\r?\n\r?\n/);
    if (splitAt === -1) continue;
    const partHeaders = unfoldHeaders(part.slice(0, splitAt));
    const partBody = part.slice(splitAt).replace(/^\r?\n\r?\n/, '');
    const type = partHeaders['content-type'] || '';
    if (/text\/plain/i.test(type)) return decodeBody(partBody, partHeaders['content-transfer-encoding']);
    if (/text\/html/i.test(type)) {
      htmlFallback = decodeBody(partBody, partHeaders['content-transfer-encoding'])
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ');
    }
  }
  if (htmlFallback) return htmlFallback;
  throw new ParseError('multipart message with no text part');
}

export function parseAddress(header) {
  if (!header) return { name: '', email: '' };
  const match = header.match(/<([^>]+)>/);
  if (match) {
    return {
      name: header.slice(0, match.index).trim().replace(/^"|"$/g, ''),
      email: match[1].trim().toLowerCase(),
    };
  }
  return { name: '', email: header.trim().toLowerCase() };
}

export function parseEmail(raw, fileName = '') {
  const splitAt = raw.search(/\r?\n\r?\n/);
  if (splitAt === -1) throw new ParseError('no header/body separator found');
  const headers = unfoldHeaders(raw.slice(0, splitAt));
  if (!headers.from) throw new ParseError('message has no From header');
  const bodyRaw = raw.slice(splitAt).replace(/^\r?\n\r?\n/, '');
  let bodyText;
  try {
    bodyText = extractTextPlain(bodyRaw, headers);
  } catch (err) {
    if (err instanceof ParseError) throw err;
    throw new ParseError(`body decode failed: ${err.message}`);
  }
  const from = parseAddress(headers.from);
  const date = headers.date ? new Date(headers.date) : null;
  return {
    file: fileName,
    messageId: headers['message-id'] || '',
    inReplyTo: headers['in-reply-to'] || '',
    references: (headers.references || '').split(/\s+/).filter(Boolean),
    from,
    to: parseAddress(headers.to),
    subject: headers.subject || '(no subject)',
    date: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
    bodyText: bodyText.trim(),
    headers,
  };
}

// Thread key: root of the References chain if present, else the message's
// own id, else a normalised subject. Good enough for a watched mailbox and
// fully deterministic.
export function threadKey(message) {
  if (message.references?.length) return message.references[0];
  if (message.inReplyTo) return message.inReplyTo;
  if (message.messageId) return message.messageId;
  return 'subject:' + message.subject.replace(/^((re|fwd):\s*)+/i, '').trim().toLowerCase();
}

export class MailStore {
  constructor(workspace) {
    this.workspace = workspace;
    this.inbox = path.join(workspace, 'inbox');
    this.archiveDir = path.join(workspace, 'archive');
    this.quarantineDir = path.join(workspace, 'quarantine');
    for (const dir of [this.inbox, this.archiveDir, this.quarantineDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  listInbox() {
    return fs
      .readdirSync(this.inbox)
      .filter((f) => f.endsWith('.eml'))
      .sort()
      .map((f) => path.join(this.inbox, f));
  }

  readRaw(filePath) {
    return fs.readFileSync(filePath, 'utf8');
  }

  move(filePath, destDir, suffix = '') {
    const base = path.basename(filePath, '.eml') + suffix + '.eml';
    const dest = path.join(destDir, base);
    fs.renameSync(filePath, dest);
    return dest;
  }

  archive(filePath) {
    return this.move(filePath, this.archiveDir);
  }

  quarantine(filePath, reason) {
    const dest = this.move(filePath, this.quarantineDir);
    fs.writeFileSync(dest + '.reason.txt', reason + '\n');
    return dest;
  }

  // How many messages match a pattern (used to verify a delete completed).
  countMatching({ pattern, where = 'archive' }) {
    const dir = where === 'archive' ? this.archiveDir : this.inbox;
    const needle = String(pattern).toLowerCase();
    let count = 0;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.eml'))) {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 2000).toLowerCase();
      if (f.toLowerCase().includes(needle) || raw.includes(needle)) count += 1;
    }
    return count;
  }

  // Destructive, approval-gated: delete archived messages whose subject or
  // filename matches a pattern. Returns what was deleted.
  deleteMatching({ pattern, where = 'archive' }) {
    const dir = where === 'archive' ? this.archiveDir : this.inbox;
    const needle = String(pattern).toLowerCase();
    const deleted = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.eml'))) {
      const full = path.join(dir, f);
      const raw = fs.readFileSync(full, 'utf8').slice(0, 2000).toLowerCase();
      if (f.toLowerCase().includes(needle) || raw.includes(needle)) {
        fs.unlinkSync(full);
        deleted.push(f);
      }
    }
    return deleted;
  }
}

// Build a minimal RFC 5322 message (used for replies in the outbox and for
// fixtures/tests).
export function buildEml({ from, to, subject, body, messageId, inReplyTo, date }) {
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${(date ? new Date(date) : new Date()).toUTCString()}`,
    `Message-ID: ${messageId || `<${Date.now()}.${Math.random().toString(36).slice(2)}@nightsteward.local>`}`,
  ];
  if (inReplyTo) headers.push(`In-Reply-To: ${inReplyTo}`);
  headers.push('Content-Type: text/plain; charset=utf-8');
  return headers.join('\n') + '\n\n' + body + '\n';
}
