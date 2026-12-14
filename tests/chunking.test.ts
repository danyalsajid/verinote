import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { chunkTranscript } from "../src/chunking.js";
import { parseTranscript } from "../src/transcript.js";

const header = "PATIENT_ID: P009\nPATIENT_NAME: [PERSON_1]\nDATE: 2026-01-01\nTYPE: x\n---\n";

describe("chunkTranscript", () => {
  it("pairs each doctor question with the patient's answer", () => {
    const t = parseTranscript(header + "DOCTOR: Q1\nPATIENT: A1\nDOCTOR: Q2\nPATIENT: A2\n");
    expect(chunkTranscript(t)).toEqual([
      { lineStart: 1, lineEnd: 2, text: "DOCTOR: Q1\nPATIENT: A1" },
      { lineStart: 3, lineEnd: 4, text: "DOCTOR: Q2\nPATIENT: A2" },
    ]);
  });

  it("keeps consecutive lines from one speaker together", () => {
    const t = parseTranscript(header + "DOCTOR: a\nDOCTOR: b\nPATIENT: c\nPATIENT: d\nDOCTOR: e\n");
    expect(chunkTranscript(t).map((c) => [c.lineStart, c.lineEnd])).toEqual([[1, 4], [5, 5]]);
  });

  it("covers every line of every safe transcript exactly once", () => {
    for (const n of ["001", "002", "003", "004", "005", "006"]) {
      const t = parseTranscript(readFileSync(`data/safe/consult-${n}.txt`, "utf8"));
      const covered = chunkTranscript(t).flatMap((c) => Array.from({ length: c.lineEnd - c.lineStart + 1 }, (_, i) => c.lineStart + i));
      expect(covered).toEqual(t.utterances.map((u) => u.line));
    }
  });

  it("with overlap 1, adds the next line to each chunk", () => {
    const t = parseTranscript(header + "DOCTOR: Q1\nPATIENT: A1, and a question?\nDOCTOR: Reply\nPATIENT: ok\n");
    expect(chunkTranscript(t, 1)).toEqual([
      { lineStart: 1, lineEnd: 3, text: "DOCTOR: Q1\nPATIENT: A1, and a question?\nDOCTOR: Reply" },
      { lineStart: 3, lineEnd: 4, text: "DOCTOR: Reply\nPATIENT: ok" },
    ]);
  });
});
