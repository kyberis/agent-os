/**
 * Message splitting for transports with a hard length limit.
 *
 * Telegram rejects anything over 4096 characters with a 400, which in practice
 * meant a long PDF summary silently failed to arrive. Warren split at 3500 on
 * paragraphs, Will at 4000 on lines; both behaviours are preserved here as
 * options so neither app changes its output when it adopts this.
 */

export const TELEGRAM_HARD_LIMIT = 4096;

export interface ChunkOptions {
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
export function chunkMessage(input: string, options: ChunkOptions = {}): string[] {
  const max = options.max ?? 4000;
  if (input.length <= (options.hardLimit ?? max)) return [input];

  const chunks: string[] = [];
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
