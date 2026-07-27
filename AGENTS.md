# AGENTS.md — Kyberis Agent OS

Shared platform code for Warren (trefolio), Clara (etracker), Will (notetaker),
Renata (curriculumsupport) and Roxana (operationalAI). Read
[`README.md`](README.md) first — it documents every exported interface.

## What belongs here

Code that at least two agents need and that does not depend on a framework, a
database or a bot SDK. In practice: protocol rules, formatting, state machines,
and the port interfaces around storage.

## What does not belong here

- Anything importing `next`, `react`, `@prisma/client`, `@libsql/client`,
  `drizzle-orm`, `grammy` or `zod`. The package has **zero runtime
  dependencies** and that is a hard constraint, not a preference: trefolio is on
  Next 14 while the sister apps are on Next 16, and a shared dependency would
  couple their upgrade schedules.
- Product copy. Labels are passed in by the caller so each agent keeps its own
  voice and locales.
- Prompts. They are the agent's personality, not platform.

## Layout

```
src/
  runtime/    AI Gateway auth, model catalogue + pricing, rollout split, quota port
  channels/   Channel port, Telegram + web adapters, Markdown translation, chunking
  safety/     Confirm-before-write proposals, dispatch registry, mission FSM
```

Each directory has one `index.ts` that is the public surface; nothing else is
exported. Adding a file means adding its exports there and a new entry in
[`tsup.config.ts`](tsup.config.ts) only if it is a new subpath.

## Before you commit

```bash
npm run verify   # typecheck + test + build
```

`dist/` is **committed on purpose** — consumers install from a git tag and never
run a build. CI fails if `dist/` drifts from `src/`. Rebuild and include it in
the same commit.

## Releasing

1. Bump `version` in [`package.json`](package.json).
2. `npm run verify`, commit `src/` and `dist/` together.
3. `git tag vX.Y.Z && git push --no-verify origin main --tags`.
4. Update the tag in each consumer's `package.json`.

Consumers pin a tag, so nothing moves until someone chooses to move it. There is
no floating `main` dependency anywhere.

## Changing an existing export

Two agents may already depend on the current behaviour. Additive changes are
safe; anything else needs the consumers updated in the same session. The
existing consumers are listed in
[`kyberis-agent-os-audit.md`](https://github.com/kyberis/stocktracker/blob/main/knowledge/design-docs/kyberis-agent-os-audit.md).

## Git discipline

Bypass hooks and GPG signing, as in the sibling repos:

```bash
git -c commit.gpgsign=false commit --no-verify -m "..."
git push --no-verify origin main
```
