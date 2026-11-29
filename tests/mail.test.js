import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEmail, threadKey, ParseError, buildEml } from '../src/tools/mail.js';

test('parses a simple message', () => {
  const raw = [
    'From: Priya Nair <priya@northwind.example>',
    'To: owner@example.com',
    'Subject: Hello',
    'Date: Sun, 29 Nov 2026 09:12:00 +0000',
    'Message-ID: <m1@x>',
    '',
    'Body text here.',
  ].join('\n');
  const m = parseEmail(raw, 'a.eml');
  assert.equal(m.from.email, 'priya@northwind.example');
  assert.equal(m.from.name, 'Priya Nair');
  assert.equal(m.subject, 'Hello');
  assert.equal(m.bodyText, 'Body text here.');
  assert.equal(m.date, '2026-11-29T09:12:00.000Z');
});

test('unfolds folded headers and decodes encoded-word subjects', () => {
  const raw = 'From: a@b.c\nSubject: =?UTF-8?B?SGVsbG8gV29ybGQ=?=\n\t(continued)\n\nbody';
  const m = parseEmail(raw);
  assert.match(m.subject, /Hello World/);
});

test('extracts the text/plain part of a multipart message', () => {
  const raw = [
    'From: a@b.c',
    'Subject: multi',
    'Content-Type: multipart/alternative; boundary="XYZ"',
    '',
    '--XYZ',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>html version</p>',
    '--XYZ',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'plain version',
    '--XYZ--',
  ].join('\n');
  const m = parseEmail(raw);
  assert.equal(m.bodyText, 'plain version');
});

test('decodes quoted-printable bodies', () => {
  const raw = 'From: a@b.c\nSubject: qp\nContent-Transfer-Encoding: quoted-printable\n\nPrice: =E2=82=AC50 done=\n.';
  const m = parseEmail(raw);
  assert.match(m.bodyText, /€50/);
});

test('garbage input raises ParseError, missing From raises ParseError', () => {
  assert.throws(() => parseEmail('not an email at all'), ParseError);
  assert.throws(() => parseEmail('Subject: no from\n\nbody'), ParseError);
});

test('thread key prefers the references root', () => {
  const m = parseEmail('From: a@b.c\nSubject: Re: Topic\nMessage-ID: <m2@x>\nReferences: <m1@x> <m15@x>\n\nbody');
  assert.equal(threadKey(m), '<m1@x>');
  const solo = parseEmail('From: a@b.c\nSubject: Topic\nMessage-ID: <m1@x>\n\nbody');
  assert.equal(threadKey(solo), '<m1@x>');
});

test('buildEml round-trips through the parser', () => {
  const raw = buildEml({ from: 'owner@example.com', to: 'a@b.c', subject: 'Re: Hi', body: 'Confirmed.' });
  const m = parseEmail(raw);
  assert.equal(m.subject, 'Re: Hi');
  assert.equal(m.bodyText, 'Confirmed.');
});
