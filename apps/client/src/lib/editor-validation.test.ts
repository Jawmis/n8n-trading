import { describe, expect, test } from "bun:test";
import { validateEditorNode } from "./editor-validation";

describe("workflow editor validation", () => {
  test("requires a positive timer interval", () => {
    expect(validateEditorNode("timer", { time: 0 })).toContain("greater than zero");
    expect(validateEditorNode("timer", { time: 60 })).toBeNull();
  });

  test("timer run limits accept bounded integers and unlimited repetition", () => {
    expect(validateEditorNode("timer", { time: 10, maxRuns: 6 })).toBeNull();
    for (const maxRuns of [0, -1, 1.5, 101, NaN]) {
      expect(validateEditorNode("timer", { time: 10, maxRuns })).toContain("Run limit");
    }
  });

  test("requires a positive trading quantity without requiring a paper credential", () => {
    const metadata = { type: "LONG" as const, symbol: "BTC" as const, qty: 0 };
    expect(validateEditorNode("lighter", metadata)).toContain("Quantity");
    expect(validateEditorNode("lighter", { ...metadata, qty: 1 })).toBeNull();
  });

  test("requires a positive price trigger price", () => {
    expect(validateEditorNode("price-trigger", { asset: "BTC", price: 0, decimals: 0 })).toContain("greater than zero");
    expect(validateEditorNode("price-trigger", { asset: "BTC", price: 100, decimals: 0 })).toBeNull();
  });
});
