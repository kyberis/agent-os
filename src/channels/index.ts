export type {
  ChannelAdapter,
  ChannelId,
  ConfirmChoice,
  MediaType,
  NormalizedMessage,
  OutboundMessage,
  QuickReply,
  SendResult,
} from "./port.js";

export { TELEGRAM_HARD_LIMIT, chunkMessage } from "./chunk.js";
export type { ChunkOptions } from "./chunk.js";

export {
  escapeHtml,
  escapeMarkdownV2,
  extractImages,
  markdownToTelegramHtml,
  markdownToTelegramMarkdownV2,
  stripMarkdown,
} from "./markdown.js";

export {
  TelegramChannelAdapter,
  buildReplyMarkup,
  verifyTelegramWebhook,
} from "./telegram.js";
export type {
  InlineKeyboardButton,
  TelegramAdapterOptions,
} from "./telegram.js";

export { WebChannelAdapter } from "./web.js";
