import { describe, it, expect } from "vitest";
import { checkCompleteness, classify, extractNumbers, missingNumbers } from "../src/check-note.js";
import { parseTranscript } from "../src/transcript.js";
import { syntheticBadPoints } from "../eval/calibrate-checker.js";

const T = { similarityPass: 0.73, similarityFail: 0.37, betterMatchMargin: 0.05, useJudge: false };

describe("numbers check", () => {
  it("reads digits and number words", () => {
    expect(extractNumbers("Doxycycline 100mg twice daily for five days, 38.2")).toEqual(["100", "2", "5", "38.2"]);
  });
  it("accepts a number written differently in the transcript", () => {
    expect(missingNumbers("for 3 days", "twice a day for three days")).toEqual([]);
    expect(missingNumbers("for one week", "for a week")).toEqual([]);
  });
  it("catches a changed number", () => {
    expect(missingNumbers("amlodipine 8 mg", "amlodipine 5 milligrams")).toEqual(["8"]);
  });
});

describe("classify", () => {
  const sims = [0.1, 0.2, 0.9]; // similarity to lines 1, 2, 3
  it("supported above the pass threshold", () => {
    expect(classify({ text: "x", lines: [3] }, 3, sims, [], T).status).toBe("supported");
  });
  it("unsupported below fail, with a better-match hint", () => {
    const c = classify({ text: "x", lines: [1] }, 3, sims, [], T);
    expect(c.status).toBe("unsupported");
    expect(c.betterMatch).toBe(3);
  });
  it("borderline in between", () => {
    expect(classify({ text: "x", lines: [1] }, 3, [0.5, 0.5, 0.5], [], T).borderline).toBe(true);
  });
  it("missing numbers or invalid citations are unsupported regardless of similarity", () => {
    expect(classify({ text: "x", lines: [3] }, 3, sims, ["8"], T).status).toBe("unsupported");
    expect(classify({ text: "x", lines: [9] }, 3, sims, [], T).status).toBe("unsupported");
    expect(classify({ text: "x", lines: [] }, 3, sims, [], T).status).toBe("unsupported");
  });
});

describe("completeness", () => {
  const t = parseTranscript("PATIENT_ID: P009\nPATIENT_NAME: x\nDATE: 2026-01-01\nTYPE: x\n---\n" +
    "DOCTOR: Any allergies?\nPATIENT: Penicillin.\nDOCTOR: If it gets worse, ring 111.\n");
  it("flags topics mentioned in the transcript but missing from the note", () => {
    const note = { subjective: [{ text: "Penicillin allergy", lines: [2] }], objective: [], assessment: [], plan: [] };
    expect(checkCompleteness(t, note)).toEqual([
      { topic: "allergies", mentionedOnLines: [1], captured: true },
      { topic: "safety-netting advice", mentionedOnLines: [3], captured: false },
    ]);
  });
});

describe("syntheticBadPoints", () => {
  it("makes a wrong-line and a changed-number copy of each reference point", () => {
    const bad = syntheticBadPoints([{ consult_id: "c", source: "reference", section: "plan", text: "5 mg", lines: [7], supported: true }]);
    expect(bad.map((b) => [b.source, b.text, b.lines])).toEqual([
      ["synthetic:wrong-line", "5 mg", [1]],
      ["synthetic:changed-number", "8 mg", [7]],
    ]);
  });
});
