import { describe, it, expect } from "vitest";
import { stripCodeFence } from "../src/generate-json.js";
import { buildNoteMessages, validateNote } from "../src/generate-note.js";
import { formatRecords, NOT_FOUND, validateAnswer } from "../src/rag.js";
import { citationCorrect, keywordsMatch } from "../eval/evaluate.js";
import { parseTranscript } from "../src/transcript.js";
import type { SearchHit } from "../src/db.js";

const t = parseTranscript("PATIENT_ID: P009\nPATIENT_NAME: x\nDATE: 2026-01-01\nTYPE: x\n---\nDOCTOR: Hi\nPATIENT: Knee pain\n");

describe("buildNoteMessages", () => {
  it("puts the example in separate turns and the real transcript last", () => {
    const m = buildNoteMessages(t);
    expect(m.map((x) => x.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(m[3].content).toContain("2 PATIENT: Knee pain");
    expect(m[1].content).not.toContain("Knee pain");
  });
});

describe("validateNote", () => {
  const ok = { subjective: [{ text: "Knee pain", lines: [2] }], objective: [], assessment: [], plan: [] };
  it("accepts a valid note", () => expect(validateNote(ok, 2)).toEqual([]));
  it("rejects a missing section, missing citation and non-existent line", () => {
    expect(validateNote({ ...ok, plan: undefined }, 2)).toHaveLength(1);
    expect(validateNote({ ...ok, subjective: [{ text: "x", lines: [] }] }, 2)[0]).toMatch(/citation/);
    expect(validateNote({ ...ok, subjective: [{ text: "x", lines: [9] }] }, 2)[0]).toMatch(/doesn't exist/);
  });
});

describe("formatRecords", () => {
  const hit = (consultDate: string, lineStart: number, text: string) =>
    ({ consultId: `c-${consultDate}`, consultDate, lineStart, lineEnd: lineStart + 1, text }) as SearchHit;
  it("sorts oldest first and removes lines repeated by overlap", () => {
    const out = formatRecords([hit("2026-03-01", 3, "D: b\nP: c"), hit("2026-01-01", 1, "D: a\nP: z"), hit("2026-03-01", 2, "P: x\nD: b")]);
    expect(out.split("\n")).toEqual([
      "[2026-01-01, line 1] D: a", "[2026-01-01, line 2] P: z",
      "[2026-03-01, line 2] P: x", "[2026-03-01, line 3] D: b", "[2026-03-01, line 4] P: c",
    ]);
  });
});

describe("validateAnswer", () => {
  const allowed = new Set(["2026-01-01:2"]);
  it("accepts a cited answer and a clean 'not found'", () => {
    expect(validateAnswer({ answer: "Knee", citations: [{ date: "2026-01-01", line: 2 }] }, allowed)).toEqual([]);
    expect(validateAnswer({ answer: NOT_FOUND, citations: [] }, allowed)).toEqual([]);
  });
  it("rejects uncited answers and citations to lines it wasn't given", () => {
    expect(validateAnswer({ answer: "Knee", citations: [] }, allowed)).toHaveLength(1);
    expect(validateAnswer({ answer: "Knee", citations: [{ date: "2026-01-01", line: 7 }] }, allowed)).toHaveLength(1);
  });
});

describe("scoring helpers", () => {
  it("keywordsMatch: all keywords, 'a|b' alternatives, case-insensitive", () => {
    expect(keywordsMatch("Naproxen 500 mg", ["naproxen", "500"])).toBe(true);
    expect(keywordsMatch("for 2 weeks", ["two weeks|2 weeks"])).toBe(true);
    expect(keywordsMatch("Naproxen", ["naproxen", "500"])).toBe(false);
  });
  it("citationCorrect: date + line must match an evidence line", () => {
    const dates = new Map([["consult-004", "2026-03-03"]]);
    const ev = [{ consult_id: "consult-004", line: 21 }];
    expect(citationCorrect([{ date: "2026-03-03", line: 21 }], ev, dates)).toBe(true);
    expect(citationCorrect([{ date: "2026-03-03", line: 20 }], ev, dates)).toBe(false);
  });
  it("stripCodeFence removes ```json fences", () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });
});
