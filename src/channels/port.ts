/**
 * The channel port every agent talks to instead of a specific messenger SDK.
 *
 * Generalised from Roxana's `lib/channels/port.ts`, which was the only
 * implementation in the fleet that already treated Telegram, WhatsApp and web
 * as interchangeable transports. The agent-facing half is deliberately small:
 * an agent produces an {@link OutboundMessage} and consumes a
 * {@link NormalizedMessage}, and never learns which transport it is on.
 */

export type ChannelId = "web" | "telegram" | "whatsapp" | "email";

export type MediaType = "image" | "audio" | "document";

/**
 * A tappable option offered alongside a message. Picking one re-enters the
 * inbound flow as if the user had typed `label`, so quick replies never need a
 * separate handler.
 */
export interface QuickReply {
  id: string;
  label: string;
}

/**
 * A confirm/cancel pair bound to a pending write. Rendered as an inline
 * keyboard on Telegram and as buttons on web; the `callbackData` values are
 * produced by the safety module so both ends agree on the encoding.
 */
export interface ConfirmChoice {
  label: string;
  callbackData: string;
}

export interface OutboundMessage {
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
export interface SendResult {
  ok: boolean;
  externalId?: string;
}

export interface NormalizedMessage {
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

export interface ChannelAdapter {
  readonly channel: ChannelId;
  send(conversationExternalId: string, message: OutboundMessage): Promise<SendResult>;
  parseIncoming(raw: unknown): NormalizedMessage | null;
  /** Turn a transport-specific media handle into a URL the app can download. */
  resolveMediaUrl?(handle: string): Promise<string | null>;
  /** Acknowledge a button tap so the client stops showing a spinner. */
  acknowledge?(callbackQueryId: string, text?: string): Promise<void>;
}
