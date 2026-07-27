/**
 * The channel port every agent talks to instead of a specific messenger SDK.
 *
 * Generalised from Roxana's `lib/channels/port.ts`, which was the only
 * implementation in the fleet that already treated Telegram, WhatsApp and web
 * as interchangeable transports. The agent-facing half is deliberately small:
 * an agent produces an {@link OutboundMessage} and consumes a
 * {@link NormalizedMessage}, and never learns which transport it is on.
 */
type ChannelId = "web" | "telegram" | "whatsapp" | "email";
type MediaType = "image" | "audio" | "document";
/**
 * A tappable option offered alongside a message. Picking one re-enters the
 * inbound flow as if the user had typed `label`, so quick replies never need a
 * separate handler.
 */
interface QuickReply {
    id: string;
    label: string;
}
/**
 * A confirm/cancel pair bound to a pending write. Rendered as an inline
 * keyboard on Telegram and as buttons on web; the `callbackData` values are
 * produced by the safety module so both ends agree on the encoding.
 */
interface ConfirmChoice {
    label: string;
    callbackData: string;
}
interface OutboundMessage {
    text: string;
    mediaUrl?: string;
    mediaType?: MediaType;
    quickReplies?: QuickReply[];
    /** Confirm-before-write buttons, rendered on a single row. */
    choices?: ConfirmChoice[];
    /** Reply to a specific inbound message when the transport supports it. */
    replyToExternalId?: string;
}
/** Platform id of the primary message, so a later reply can be matched to it. */
interface SendResult {
    ok: boolean;
    externalId?: string;
}
interface NormalizedMessage {
    /** Stable per-conversation key: Telegram chat id, web conversation id, phone number. */
    conversationExternalId: string;
    channel: ChannelId;
    text: string;
    /** For media, the transport's own handle — resolve it with `resolveMediaUrl`. */
    mediaUrl?: string;
    mediaType?: MediaType;
    senderName?: string;
    /** Channel-native handle (Telegram @username), separate from the display name. */
    senderHandle?: string;
    externalMessageId?: string;
    replyToExternalId?: string;
    replyToText?: string;
    replyToMediaUrl?: string;
    /** Set when the user tapped a button rather than typing. */
    callbackData?: string;
    /** Id needed to acknowledge a button tap, when the transport requires one. */
    callbackQueryId?: string;
    /** BCP-47-ish hint from the transport, used to seed the reply locale. */
    languageCode?: string;
}
interface ChannelAdapter {
    readonly channel: ChannelId;
    send(conversationExternalId: string, message: OutboundMessage): Promise<SendResult>;
    parseIncoming(raw: unknown): NormalizedMessage | null;
    /** Turn a transport-specific media handle into a URL the app can download. */
    resolveMediaUrl?(handle: string): Promise<string | null>;
    /** Acknowledge a button tap so the client stops showing a spinner. */
    acknowledge?(callbackQueryId: string, text?: string): Promise<void>;
}

/**
 * Message splitting for transports with a hard length limit.
 *
 * Telegram rejects anything over 4096 characters with a 400, which in practice
 * meant a long PDF summary silently failed to arrive. Warren split at 3500 on
 * paragraphs, Will at 4000 on lines; both behaviours are preserved here as
 * options so neither app changes its output when it adopts this.
 */
declare const TELEGRAM_HARD_LIMIT = 4096;
interface ChunkOptions {
    /** Target chunk size. Must be below the transport's hard limit. */
    max?: number;
    /**
     * Break on blank lines first, then single newlines. Off means single
     * newlines only, which is what Will has always done.
     */
    preferParagraphs?: boolean;
    /**
     * Length below which the input is sent as-is. Warren targets 3500 but only
     * starts splitting once the transport's 4096 ceiling is actually breached;
     * defaults to `max` for the simpler "split at the target" behaviour.
     */
    hardLimit?: number;
}
/**
 * Split `input` into chunks of at most `max` characters, cutting on the
 * friendliest boundary available. A boundary in the first half of the window is
 * ignored — cutting there would produce a stub chunk and more messages than
 * necessary — so the fallback is a hard cut at `max`.
 */
declare function chunkMessage(input: string, options?: ChunkOptions): string[];

/**
 * Model output is CommonMark; chat transports are not.
 *
 * Every agent had its own copy of this translation, and they disagreed: Will
 * and Clara render Telegram HTML, Warren renders MarkdownV2. Both live here so
 * the escaping rules are fixed in one place — a missed escape is a broken
 * message for the user, and previously it had to be fixed three times.
 *
 * @see https://core.telegram.org/bots/api#formatting-options
 */
/** Escape the three characters Telegram's HTML parse mode treats as markup. */
declare function escapeHtml(input: string): string;
/** Escape every MarkdownV2 special character. Safe for arbitrary user text. */
declare function escapeMarkdownV2(input: string): string;
/**
 * CommonMark to Telegram HTML.
 *
 * Chat models emphasise with `**bold**` / `_italic_` / `` `code` `` however
 * firmly the system prompt asks them not to, and with `parse_mode: "HTML"`
 * Telegram renders those markers literally.
 */
declare function markdownToTelegramHtml(input: string): string;
/**
 * CommonMark to Telegram MarkdownV2.
 *
 * Strategy: replace each formatted span with a sentinel holding the
 * already-rendered MarkdownV2, escape whatever is left, then restore the
 * sentinels. The sentinel boundaries are control characters because MarkdownV2
 * never escapes them and they do not occur in model output.
 */
declare function markdownToTelegramMarkdownV2(input: string): string;
/**
 * Strip CommonMark markers for text-to-speech and other plain-text consumers.
 * Bullets keep a leading dash so the spoken cadence stays natural.
 */
declare function stripMarkdown(input: string): string;
/** Pull `![alt](url)` images out of the body so they can go out as native media. */
declare function extractImages(input: string): {
    text: string;
    images: {
        alt: string;
        url: string;
    }[];
};

interface TelegramAdapterOptions {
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
interface InlineKeyboardButton {
    text: string;
    callback_data?: string;
    url?: string;
}
/**
 * Verify the `X-Telegram-Bot-Api-Secret-Token` header in constant time. An
 * unset secret is treated as a failed verification rather than an open door.
 */
declare function verifyTelegramWebhook(headers: {
    get(name: string): string | null;
}, expected: string | undefined): boolean;
declare class TelegramChannelAdapter implements ChannelAdapter {
    readonly channel: "telegram";
    private readonly options;
    constructor(options: TelegramAdapterOptions);
    private get fetchImpl();
    private url;
    private report;
    /**
     * Raw Bot API call. Never throws: a webhook must not 500 because the user
     * blocked the bot, and Telegram retries anything that is not a 2xx.
     */
    private call;
    /**
     * Send a reply. The body is converted from CommonMark to Telegram HTML and
     * split into transport-sized chunks; buttons ride on the final chunk so they
     * appear under the end of the message.
     */
    send(chatId: string, message: OutboundMessage): Promise<SendResult>;
    /** Typing / uploading indicator. Best effort. */
    sendChatAction(chatId: string, action: "typing" | "upload_voice" | "record_voice" | "upload_photo" | "upload_document"): Promise<void>;
    /**
     * Send a short status line and return its id so the caller can edit it in
     * place as the agent works. `null` means the caller should fall back to a
     * typing indicator.
     */
    sendStatus(chatId: string, text: string): Promise<{
        messageId: number;
    } | null>;
    editMessage(chatId: string, messageId: number, text: string): Promise<boolean>;
    deleteMessage(chatId: string, messageId: number): Promise<void>;
    acknowledge(callbackQueryId: string, text?: string): Promise<void>;
    /** Resolve a `file_id` into a temporary download URL. */
    resolveMediaUrl(fileId: string): Promise<string | null>;
    verifyWebhook(headers: {
        get(name: string): string | null;
    }): boolean;
    /**
     * Normalise an update. Button taps arrive as `callback_query` and carry the
     * chat they belong to, so confirm/cancel needs no separate entry point.
     */
    parseIncoming(raw: unknown): NormalizedMessage | null;
}
/**
 * Confirm/cancel choices win over quick replies: a pending write needs an
 * inline keyboard bound to the proposal, not a free-text keyboard the user
 * could sidestep.
 */
declare function buildReplyMarkup(message: OutboundMessage): unknown | undefined;

/**
 * Web adapter. `send` is a no-op because the browser receives the reply on the
 * open SSE/stream of the same request; it exists so an agent can be written
 * against {@link ChannelAdapter} without branching on the transport.
 */
declare class WebChannelAdapter implements ChannelAdapter {
    readonly channel: "web";
    send(): Promise<SendResult>;
    parseIncoming(raw: unknown): NormalizedMessage | null;
}

export { type ChannelAdapter, type ChannelId, type ChunkOptions, type ConfirmChoice, type InlineKeyboardButton, type MediaType, type NormalizedMessage, type OutboundMessage, type QuickReply, type SendResult, TELEGRAM_HARD_LIMIT, type TelegramAdapterOptions, TelegramChannelAdapter, WebChannelAdapter, buildReplyMarkup, chunkMessage, escapeHtml, escapeMarkdownV2, extractImages, markdownToTelegramHtml, markdownToTelegramMarkdownV2, stripMarkdown, verifyTelegramWebhook };
