import { describe, it, expect } from "vitest";
import { validateRetrieveInput } from "../src/rag.js";
import { evidenceRank } from "../eval/evaluate.js";
import type { SearchHit } from "../src/db.js";

describe("validateRetrieveInput", () => {
  it("accepts good input", () => {
    expect(() => validateRetrieveInput("P001", "What allergies?", 5)).not.toThrow();
  });

  it.each([
    ["P1", "q", 5],
    ["P001' OR 1=1 --", "q", 5],
    ["../P001", "q", 5],
    [1, "q", 5],
    ["P001", "", 5],
    ["P001", "x".repeat(501), 5],
    ["P001", "q", 0],
    ["P001", "q", 51],
    ["P001", "q", 2.5],
  ])("rejects %j / %j / %j", (p, q, k) => {
    expect(() => validateRetrieveInput(p, q, k)).toThrow();
  });
});

describe("evidenceRank", () => {
  const hit = (consultId: string, lineStart: number, lineEnd: number) =>
    ({ consultId, lineStart, lineEnd }) as SearchHit;

  it("returns the 1-based rank of the first chunk containing the evidence line", () => {
    const hits = [hit("consult-001", 1, 2), hit("consult-001", 11, 12), hit("consult-002", 11, 12)];
    expect(evidenceRank(hits, [{ consult_id: "consult-001", line: 12 }])).toBe(2);
  });

  it("does not count the right line in the wrong consult", () => {
    expect(evidenceRank([hit("consult-002", 11, 12)], [{ consult_id: "consult-001", line: 12 }])).toBeNull();
  });
});
