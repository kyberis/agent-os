import { describe, expect, it, vi } from "vitest";

import { TelegramChannelAdapter, buildReplyMarkup, verifyTelegramWebhook } from "./telegram.js";

function okResponse(result: unknown = { message_id: 7 }) {
  return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
}

function adapter(fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) {
  return new TelegramChannelAdapter({
    botToken: "T",
    webhookSecret: "s3cret",
    fetchImpl,
    ...extra,
  });
}

describe("verifyTelegramWebhook", () => {
  const headers = (value?: string) => ({
    get: (name: string) =>
      name.toLowerCase() === "x-telegram-bot-api-secret-token" ? (value ?? null) : null,
  });

  it("accepts the configured secret", () => {
    expect(verifyTelegramWebhook(headers("s3cret"), "s3cret")).toBe(true);
  });

  it("rejects a wrong secret", () => {
    expect(verifyTelegramWebhook(headers("nope!!"), "s3cret")).toBe(false);
  });

  it("rejects a missing header", () => {
    expect(verifyTelegramWebhook(headers(undefined), "s3cret")).toBe(false);
  });

  it("rejects when no secret is configured rather than letting everything through", () => {
    expect(verifyTelegramWebhook(headers("anything"), undefined)).toBe(false);
  });
});

describe("parseIncoming", () => {
  const tg = adapter(vi.fn() as unknown as typeof fetch);

  it("normalises a text message", () => {
    const msg = tg.parseIncoming({
      message: {
        message_id: 11,
        chat: { id: 42 },
        text: "buy milk",
        from: { first_name: "Ada", last_name: "L", username: "ada", language_code: "en" },
      },
    });
    expect(msg).toMatchObject({
      conversationExternalId: "42",
      channel: "telegram",
      text: "buy milk",
      senderName: "Ada L",
      senderHandle: "ada",
      languageCode: "en",
      externalMessageId: "11",
    });
  });

  it("picks the largest photo and keeps the caption as text", () => {
    const msg = tg.parseIncoming({
      message: {
        message_id: 2,
        chat: { id: 1 },
        caption: "the receipt",
        photo: [{ file_id: "small" }, { file_id: "large" }],
      },
    });
    expect(msg).toMatchObject({ mediaType: "image", mediaUrl: "large", text: "the receipt" });
  });

  it("normalises voice and documents", () => {
    expect(
      tg.parseIncoming({ message: { message_id: 3, chat: { id: 1 }, voice: { file_id: "v" } } }),
    ).toMatchObject({ mediaType: "audio", mediaUrl: "v" });
    expect(
      tg.parseIncoming({ message: { message_id: 4, chat: { id: 1 }, document: { file_id: "d" } } }),
    ).toMatchObject({ mediaType: "document", mediaUrl: "d" });
  });

  it("carries the quoted message on a reply", () => {
    const msg = tg.parseIncoming({
      message: {
        message_id: 9,
        chat: { id: 1 },
        text: "this one",
        reply_to_message: { message_id: 5, text: "earlier" },
      },
    });
    expect(msg).toMatchObject({ replyToExternalId: "5", replyToText: "earlier" });
  });

  it("normalises a button tap into the same shape", () => {
    const msg = tg.parseIncoming({
      callback_query: {
        id: "cb1",
        data: "p:abc:y",
        message: { message_id: 6, chat: { id: 42 } },
        from: { first_name: "Ada" },
      },
    });
    expect(msg).toMatchObject({
      conversationExternalId: "42",
      callbackData: "p:abc:y",
      callbackQueryId: "cb1",
      text: "",
    });
  });

  it("ignores updates it cannot route", () => {
    expect(tg.parseIncoming({})).toBeNull();
    expect(tg.parseIncoming({ message: { chat: { id: 1 } } })).toBeNull();
    expect(tg.parseIncoming({ message: { message_id: 1, text: "hi" } })).toBeNull();
  });
});

describe("send", () => {
  it("converts markdown to HTML and posts to sendMessage", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await adapter(fetchImpl as unknown as typeof fetch).send("42", { text: "**hi**" });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.telegram.org/botT/sendMessage");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ chat_id: "42", text: "<b>hi</b>", parse_mode: "HTML" });
  });

  it("splits long text and only puts buttons on the last chunk", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await adapter(fetchImpl as unknown as typeof fetch, { chunk: { max: 100 } }).send("42", {
      text: "z".repeat(250),
      choices: [{ label: "Yes", callbackData: "p:a:y" }],
    });

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const bodies = fetchImpl.mock.calls.map(
      (call) => JSON.parse((call as unknown as [string, RequestInit])[1].body as string),
    );
    expect(bodies[0].reply_markup).toBeUndefined();
    expect(bodies[1].reply_markup).toBeUndefined();
    expect(bodies[2].reply_markup).toEqual({
      inline_keyboard: [[{ text: "Yes", callback_data: "p:a:y" }]],
    });
  });

  it("returns the id of the first message so replies can be matched", async () => {
    const fetchImpl = vi.fn(async () => okResponse({ message_id: 99 }));
    const result = await adapter(fetchImpl as unknown as typeof fetch).send("42", { text: "hi" });
    expect(result).toEqual({ ok: true, externalId: "99" });
  });

  it("reports failure instead of throwing when the Bot API rejects", async () => {
    const onError = vi.fn();
    const fetchImpl = vi.fn(async () => new Response("blocked", { status: 403 }));
    const result = await adapter(fetchImpl as unknown as typeof fetch, { onError }).send("42", {
      text: "hi",
    });
    expect(result.ok).toBe(false);
    expect(onError).toHaveBeenCalledWith(
      "telegram_call_failed",
      expect.objectContaining({ method: "sendMessage", status: 403 }),
    );
  });

  it("reports failure instead of throwing when the network is down", async () => {
    const onError = vi.fn();
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    const result = await adapter(fetchImpl as unknown as typeof fetch, { onError }).send("42", {
      text: "hi",
    });
    expect(result.ok).toBe(false);
    expect(onError).toHaveBeenCalledWith(
      "telegram_call_threw",
      expect.objectContaining({ method: "sendMessage" }),
    );
  });

  it("sends audio as a voice note", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await adapter(fetchImpl as unknown as typeof fetch).send("42", {
      text: "",
      mediaUrl: "https://x.test/a.ogg",
      mediaType: "audio",
    });
    const [url] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/sendVoice");
  });

  it("skips the call entirely for an empty message", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    const result = await adapter(fetchImpl as unknown as typeof fetch).send("42", { text: "  " });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
  });
});

describe("resolveMediaUrl", () => {
  it("builds a download url from getFile", async () => {
    const fetchImpl = vi.fn(async () => okResponse({ file_path: "voice/file_1.oga" }));
    const url = await adapter(fetchImpl as unknown as typeof fetch).resolveMediaUrl("fid");
    expect(url).toBe("https://api.telegram.org/file/botT/voice/file_1.oga");
  });

  it("returns null when the file is gone", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 404 }));
    const url = await adapter(fetchImpl as unknown as typeof fetch).resolveMediaUrl("fid");
    expect(url).toBeNull();
  });
});

describe("buildReplyMarkup", () => {
  it("prefers confirm choices over quick replies", () => {
    const markup = buildReplyMarkup({
      text: "",
      choices: [{ label: "Yes", callbackData: "p:a:y" }],
      quickReplies: [{ id: "1", label: "Other" }],
    });
    expect(markup).toEqual({ inline_keyboard: [[{ text: "Yes", callback_data: "p:a:y" }]] });
  });

  it("renders quick replies as a one-time keyboard", () => {
    expect(buildReplyMarkup({ text: "", quickReplies: [{ id: "1", label: "Yes" }] })).toEqual({
      keyboard: [[{ text: "Yes" }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    });
  });

  it("returns nothing when there are no buttons", () => {
    expect(buildReplyMarkup({ text: "hi" })).toBeUndefined();
  });
});
