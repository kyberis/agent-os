import { describe, expect, it, vi } from "vitest";

import {
  fetchGatewayChatCompletions,
  hasGatewayKeyInEnv,
  resolveGatewayApiKey,
  resolveGatewayApiKeySync,
  hasLlmConfigInEnv,
  resolveLlmEndpoint,
  resolveLlmProvider,
  toGatewayModelId,
  toProviderModelId,
} from "./gateway.js";

function headers(map: Record<string, string>) {
  return { get: (name: string) => map[name.toLowerCase()] ?? null };
}

describe("toGatewayModelId", () => {
  it("prefixes a bare model id with openai/", () => {
    expect(toGatewayModelId("gpt-4o-mini")).toBe("openai/gpt-4o-mini");
  });

  it("leaves an already-qualified id alone", () => {
    expect(toGatewayModelId("anthropic/claude-sonnet-4")).toBe("anthropic/claude-sonnet-4");
  });

  it("falls back when the id is blank", () => {
    expect(toGatewayModelId("   ")).toBe("openai/gpt-4o-mini");
    expect(toGatewayModelId("", "google/gemini-2.5-flash")).toBe("google/gemini-2.5-flash");
  });
});

describe("resolveGatewayApiKeySync", () => {
  it("honours the declared env priority", () => {
    const env = { AI_GATEWAY_API_KEY: "explicit", OPENAI_API_KEY: "legacy" };
    expect(resolveGatewayApiKeySync({ env })).toBe("explicit");
  });

  it("falls through to later env vars", () => {
    const env = { OPENAI_API_KEY: "legacy" };
    expect(resolveGatewayApiKeySync({ env })).toBe("legacy");
  });

  it("accepts an app-specific chain", () => {
    const env = { STOCKTRACKER_OPENAI_API_KEY: "warren" };
    expect(
      resolveGatewayApiKeySync({
        env,
        envKeys: ["AI_GATEWAY_API_KEY", "STOCKTRACKER_OPENAI_API_KEY"],
      }),
    ).toBe("warren");
  });

  it("reads the per-request OIDC header before the remaining env vars", () => {
    const env = { OPENAI_API_KEY: "legacy" };
    const key = resolveGatewayApiKeySync({
      env,
      headers: headers({ "x-vercel-oidc-token": "request-scoped" }),
    });
    expect(key).toBe("request-scoped");
  });

  it("still prefers an explicit gateway key over the request header", () => {
    const env = { AI_GATEWAY_API_KEY: "explicit" };
    const key = resolveGatewayApiKeySync({
      env,
      headers: headers({ "x-vercel-oidc-token": "request-scoped" }),
    });
    expect(key).toBe("explicit");
  });

  it("ignores whitespace-only values", () => {
    expect(resolveGatewayApiKeySync({ env: { AI_GATEWAY_API_KEY: "   " } })).toBeNull();
  });

  it("returns null when nothing is configured", () => {
    expect(resolveGatewayApiKeySync({ env: {} })).toBeNull();
    expect(hasGatewayKeyInEnv({ env: {} })).toBe(false);
  });
});

describe("resolveGatewayApiKey", () => {
  it("uses the async fallback only as a last resort", async () => {
    const fallback = vi.fn(async () => "from-store");
    await expect(resolveGatewayApiKey({ env: { AI_GATEWAY_API_KEY: "env" }, fallback })).resolves.toBe(
      "env",
    );
    expect(fallback).not.toHaveBeenCalled();

    await expect(resolveGatewayApiKey({ env: {}, fallback })).resolves.toBe("from-store");
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("treats a blank fallback as no key", async () => {
    await expect(resolveGatewayApiKey({ env: {}, fallback: async () => "  " })).resolves.toBeNull();
  });
});

describe("fetchGatewayChatCompletions", () => {
  it("returns a 401 in the gateway error shape when unconfigured", async () => {
    const res = await fetchGatewayChatCompletions({ model: "gpt-4o-mini" }, { env: {} });
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      error: { message: "AI Gateway not configured" },
    });
  });

  it("normalises the model and sends a bearer token", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    await fetchGatewayChatCompletions(
      { model: "gpt-4o-mini", messages: [] },
      { env: { AI_GATEWAY_API_KEY: "k" }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ai-gateway.vercel.sh/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
    expect(JSON.parse(init.body as string).model).toBe("openai/gpt-4o-mini");
  });
});

describe("OpenAI-compatible provider", () => {
  it("defaults to the gateway", () => {
    expect(resolveLlmProvider({})).toBe("gateway");
  });

  it("switches when AI_BASE_URL is set, unless AI_PROVIDER says gateway", () => {
    expect(resolveLlmProvider({ AI_BASE_URL: "http://localhost:11434/v1" })).toBe("openai-compatible");
    expect(resolveLlmProvider({ AI_BASE_URL: "http://x/v1", AI_PROVIDER: "gateway" })).toBe("gateway");
    expect(resolveLlmProvider({ AI_PROVIDER: "openai-compatible" })).toBe("openai-compatible");
  });

  it("resolves base URL, key and forced model", async () => {
    const ep = await resolveLlmEndpoint({
      env: { AI_BASE_URL: "http://localhost:11434/v1/", AI_MODEL: "llama3.1" },
    });
    expect(ep).toEqual({
      provider: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      apiKey: null,
      forcedModel: "llama3.1",
    });
  });

  it("defaults to api.openai.com when only the provider is chosen", async () => {
    const ep = await resolveLlmEndpoint({ env: { AI_PROVIDER: "openai", AI_API_KEY: "sk" } });
    expect(ep.baseUrl).toBe("https://api.openai.com/v1");
    expect(ep.apiKey).toBe("sk");
  });

  it("strips the openai/ prefix and keeps other ids for routers", () => {
    const ep = { provider: "openai-compatible" as const, forcedModel: null };
    expect(toProviderModelId("openai/gpt-4o-mini", ep)).toBe("gpt-4o-mini");
    expect(toProviderModelId("gpt-4.1", ep)).toBe("gpt-4.1");
    expect(toProviderModelId("anthropic/claude-sonnet-4", ep)).toBe("anthropic/claude-sonnet-4");
    expect(toProviderModelId("gpt-4.1", { provider: "gateway", forcedModel: null })).toBe("openai/gpt-4.1");
  });

  it("counts a custom endpoint as configured even without a key", () => {
    expect(hasLlmConfigInEnv({ env: { AI_BASE_URL: "http://localhost:1234/v1" } })).toBe(true);
    expect(hasLlmConfigInEnv({ env: {} })).toBe(false);
  });

  it("sends keyless requests to a local server with the forced model", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const res = await fetchGatewayChatCompletions(
      { model: "gpt-4o-mini", messages: [] },
      {
        env: { AI_BASE_URL: "http://localhost:11434/v1", AI_MODEL: "qwen2.5" },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );
    expect(res.status).toBe(200);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(JSON.parse(init.body as string).model).toBe("qwen2.5");
  });
});
