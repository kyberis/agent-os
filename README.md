# Kyberis Agent OS

Shared runtime, channel and safety primitives for the Kyberis AI agents:
Warren (trefolio), Clara (etracker), Will (notetaker), Renata
(curriculumsupport) and Roxana (operationalAI).

This is internal platform code, not a product. It exists because the same five
capabilities were written five times, drifted apart, and had to be bug-fixed
independently. See
[`kyberis-agent-os-audit.md`](https://github.com/kyberis/stocktracker/blob/main/knowledge/design-docs/kyberis-agent-os-audit.md)
in trefolio for the audit that motivated the extraction.

## Design rules

1. **No framework dependency.** The package has zero runtime dependencies and
   never imports `next`, `react`, a database client, or a bot SDK. trefolio is
   on Next 14 and the sister apps on Next 16; a shared package that pinned
   either would block one of them from upgrading.
2. **Ports, not implementations.** Anything that touches storage or a provider
   is an interface the app implements (`QuotaPort`, `ProposalStore`,
   `ProposalHandler.parse`). The package owns the rules; the app owns the rows.
3. **No schema library.** Validation enters through a `parse(raw) => T | null`
   function so apps can keep using their own Zod version.
4. **Behaviour preserved on adoption.** Where two agents disagreed (Warren
   splits Telegram messages at 3500 chars, Will at 4000) both behaviours are
   options rather than one being chosen for everyone.

## Install

Consumed as a git dependency against a tag — no registry, no auth, and it works
on Vercel out of the box because the repository is public:

```json
{
  "dependencies": {
    "@kyberis/agent-os": "github:kyberis/agent-os#v0.1.0"
  }
}
```

`dist/` is committed for exactly this reason: an install performs no build step.
After changing `src/`, run `npm run verify` and commit the rebuilt `dist/`.

## `@kyberis/agent-os/runtime`

Model access and per-user budget.

| Export | Purpose |
| --- | --- |
| `resolveGatewayApiKey(options)` | Resolve an AI Gateway credential across an app-declared env chain, the per-request `x-vercel-oidc-token` header, and an optional async fallback (Warren's admin-stored key). |
| `resolveGatewayApiKeySync` / `hasGatewayKeyInEnv` | Same chain without the async fallback. |
| `toGatewayModelId(model)` | Normalise `gpt-4o-mini` into `openai/gpt-4o-mini`. |
| `fetchGatewayChatCompletions(body, options)` | POST to the Gateway's OpenAI-compatible endpoint; returns a 401 in the Gateway's own error shape when unconfigured, so callers need one error path. |
| `resolveLlmProvider(env)` / `resolveLlmEndpoint(options)` | Choose between Vercel AI Gateway (default) and any OpenAI-compatible server (OpenAI, OpenRouter, Ollama, LM Studio, vLLM) from `AI_PROVIDER`, `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`. `fetchGatewayChatCompletions` follows the same choice. |
| `toProviderModelId(model, endpoint)` / `hasLlmConfigInEnv` | Model id for the chosen provider (`AI_MODEL` wins; `openai/` prefix dropped off-gateway); whether LLM calls can be attempted. |
| `MODEL_CATALOG`, `getModelOption`, `listModelsByProvider`, `estimateTurnCostUsd` | Selectable models and USD-per-million pricing. |
| `pickRolloutArm(subjectId, config)`, `hashToBucket` | Deterministic, sticky stable/candidate split (FNV-1a) for model and prompt A/B. |
| `QuotaPort`, `consumeQuota`, `peekQuota`, `getUtcDay`, `getQuotaResetAtUtc` | Daily per-user message allowance shared across channels. |

```ts
import { consumeQuota, type QuotaPort } from "@kyberis/agent-os/runtime";

const quota: QuotaPort = {
  getLimit: (userId) => readLimit(userId),
  getCount: (userId, day) => readCount(userId, day),
  increment: (userId, day) => bumpAtomically(userId, day),
};

const verdict = await consumeQuota(quota, userId);
if (!verdict.ok) return refuse(verdict.resetAtUtc);
```

`increment` must be atomic and return the count *after* the write. Two Telegram
updates arriving together will otherwise both pass the limit.

## `@kyberis/agent-os/channels`

One outbound shape, several transports.

| Export | Purpose |
| --- | --- |
| `ChannelAdapter`, `OutboundMessage`, `NormalizedMessage`, `QuickReply`, `ConfirmChoice` | The port. An agent produces an `OutboundMessage` and consumes a `NormalizedMessage`, and never learns which transport it is on. |
| `TelegramChannelAdapter` | Bot API over `fetch` — no grammy, no SDK. Sending, chunking, chat actions, editable status messages, callback acknowledgement, file resolution, webhook verification. |
| `WebChannelAdapter` | No-op `send` (the browser is already streaming) so web and chat share one code path. |
| `verifyTelegramWebhook(headers, secret)` | Constant-time secret check; an unset secret fails closed. |
| `markdownToTelegramHtml`, `markdownToTelegramMarkdownV2`, `stripMarkdown`, `escapeHtml`, `escapeMarkdownV2`, `extractImages` | CommonMark to what the transport actually renders. |
| `chunkMessage(text, options)` | Split below the transport limit on the friendliest boundary. |

```ts
import { TelegramChannelAdapter } from "@kyberis/agent-os/channels";

const telegram = new TelegramChannelAdapter({
  botToken: process.env.TELEGRAM_BOT_TOKEN!,
  webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET,
  chunk: { max: 4000 },
  onError: (event, detail) => log.warn(event, detail),
});

if (!telegram.verifyWebhook(request.headers)) return unauthorized();
const inbound = telegram.parseIncoming(await request.json());
```

Bot API calls never throw. A webhook that 500s is a webhook Telegram retries, so
failures are reported through `onError` and surface as `{ ok: false }`.

## `@kyberis/agent-os/safety`

Confirm-before-write, and multi-agent plans.

| Export | Purpose |
| --- | --- |
| `Proposal`, `ProposalRecord`, `ProposalStatus` | A described, pending write. |
| `ProposalStore`, `MemoryProposalStore` | Persistence port (Turso for Warren, Prisma for Clara and Will) plus an in-memory implementation for tests. |
| `ProposalRegistry` | Binds a kind to `parse` / `describe` / `execute`, and owns `propose`, `confirm` and `cancel`. |
| `renderProposal(proposal, labels)` | Card text plus the two button definitions, in CommonMark — the channel adapter converts it. |
| `encodeProposalCallback` / `decodeProposalCallback` | `p:<id>:y|n`, sized for Telegram's 64-byte `callback_data`. |
| `Mission`, `advanceMission`, `nextActionableStep`, `recomputeMissionSteps`, `cancelMission` | Dependency-ordered multi-agent plans. |

```ts
const registry = new ProposalRegistry<"deleteNote">().register("deleteNote", {
  destructive: true,
  parse: (raw) => deleteNoteSchema.safeParse(raw).data ?? null,
  describe: (data) => ({ title: t.deleteTitle, summary: t.cannotUndo, rows: [] }),
  execute: async (userId, data) => ({ ok: true, message: t.deleted }),
});

const proposal = await registry.propose({ store, userId, conversationExternalId, kind, raw });
const outcome = await registry.confirm({ store, proposalId, userId, conversationExternalId });
```

`confirm` re-checks owner, conversation, status and expiry against the store
rather than trusting the callback, because `callback_data` is client-supplied.
It also re-validates the stored payload: the JSON may be minutes old and was
produced by a model.

## Development

```bash
nvm use          # Node 22
npm install
npm run verify   # typecheck + test + build
```

Commit the rebuilt `dist/` with any `src/` change, then tag:

```bash
git tag v0.1.1 && git push --no-verify origin main --tags
```

Consumers move by bumping the tag in their `package.json`.

## Donate

This project is **free**: no paid plans, no subscriptions, no paywalled features. The only way to support it is a voluntary donation. If it's useful to you, you can donate in crypto:

| Network | Address |
|---|---|
| Bitcoin (BTC) | `bc1qxgn962xn2lmpuj7fva3p2xch076xceg3zkeaqg` |
| Ethereum (ETH) | `0xb3992DC41E971311C504800c648b6ECF20C2aD8A` |
| Solana (SOL) | `4xwvG5AGm1EESzfjMLPbgA5cdPrvi6KgWZX7p2Rp65Nu` |

Send each coin only on its own network, and double-check the address before sending. Donations are voluntary and don't unlock anything; they help keep the software going.

## License

MIT.
