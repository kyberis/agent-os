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
export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Escape every MarkdownV2 special character. Safe for arbitrary user text. */
export function escapeMarkdownV2(input: string): string {
  if (!input) return "";
  return input.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
}

/**
 * CommonMark to Telegram HTML.
 *
 * Chat models emphasise with `**bold**` / `_italic_` / `` `code` `` however
 * firmly the system prompt asks them not to, and with `parse_mode: "HTML"`
 * Telegram renders those markers literally.
 */
export function markdownToTelegramHtml(input: string): string {
  if (!input) return "";

  const tokens = input.split(
    /(\*\*[\s\S]+?\*\*|__[\s\S]+?__|`[^`\n]+`|(?<![*_\w])[*_][^*_\n]+?[*_](?![*_\w]))/g,
  );

  return tokens
    .map((part) => {
      if (!part) return "";

      const strong = /^(?:\*\*([\s\S]+?)\*\*|__([\s\S]+?)__)$/.exec(part);
      if (strong) return `<b>${escapeHtml(strong[1] ?? strong[2] ?? "")}</b>`;

      const code = /^`([^`\n]+)`$/.exec(part);
      if (code) return `<code>${escapeHtml(code[1] ?? "")}</code>`;

      const emphasis = /^([*_])([^*_\n]+?)\1$/.exec(part);
      if (emphasis) return `<i>${escapeHtml(emphasis[2] ?? "")}</i>`;

      return escapeHtml(part);
    })
    .join("");
}

/**
 * CommonMark to Telegram MarkdownV2.
 *
 * Strategy: replace each formatted span with a sentinel holding the
 * already-rendered MarkdownV2, escape whatever is left, then restore the
 * sentinels. The sentinel boundaries are control characters because MarkdownV2
 * never escapes them and they do not occur in model output.
 */
export function markdownToTelegramMarkdownV2(input: string): string {
  if (!input) return "";

  let text = input.replace(/\r\n/g, "\n");
  const tokens: string[] = [];
  const OPEN = "\u0001";
  const CLOSE = "\u0002";
  const push = (replacement: string): string => {
    const i = tokens.length;
    tokens.push(replacement);
    return `${OPEN}${i}${CLOSE}`;
  };

  const escapeCode = (s: string): string => s.replace(/([`\\])/g, "\\$1");
  const escapeInner = (s: string): string =>
    s.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");

  // Fenced code first, so emphasis inside a block is not interpreted.
  text = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_m, lang: string, body: string) => {
    const safe = escapeCode(body.replace(/\n+$/, ""));
    return push(lang ? `\`\`\`${lang}\n${safe}\n\`\`\`` : `\`\`\`\n${safe}\n\`\`\``);
  });

  text = text.replace(/`([^`\n]+)`/g, (_m, body: string) => push(`\`${escapeCode(body)}\``));

  text = text.replace(/\[([^\]\n]+)\]\(([^()\s]+)\)/g, (_m, label: string, url: string) => {
    const safeUrl = url.replace(/([\\)])/g, "\\$1");
    return push(`[${escapeInner(label)}](${safeUrl})`);
  });

  // Headings become bold. Models often also wrap the heading in `**`, which
  // would otherwise survive the sentinel round-trip as visible asterisks.
  text = text.replace(/^(#{1,6})[ \t]+(.+?)[ \t]*$/gm, (_m, _hashes: string, body: string) => {
    const stripped = body
      .replace(/^\*\*([\s\S]+)\*\*$/, "$1")
      .replace(/^__([\s\S]+)__$/, "$1");
    return push(`*${escapeInner(stripped)}*`);
  });

  text = text.replace(/\*\*([^\n*]+?)\*\*/g, (_m, body: string) => push(`*${escapeInner(body)}*`));
  text = text.replace(/__([^\n_]+?)__/g, (_m, body: string) => push(`*${escapeInner(body)}*`));

  // The \u0001 in these classes is the sentinel opener, excluded so an
  // already-substituted span is not re-read as an italic delimiter.
  /* eslint-disable no-control-regex */
  text = text.replace(
    /(^|[^*\w\u0001])\*(?=\S)([^\n*]+?)(?<=\S)\*(?!\w)/g,
    (_m, pre: string, body: string) => `${pre}${push(`_${escapeInner(body)}_`)}`,
  );
  text = text.replace(
    /(^|[^_\w\u0001])_(?=\S)([^\n_]+?)(?<=\S)_(?!\w)/g,
    (_m, pre: string, body: string) => `${pre}${push(`_${escapeInner(body)}_`)}`,
  );
  /* eslint-enable no-control-regex */

  text = text.replace(/^([ \t]*)[-*•][ \t]+/gm, (_m, indent: string) => `${indent}${push("• ")}`);
  text = text.replace(/^>[ \t]?/gm, () => push(">"));

  text = text.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");

  // A token can contain another sentinel (a link inside a heading), so restore
  // until the string stops changing.
  const sentinel = new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g");
  let previous = "";
  while (previous !== text) {
    previous = text;
    text = text.replace(sentinel, (_m, i: string) => tokens[Number(i)] ?? "");
  }
  return text;
}

/**
 * Strip CommonMark markers for text-to-speech and other plain-text consumers.
 * Bullets keep a leading dash so the spoken cadence stays natural.
 */
export function stripMarkdown(input: string): string {
  if (!input) return "";
  let text = input.replace(/\r\n/g, "\n");
  text = text.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, "$1");
  text = text.replace(/`([^`\n]+)`/g, "$1");
  text = text.replace(/\[([^\]\n]+)\]\(([^()\s]+)\)/g, "$1");
  text = text.replace(/^#{1,6}[ \t]+/gm, "");
  text = text.replace(/\*\*([\s\S]+?)\*\*/g, "$1");
  text = text.replace(/__([\s\S]+?)__/g, "$1");
  // Word-boundary guarded so `snake_case_thing` survives intact.
  text = text.replace(/(?<![*_\w])[*_]([^*_\n]+?)[*_](?![*_\w])/g, "$1");
  text = text.replace(/^[ \t]*[-*•][ \t]+/gm, "- ");
  text = text.replace(/^>[ \t]?/gm, "");
  text = text.replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

/** Pull `![alt](url)` images out of the body so they can go out as native media. */
export function extractImages(input: string): {
  text: string;
  images: { alt: string; url: string }[];
} {
  const images: { alt: string; url: string }[] = [];
  const text = input.replace(/!\[([^\]]*)\]\(([^()\s]+)\)/g, (_m, alt: string, url: string) => {
    images.push({ alt, url });
    return "";
  });
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), images };
}
