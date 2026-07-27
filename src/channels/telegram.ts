import { timingSafeEqual } from "node:crypto";

import { chunkMessage, type ChunkOptions } from "./chunk.js";
import { markdownToTelegramHtml } from "./markdown.js";
import type {
  ChannelAdapter,
  NormalizedMessage,
  OutboundMessage,
  SendResult,
} from "./port.js";

/**
 * Telegram adapter built on `fetch` alone.
 *
 * Deliberately SDK-free: Roxana is on grammy, Warren and Will hand-roll HTTP
 * calls, and pulling grammy into the shared package would force a bot-framework
 * upgrade on three apps at once. Everything here is the Bot API over HTTPS.
 *
 * @see https://core.telegram.org/bots/api
 */

const API_BASE = "https://api.telegram.org";

export interface TelegramAdapterOptions {
  botToken: string;
  /** Secret Telegram echoes back on every webhook call. */
  webhookSecret?: string;
  /** Override the API origin (tests, local mocks). */
  apiBase?: string;
  fetchImpl?: typeof fetch;
  /** Splitting behaviour for long replies. */
  chunk?: ChunkOptions;
  /** Called instead of throwing when a Bot API call fails. */
  onError?: (event: string, detail: Record<string, unknown>) => void;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

type TelegramMessage = {
  message_id?: number;
  chat?: { id?: number | string };
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string }>;
  voice?: { file_id: string };
  audio?: { file_id: string };
  document?: { file_id: string };
  from?: {
    first_name?: string;
    last_name?: string;
    username?: string;
    language_code?: string;
  };
  reply_to_message?: TelegramMessage;
};

type TelegramUpdate = {
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: {
    id?: string;
    data?: string;
    from?: TelegramMessage["from"];
    message?: TelegramMessage;
  };
};

/**
 * Verify the `X-Telegram-Bot-Api-Secret-Token` header in constant time. An
 * unset secret is treated as a failed verification rather than an open door.
 */
export function verifyTelegramWebhook(
  headers: { get(name: string): string | null },
  expected: string | undefined,
): boolean {
  if (!expected) return false;
  const received = headers.get("x-telegram-bot-api-secret-token");
  if (!received || received.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(received, "utf8"), Buffer.from(expected, "utf8"));
  } catch {
    return false;
  }
}

export class TelegramChannelAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;

  private readonly options: TelegramAdapterOptions;

  constructor(options: TelegramAdapterOptions) {
    this.options = options;
  }

  private get fetchImpl(): typeof fetch {
    return this.options.fetchImpl ?? fetch;
  }

  private url(method: string): string {
    const base = this.options.apiBase ?? API_BASE;
    return `${base}/bot${this.options.botToken}/${method}`;
  }

  private report(event: string, detail: Record<string, unknown>): void {
    this.options.onError?.(event, detail);
  }

  /**
   * Raw Bot API call. Never throws: a webhook must not 500 because the user
   * blocked the bot, and Telegram retries anything that is not a 2xx.
   */
  private async call<T>(method: string, body: unknown): Promise<T | null> {
    try {
      const res = await this.fetchImpl(this.url(method), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        this.report("telegram_call_failed", {
          method,
          status: res.status,
          body: (await res.text()).slice(0, 200),
        });
        return null;
      }
      const json = (await res.json()) as { ok?: boolean; result?: T };
      if (!json.ok) return null;
      return (json.result ?? null) as T | null;
    } catch (error) {
      this.report("telegram_call_threw", {
        method,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Send a reply. The body is converted from CommonMark to Telegram HTML and
   * split into transport-sized chunks; buttons ride on the final chunk so they
   * appear under the end of the message.
   */
  async send(chatId: string, message: OutboundMessage): Promise<SendResult> {
    const html = markdownToTelegramHtml(message.text ?? "");
    const replyMarkup = buildReplyMarkup(message);

    if (message.mediaUrl && message.mediaType === "audio") {
      const sent = await this.call<{ message_id?: number }>("sendVoice", {
        chat_id: chatId,
        voice: message.mediaUrl,
        ...(html.trim() ? { caption: html, parse_mode: "HTML" } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      return { ok: sent !== null, externalId: idOf(sent) };
    }

    if (message.mediaUrl) {
      const method = message.mediaType === "document" ? "sendDocument" : "sendPhoto";
      const key = message.mediaType === "document" ? "document" : "photo";
      const sent = await this.call<{ message_id?: number }>(method, {
        chat_id: chatId,
        [key]: message.mediaUrl,
        ...(html.trim() ? { caption: html, parse_mode: "HTML" } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      return { ok: sent !== null, externalId: idOf(sent) };
    }

    if (!html.trim()) return { ok: true };

    const chunks = chunkMessage(html, this.options.chunk);
    let externalId: string | undefined;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const sent = await this.call<{ message_id?: number }>("sendMessage", {
        chat_id: chatId,
        text: chunks[i],
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(i === 0 && message.replyToExternalId
          ? { reply_to_message_id: Number(message.replyToExternalId) }
          : {}),
        ...(isLast && replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      if (sent === null) return { ok: false, externalId };
      if (i === 0) externalId = idOf(sent);
    }
    return { ok: true, externalId };
  }

  /** Typing / uploading indicator. Best effort. */
  async sendChatAction(
    chatId: string,
    action:
      | "typing"
      | "upload_voice"
      | "record_voice"
      | "upload_photo"
      | "upload_document",
  ): Promise<void> {
    await this.call("sendChatAction", { chat_id: chatId, action });
  }

  /**
   * Send a short status line and return its id so the caller can edit it in
   * place as the agent works. `null` means the caller should fall back to a
   * typing indicator.
   */
  async sendStatus(chatId: string, text: string): Promise<{ messageId: number } | null> {
    const sent = await this.call<{ message_id?: number }>("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    if (!sent || typeof sent.message_id !== "number") return null;
    return { messageId: sent.message_id };
  }

  async editMessage(chatId: string, messageId: number, text: string): Promise<boolean> {
    const result = await this.call("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    return result !== null;
  }

  async deleteMessage(chatId: string, messageId: number): Promise<void> {
    await this.call("deleteMessage", { chat_id: chatId, message_id: messageId });
  }

  async acknowledge(callbackQueryId: string, text?: string): Promise<void> {
    await this.call("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    });
  }

  /** Resolve a `file_id` into a temporary download URL. */
  async resolveMediaUrl(fileId: string): Promise<string | null> {
    const result = await this.call<{ file_path?: string }>("getFile", { file_id: fileId });
    if (!result?.file_path) return null;
    const base = this.options.apiBase ?? API_BASE;
    return `${base}/file/bot${this.options.botToken}/${result.file_path}`;
  }

  verifyWebhook(headers: { get(name: string): string | null }): boolean {
    return verifyTelegramWebhook(headers, this.options.webhookSecret);
  }

  /**
   * Normalise an update. Button taps arrive as `callback_query` and carry the
   * chat they belong to, so confirm/cancel needs no separate entry point.
   */
  parseIncoming(raw: unknown): NormalizedMessage | null {
    const update = raw as TelegramUpdate;

    const callback = update.callback_query;
    if (callback) {
      const chatId = callback.message?.chat?.id;
      if (chatId === undefined || chatId === null) return null;
      return {
        conversationExternalId: String(chatId),
        channel: "telegram",
        text: "",
        callbackData: callback.data,
        callbackQueryId: callback.id,
        externalMessageId:
          callback.message?.message_id != null
            ? String(callback.message.message_id)
            : undefined,
        ...senderFields(callback.from),
      };
    }

    const msg = update.message ?? update.edited_message;
    const chatId = msg?.chat?.id;
    if (!msg || chatId === undefined || chatId === null) return null;

    const reply = msg.reply_to_message;
    const replyFields =
      reply && reply.message_id != null
        ? {
            replyToExternalId: String(reply.message_id),
            replyToText: reply.text ?? reply.caption ?? undefined,
            replyToMediaUrl: reply.photo?.at(-1)?.file_id ?? reply.document?.file_id,
          }
        : {};

    const base: NormalizedMessage = {
      conversationExternalId: String(chatId),
      channel: "telegram",
      text: msg.text ?? msg.caption ?? "",
      externalMessageId: msg.message_id != null ? String(msg.message_id) : undefined,
      ...senderFields(msg.from),
      ...replyFields,
    };

    if (msg.photo?.length) {
      return { ...base, mediaType: "image", mediaUrl: msg.photo.at(-1)?.file_id };
    }
    if (msg.voice ?? msg.audio) {
      return {
        ...base,
        mediaType: "audio",
        mediaUrl: (msg.voice ?? msg.audio)?.file_id,
      };
    }
    if (msg.document) {
      return { ...base, mediaType: "document", mediaUrl: msg.document.file_id };
    }
    if (!base.text) return null;
    return base;
  }
}

function idOf(sent: { message_id?: number } | null): string | undefined {
  return sent && typeof sent.message_id === "number" ? String(sent.message_id) : undefined;
}

function senderFields(from: TelegramMessage["from"]): Partial<NormalizedMessage> {
  if (!from) return {};
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ");
  return {
    senderName: name || undefined,
    senderHandle: from.username || undefined,
    languageCode: from.language_code || undefined,
  };
}

/**
 * Confirm/cancel choices win over quick replies: a pending write needs an
 * inline keyboard bound to the proposal, not a free-text keyboard the user
 * could sidestep.
 */
export function buildReplyMarkup(message: OutboundMessage): unknown | undefined {
  if (message.choices?.length) {
    return {
      inline_keyboard: [
        message.choices.map((choice) => ({
          text: choice.label,
          callback_data: choice.callbackData,
        })),
      ],
    };
  }
  if (message.quickReplies?.length) {
    return {
      keyboard: message.quickReplies.map((q) => [{ text: q.label }]),
      resize_keyboard: true,
      one_time_keyboard: true,
    };
  }
  return undefined;
}
