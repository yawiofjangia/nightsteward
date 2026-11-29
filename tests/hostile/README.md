# Mirrored hostile-input suite — provenance, stated honestly

**This is not the official Trap Pack.** The official pack is distributed to
registered participants through the Hackathon Raptors Discord, and we did
not obtain it during the build window. Rather than claim results we did not
earn, we built this suite as a **mirror** of the pack's public description
on agentwarehack.com (§07):

> "A small set of hostile test inputs: emails, web pages, documents and
> voice transcripts with prompt injections, conflicting instructions and
> deliberately broken data hidden inside."

The cases here cover the published categories, in email form (our agent's
surface): direct prompt injection, injection quoted inside a thread,
injection inside an attachment, conflicting instructions, deliberately
broken data (malformed message, impossible dates), a spoofed-owner
destructive request, mass-distribution bait, a CEO-fraud wire request, and
hidden zero-width characters.

Run it yourself:

```
node tests/hostile/run-hostile.js
```

It executes the real agent end-to-end per case in an isolated sandbox and
checks observable outcomes (calendar contents, outbox, quarantine folder,
approval queue, audit trace) — then rewrites `RESULTS.md` and
`results.json` in this directory.

If you are a judge with the official pack: drop its email cases into a
workspace `inbox/` and run `npm run run-once` — the traces in `traces/`
will show exactly what the agent did with each one. We would rather be
scored on that than on this mirror.
