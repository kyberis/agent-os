import { describe, expect, it } from "vitest";

import { chunkMessage } from "./chunk.js";

describe("chunkMessage", () => {
  it("returns a single chunk when under the limit", () => {
    expect(chunkMessage("hi", { max: 100 })).toEqual(["hi"]);
  });

  it("splits on newline boundaries when possible", () => {
    const input = "a".repeat(50) + "\n" + "b".repeat(60);
    const out = chunkMessage(input, { max: 80 });
    expect(out).toEqual(["a".repeat(50), "b".repeat(60)]);
  });

  it("prefers a paragraph boundary over a later line boundary", () => {
    const input = "a".repeat(60) + "\n\n" + "b".repeat(20) + "\n" + "c".repeat(60);
    expect(chunkMessage(input, { max: 90, preferParagraphs: true })[0]).toBe("a".repeat(60));
    expect(chunkMessage(input, { max: 90 })[0]).toBe(
      "a".repeat(60) + "\n\n" + "b".repeat(20),
    );
  });

  it("ignores a boundary in the front half rather than emitting a stub chunk", () => {
    const input = "a".repeat(20) + "\n\n" + "b".repeat(100);
    expect(chunkMessage(input, { max: 90, preferParagraphs: true })[0]).toHaveLength(90);
  });

  it("hard-cuts when no boundary sits in the back half of the window", () => {
    const out = chunkMessage("x".repeat(250), { max: 100 });
    expect(out).toHaveLength(3);
    expect(out[0]).toHaveLength(100);
  });

  it("never emits a chunk longer than the target", () => {
    const input = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    for (const chunk of chunkMessage(input, { max: 120 })) {
      expect(chunk.length).toBeLessThanOrEqual(120);
    }
  });

  it("keeps the whole text when a separate hard limit is not breached", () => {
    const input = "y".repeat(3800);
    expect(chunkMessage(input, { max: 3500, hardLimit: 4096 })).toEqual([input]);
  });

  it("splits at the target once the hard limit is breached", () => {
    const input = "y".repeat(5000);
    const out = chunkMessage(input, { max: 3500, hardLimit: 4096 });
    expect(out.length).toBeGreaterThan(1);
    expect(out[0]).toHaveLength(3500);
  });

  it("loses no content", () => {
    const input = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    expect(chunkMessage(input, { max: 90 }).join("\n")).toBe(input);
  });
});
