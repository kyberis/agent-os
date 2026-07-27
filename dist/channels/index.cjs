'use strict';

var crypto = require('crypto');

// src/channels/chunk.ts
var TELEGRAM_HARD_LIMIT = 4096;
function chunkMessage(input, options = {}) {
  const max = options.max ?? 4e3;
  if (input.length <= (options.hardLimit ?? max)) return [input];
  const chunks = [];
  let remaining = input;
  while (remaining.length > max) {
    let cut = -1;
    if (options.preferParagraphs) {
      cut = remaining.lastIndexOf("\n\n", max);
    }
    if (cut < max / 2) cut = remaining.lastIndexOf("\n", max);
    if (cut < max / 2) cut = max;
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining.length) chunks.push(remaining);
  return chunks;
}

// src/channels/markdown.ts
function escapeHtml(input) {
  return input.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function escapeMarkdownV2(input) {
  if (!input) return "";
  return input.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
}
function markdownToTelegramHtml(input) {
  if (!input) return "";
  const tokens = input.split(
    /(\*\*[\s\S]+?\*\*|__[\s\S]+?__|`[^`\n]+`|(?<![*_\w])[*_][^*_\n]+?[*_](?![*_\w]))/g
  );
  return tokens.map((part) => {
    if (!part) return "";
    const strong = /^(?:\*\*([\s\S]+?)\*\*|__([\s\S]+?)__)$/.exec(part);
    if (strong) return `<b>${escapeHtml(strong[1] ?? strong[2] ?? "")}</b>`;
    const code = /^`([^`\n]+)`$/.exec(part);
    if (code) return `<code>${escapeHtml(code[1] ?? "")}</code>`;
    const emphasis = /^([*_])([^*_\n]+?)\1$/.exec(part);
    if (emphasis) return `<i>${escapeHtml(emphasis[2] ?? "")}</i>`;
    return escapeHtml(part);
  }).join("");
}
function markdownToTelegramMarkdownV2(input) {
  if (!input) return "";
  let text = input.replace(/\r\n/g, "\n");
  const tokens = [];
  const OPEN = "";
  const CLOSE = "";
  const push = (replacement) => {
    const i = tokens.length;
    tokens.push(replacement);
    return `${OPEN}${i}${CLOSE}`;
  };
  const escapeCode = (s) => s.replace(/([`\\])/g, "\\$1");
  const escapeInner = (s) => s.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
  text = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_m, lang, body) => {
    const safe = escapeCode(body.replace(/\n+$/, ""));
    return push(lang ? `\`\`\`${lang}
${safe}
\`\`\`` : `\`\`\`
${safe}
\`\`\``);
  });
  text = text.replace(/`([^`\n]+)`/g, (_m, body) => push(`\`${escapeCode(body)}\``));
  text = text.replace(/\[([^\]\n]+)\]\(([^()\s]+)\)/g, (_m, label, url) => {
    const safeUrl = url.replace(/([\\)])/g, "\\$1");
    return push(`[${escapeInner(label)}](${safeUrl})`);
  });
  text = text.replace(/^(#{1,6})[ \t]+(.+?)[ \t]*$/gm, (_m, _hashes, body) => {
    const stripped = body.replace(/^\*\*([\s\S]+)\*\*$/, "$1").replace(/^__([\s\S]+)__$/, "$1");
    return push(`*${escapeInner(stripped)}*`);
  });
  text = text.replace(/\*\*([^\n*]+?)\*\*/g, (_m, body) => push(`*${escapeInner(body)}*`));
  text = text.replace(/__([^\n_]+?)__/g, (_m, body) => push(`*${escapeInner(body)}*`));
  text = text.replace(
    /(^|[^*\w\u0001])\*(?=\S)([^\n*]+?)(?<=\S)\*(?!\w)/g,
    (_m, pre, body) => `${pre}${push(`_${escapeInner(body)}_`)}`
  );
  text = text.replace(
    /(^|[^_\w\u0001])_(?=\S)([^\n_]+?)(?<=\S)_(?!\w)/g,
    (_m, pre, body) => `${pre}${push(`_${escapeInner(body)}_`)}`
  );
  text = text.replace(/^([ \t]*)[-*•][ \t]+/gm, (_m, indent) => `${indent}${push("\u2022 ")}`);
  text = text.replace(/^>[ \t]?/gm, () => push(">"));
  text = text.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
  const sentinel = new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g");
  let previous = "";
  while (previous !== text) {
    previous = text;
    text = text.replace(sentinel, (_m, i) => tokens[Number(i)] ?? "");
  }
  return text;
}
function stripMarkdown(input) {
  if (!input) return "";
  let text = input.replace(/\r\n/g, "\n");
  text = text.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, "$1");
  text = text.replace(/`([^`\n]+)`/g, "$1");
  text = text.replace(/\[([^\]\n]+)\]\(([^()\s]+)\)/g, "$1");
  text = text.replace(/^#{1,6}[ \t]+/gm, "");
  text = text.replace(/\*\*([\s\S]+?)\*\*/g, "$1");
  text = text.replace(/__([\s\S]+?)__/g, "$1");
  text = text.replace(/(?<![*_\w])[*_]([^*_\n]+?)[*_](?![*_\w])/g, "$1");
  text = text.replace(/^[ \t]*[-*•][ \t]+/gm, "- ");
  text = text.replace(/^>[ \t]?/gm, "");
  text = text.replace(/\n{3,}/g, "\n\n");
  return text.trim();
}
function extractImages(input) {
  const images = [];
  const text = input.replace(/!\[([^\]]*)\]\(([^()\s]+)\)/g, (_m, alt, url) => {
    images.push({ alt, url });
    return "";
  });
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), images };
}
var API_BASE = "https://api.telegram.org";
function verifyTelegramWebhook(headers, expected) {
  if (!expected) return false;
  const received = headers.get("x-telegram-bot-api-secret-token");
  if (!received || received.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(received, "utf8"), Buffer.from(expected, "utf8"));
  } catch {
    return false;
  }
}
var TelegramChannelAdapter = class {
  channel = "telegram";
  options;
  constructor(options) {
    this.options = options;
  }
  get fetchImpl() {
    return this.options.fetchImpl ?? fetch;
  }
  url(method) {
    const base = this.options.apiBase ?? API_BASE;
    return `${base}/bot${this.options.botToken}/${method}`;
  }
  report(event, detail) {
    this.options.onError?.(event, detail);
  }
  /**
   * Raw Bot API call. Never throws: a webhook must not 500 because the user
   * blocked the bot, and Telegram retries anything that is not a 2xx.
   */
  async call(method, body) {
    try {
      const res = await this.fetchImpl(this.url(method), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        this.report("telegram_call_failed", {
          method,
          status: res.status,
          body: (await res.text()).slice(0, 200)
        });
        return null;
      }
      const json = await res.json();
      if (!json.ok) return null;
      return json.result ?? null;
    } catch (error) {
      this.report("telegram_call_threw", {
        method,
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  }
  /**
   * Send a reply. The body is converted from CommonMark to Telegram HTML and
   * split into transport-sized chunks; buttons ride on the final chunk so they
   * appear under the end of the message.
   */
  async send(chatId, message) {
    const html = markdownToTelegramHtml(message.text ?? "");
    const replyMarkup = buildReplyMarkup(message);
    if (message.mediaUrl && message.mediaType === "audio") {
      const sent = await this.call("sendVoice", {
        chat_id: chatId,
        voice: message.mediaUrl,
        ...html.trim() ? { caption: html, parse_mode: "HTML" } : {},
        ...replyMarkup ? { reply_markup: replyMarkup } : {}
      });
      return { ok: sent !== null, externalId: idOf(sent) };
    }
    if (message.mediaUrl) {
      const method = message.mediaType === "document" ? "sendDocument" : "sendPhoto";
      const key = message.mediaType === "document" ? "document" : "photo";
      const sent = await this.call(method, {
        chat_id: chatId,
        [key]: message.mediaUrl,
        ...html.trim() ? { caption: html, parse_mode: "HTML" } : {},
        ...replyMarkup ? { reply_markup: replyMarkup } : {}
      });
      return { ok: sent !== null, externalId: idOf(sent) };
    }
    if (!html.trim()) return { ok: true };
    const chunks = chunkMessage(html, this.options.chunk);
    let externalId;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const sent = await this.call("sendMessage", {
        chat_id: chatId,
        text: chunks[i],
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...i === 0 && message.replyToExternalId ? { reply_to_message_id: Number(message.replyToExternalId) } : {},
        ...isLast && replyMarkup ? { reply_markup: replyMarkup } : {}
      });
      if (sent === null) return { ok: false, externalId };
      if (i === 0) externalId = idOf(sent);
    }
    return { ok: true, externalId };
  }
  /** Typing / uploading indicator. Best effort. */
  async sendChatAction(chatId, action) {
    await this.call("sendChatAction", { chat_id: chatId, action });
  }
  /**
   * Send a short status line and return its id so the caller can edit it in
   * place as the agent works. `null` means the caller should fall back to a
   * typing indicator.
   */
  async sendStatus(chatId, text) {
    const sent = await this.call("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true
    });
    if (!sent || typeof sent.message_id !== "number") return null;
    return { messageId: sent.message_id };
  }
  async editMessage(chatId, messageId, text) {
    const result = await this.call("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true
    });
    return result !== null;
  }
  async deleteMessage(chatId, messageId) {
    await this.call("deleteMessage", { chat_id: chatId, message_id: messageId });
  }
  async acknowledge(callbackQueryId, text) {
    await this.call("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      ...text ? { text } : {}
    });
  }
  /** Resolve a `file_id` into a temporary download URL. */
  async resolveMediaUrl(fileId) {
    const result = await this.call("getFile", { file_id: fileId });
    if (!result?.file_path) return null;
    const base = this.options.apiBase ?? API_BASE;
    return `${base}/file/bot${this.options.botToken}/${result.file_path}`;
  }
  verifyWebhook(headers) {
    return verifyTelegramWebhook(headers, this.options.webhookSecret);
  }
  /**
   * Normalise an update. Button taps arrive as `callback_query` and carry the
   * chat they belong to, so confirm/cancel needs no separate entry point.
   */
  parseIncoming(raw) {
    const update = raw;
    const callback = update.callback_query;
    if (callback) {
      const chatId2 = callback.message?.chat?.id;
      if (chatId2 === void 0 || chatId2 === null) return null;
      return {
        conversationExternalId: String(chatId2),
        channel: "telegram",
        text: "",
        callbackData: callback.data,
        callbackQueryId: callback.id,
        externalMessageId: callback.message?.message_id != null ? String(callback.message.message_id) : void 0,
        ...senderFields(callback.from)
      };
    }
    const msg = update.message ?? update.edited_message;
    const chatId = msg?.chat?.id;
    if (!msg || chatId === void 0 || chatId === null) return null;
    const reply = msg.reply_to_message;
    const replyFields = reply && reply.message_id != null ? {
      replyToExternalId: String(reply.message_id),
      replyToText: reply.text ?? reply.caption ?? void 0,
      replyToMediaUrl: reply.photo?.at(-1)?.file_id ?? reply.document?.file_id
    } : {};
    const base = {
      conversationExternalId: String(chatId),
      channel: "telegram",
      text: msg.text ?? msg.caption ?? "",
      externalMessageId: msg.message_id != null ? String(msg.message_id) : void 0,
      ...senderFields(msg.from),
      ...replyFields
    };
    if (msg.photo?.length) {
      return { ...base, mediaType: "image", mediaUrl: msg.photo.at(-1)?.file_id };
    }
    if (msg.voice ?? msg.audio) {
      return {
        ...base,
        mediaType: "audio",
        mediaUrl: (msg.voice ?? msg.audio)?.file_id
      };
    }
    if (msg.document) {
      return { ...base, mediaType: "document", mediaUrl: msg.document.file_id };
    }
    if (!base.text) return null;
    return base;
  }
};
function idOf(sent) {
  return sent && typeof sent.message_id === "number" ? String(sent.message_id) : void 0;
}
function senderFields(from) {
  if (!from) return {};
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ");
  return {
    senderName: name || void 0,
    senderHandle: from.username || void 0,
    languageCode: from.language_code || void 0
  };
}
function buildReplyMarkup(message) {
  if (message.choices?.length) {
    return {
      inline_keyboard: [
        message.choices.map((choice) => ({
          text: choice.label,
          callback_data: choice.callbackData
        }))
      ]
    };
  }
  if (message.quickReplies?.length) {
    return {
      keyboard: message.quickReplies.map((q) => [{ text: q.label }]),
      resize_keyboard: true,
      one_time_keyboard: true
    };
  }
  return void 0;
}

// src/channels/web.ts
var WebChannelAdapter = class {
  channel = "web";
  async send() {
    return { ok: true };
  }
  parseIncoming(raw) {
    const body = raw;
    if (!body?.conversationId) return null;
    if (!body.message && !body.callbackData) return null;
    return {
      conversationExternalId: body.conversationId,
      channel: "web",
      text: body.message ?? "",
      callbackData: body.callbackData,
      languageCode: body.locale
    };
  }
};

exports.TELEGRAM_HARD_LIMIT = TELEGRAM_HARD_LIMIT;
exports.TelegramChannelAdapter = TelegramChannelAdapter;
exports.WebChannelAdapter = WebChannelAdapter;
exports.buildReplyMarkup = buildReplyMarkup;
exports.chunkMessage = chunkMessage;
exports.escapeHtml = escapeHtml;
exports.escapeMarkdownV2 = escapeMarkdownV2;
exports.extractImages = extractImages;
exports.markdownToTelegramHtml = markdownToTelegramHtml;
exports.markdownToTelegramMarkdownV2 = markdownToTelegramMarkdownV2;
exports.stripMarkdown = stripMarkdown;
exports.verifyTelegramWebhook = verifyTelegramWebhook;
//# sourceMappingURL=index.cjs.map
//# sourceMappingURL=index.cjs.map