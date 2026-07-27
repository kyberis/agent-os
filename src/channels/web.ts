import type {
  ChannelAdapter,
  NormalizedMessage,
  SendResult,
} from "./port.js";

/**
 * Web adapter. `send` is a no-op because the browser receives the reply on the
 * open SSE/stream of the same request; it exists so an agent can be written
 * against {@link ChannelAdapter} without branching on the transport.
 */
export class WebChannelAdapter implements ChannelAdapter {
  readonly channel = "web" as const;

  async send(): Promise<SendResult> {
    return { ok: true };
  }

  parseIncoming(raw: unknown): NormalizedMessage | null {
    const body = raw as {
      conversationId?: string;
      message?: string;
      locale?: string;
      callbackData?: string;
    };
    if (!body?.conversationId) return null;
    if (!body.message && !body.callbackData) return null;
    return {
      conversationExternalId: body.conversationId,
      channel: "web",
      text: body.message ?? "",
      callbackData: body.callbackData,
      languageCode: body.locale,
    };
  }
}
