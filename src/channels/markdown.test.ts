import { describe, expect, it } from "vitest";

import {
  escapeHtml,
  escapeMarkdownV2,
  extractImages,
  markdownToTelegramHtml,
  markdownToTelegramMarkdownV2,
  stripMarkdown,
} from "./markdown.js";

describe("escapeHtml", () => {
  it("escapes the three HTML chars", () => {
    expect(escapeHtml("<b>x & y</b>")).toBe("&lt;b&gt;x &amp; y&lt;/b&gt;");
  });
});

describe("markdownToTelegramHtml", () => {
  it("converts double-asterisk bold", () => {
    expect(markdownToTelegramHtml("**Listo!** Guardé tu nota.")).toBe(
      "<b>Listo!</b> Guardé tu nota.",
    );
  });

  it("converts double-underscore bold", () => {
    expect(markdownToTelegramHtml("__Marry__, 'tis done")).toBe("<b>Marry</b>, 'tis done");
  });

  it("converts single-delimiter italic", () => {
    expect(markdownToTelegramHtml("Tag: *idea*")).toBe("Tag: <i>idea</i>");
    expect(markdownToTelegramHtml("hint _here_")).toBe("hint <i>here</i>");
  });

  it("leaves intra-word underscores alone", () => {
    expect(markdownToTelegramHtml("snake_case_thing")).toBe("snake_case_thing");
  });

  it("converts inline code", () => {
    expect(markdownToTelegramHtml("call `saveNote` next")).toBe(
      "call <code>saveNote</code> next",
    );
  });

  it("escapes raw HTML outside and inside markup", () => {
    expect(markdownToTelegramHtml("a <b> & c > d")).toBe("a &lt;b&gt; &amp; c &gt; d");
    expect(markdownToTelegramHtml("**a<b>c**")).toBe("<b>a&lt;b&gt;c</b>");
  });

  it("leaves an unmatched asterisk alone", () => {
    expect(markdownToTelegramHtml("2 * 3 = 6")).toBe("2 * 3 = 6");
  });

  it("returns empty for empty input", () => {
    expect(markdownToTelegramHtml("")).toBe("");
  });
});

describe("markdownToTelegramMarkdownV2", () => {
  it("escapes every reserved character in plain text", () => {
    expect(escapeMarkdownV2("a.b-c!")).toBe("a\\.b\\-c\\!");
  });

  it("renders bold as a single asterisk pair", () => {
    expect(markdownToTelegramMarkdownV2("**Total**")).toBe("*Total*");
  });

  it("turns headings into bold without leaking asterisks", () => {
    expect(markdownToTelegramMarkdownV2("### **Adobe**")).toBe("*Adobe*");
  });

  it("keeps links clickable with an escaped label", () => {
    expect(markdownToTelegramMarkdownV2("[Q3 report](https://x.test/a)")).toBe(
      "[Q3 report](https://x.test/a)",
    );
  });

  it("does not interpret emphasis inside fenced code", () => {
    expect(markdownToTelegramMarkdownV2("```\n**raw**\n```")).toBe("```\n**raw**\n```");
  });

  it("normalises bullets", () => {
    expect(markdownToTelegramMarkdownV2("- one\n- two")).toBe("• one\n• two");
  });

  it("escapes a bare period so Telegram accepts the message", () => {
    expect(markdownToTelegramMarkdownV2("Done.")).toBe("Done\\.");
  });
});

describe("stripMarkdown", () => {
  it("removes bold, italic and code markers", () => {
    expect(stripMarkdown("**Marry**, _milord_, `saveNote` is *done*.")).toBe(
      "Marry, milord, saveNote is done.",
    );
  });

  it("preserves intra-word underscores", () => {
    expect(stripMarkdown("snake_case_thing")).toBe("snake_case_thing");
  });

  it("keeps the label of a link and drops the url", () => {
    expect(stripMarkdown("see [the note](https://x.test/n)")).toBe("see the note");
  });

  it("returns empty for empty input", () => {
    expect(stripMarkdown("")).toBe("");
  });
});

describe("extractImages", () => {
  it("pulls images out of the body", () => {
    const { text, images } = extractImages("Here it is ![chart](https://x.test/c.png) enjoy");
    expect(images).toEqual([{ alt: "chart", url: "https://x.test/c.png" }]);
    expect(text).toBe("Here it is  enjoy");
  });

  it("leaves plain text untouched", () => {
    const { text, images } = extractImages("no images here");
    expect(images).toEqual([]);
    expect(text).toBe("no images here");
  });
});
