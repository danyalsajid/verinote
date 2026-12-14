import { describe, it, expect } from "vitest";
import {
  KeyMap,
  countLeaks,
  findPatternSpans,
  isValidNhsNumber,
  presidioAnalyzer,
  redactText,
  resolveOverlaps,
  type Analyzer,
  type Span,
} from "../src/privacy.js";
import { redactTranscript } from "../src/ingest.js";
import { parseTranscript } from "../src/transcript.js";

// Fake Presidio that finds nothing: proves our own patterns work on their own.
const noAnalyzer: Analyzer = async () => [];

// Fake Presidio that only knows city names (like spaCy's LOCATION).
const cityAnalyzer: Analyzer = async (text) =>
  [...text.matchAll(/\b(Leeds|Manchester|Bristol)\b/g)].map((m) => ({
    type: "LOCATION" as const, start: m.index, end: m.index + m[0].length, score: 0.85, source: "fake",
  }));

async function redact(text: string, analyzer: Analyzer = noAnalyzer, names: string[] = []): Promise<string> {
  return redactText(text, new KeyMap(), names, analyzer);
}

describe("known identifiers are replaced", () => {
  it.each([
    ["Margaret Ellison, twelfth of March 1958.", "twelfth of March 1958"],
    ["Margaret Ellison, 12/03/1958.", "12/03/1958"],
    ["12th March 1958, 14 Fernhill Road.", "12th March 1958"],
    ["David Okafor, 4th of July 1979.", "4th of July 1979"],
    ["It's 485 777 3456.", "485 777 3456"],
    ["my mobile is 07700 900123.", "07700 900123"],
    ["Yes, 14 Fernhill Road, Leeds, LS6 3QT.", "14 Fernhill Road"],
    ["Yes, 14 Fernhill Road, Leeds, LS6 3QT.", "LS6 3QT"],
    ["Flat 3, 8 Rowan Street, Bristol, BS5 9JD.", "Flat 3, 8 Rowan Street"],
  ])("%s → removes %s", async (text, identifier) => {
    const out = await redact(text);
    expect(out).not.toContain(identifier);
    expect(out).toMatch(/\[[A-Z_]+_1\]/);
  });

  it("replaces the patient's own name from the header, including parts", async () => {
    const keys = new KeyMap();
    keys.seedName("Margaret Ellison"); // ingest does this from the header
    const out = await redactText("Ellison here, Margaret Ellison.", keys, ["Margaret Ellison", "Margaret", "Ellison"], noAnalyzer);
    expect(out).toBe("[PERSON_1] here, [PERSON_1].");
  });

  it("replaces cities found by the analyzer", async () => {
    expect(await redact("14 Fernhill Road, Leeds, LS6 3QT.", cityAnalyzer)).toBe("[ADDRESS_1], [LOCATION_1], [POSTCODE_1].");
  });
});

describe("clinical details are kept", () => {
  it.each([
    "I've had a cough for four days.",
    "It started since Sunday.",
    "My knee has been sore for three weeks.",
    "I had a temperature of 38.2 on Sunday.",
    "Call back or ring 111.",
    "Blood pressure was 158 over 94.",
    "Amlodipine 5 milligrams once a day for 28 days.",
    "I had a negative test last week.",
  ])("%s", async (text) => {
    expect(await redact(text)).toBe(text);
  });
});

describe("relatives", () => {
  it("catches a relative's name even if Presidio finds nothing", async () => {
    expect(await redact("My brother Graham had a heart attack at 62.")).toBe("My brother [PERSON_1] had a heart attack at 62.");
    expect(await redact("Thanks. My wife Chioma says I should see a physio too.")).toContain("My wife [PERSON_1] says");
  });
});

describe("resolveOverlaps", () => {
  const span = (start: number, end: number, score: number, source = "x"): Span => ({ type: "PERSON", start, end, score, source });

  it("keeps the higher-confidence detection", () => {
    expect(resolveOverlaps([span(0, 10, 0.6, "low"), span(5, 15, 0.9, "high")]).map((s) => s.source)).toEqual(["high"]);
  });

  it("on a tie, keeps the longer one", () => {
    expect(resolveOverlaps([span(0, 5, 0.9), span(0, 12, 0.9)])).toEqual([span(0, 12, 0.9)]);
  });

  it("keeps non-overlapping detections, sorted by position", () => {
    expect(resolveOverlaps([span(20, 25, 0.5), span(0, 5, 0.9)]).map((s) => s.start)).toEqual([0, 20]);
  });
});

describe("placeholders", () => {
  it("gives the same value the same placeholder, even with different spacing", async () => {
    const keys = new KeyMap();
    const a = await redactText("Call 07700 900123.", keys, [], noAnalyzer);
    const b = await redactText("Or 07700900123.", keys, [], noAnalyzer);
    expect(a).toBe("Call [PHONE_1].");
    expect(b).toBe("Or [PHONE_1].");
    expect(keys.entries).toEqual({ "[PHONE_1]": "07700 900123" });
  });

  it("keeps one patient's placeholders consistent across consults", async () => {
    const raw = (body: string) =>
      parseTranscript(`PATIENT_ID: P001\nPATIENT_NAME: Margaret Ellison (fictional)\nDATE: 2026-01-01\nTYPE: x\n---\n${body}\n`);
    const keys = new KeyMap();
    const first = await redactTranscript(raw("PATIENT: Margaret Ellison, 12/03/1958."), keys, noAnalyzer);
    const second = await redactTranscript(raw("PATIENT: Ellison, twelfth of March 1958."), keys, noAnalyzer);
    expect(first.header.patientName).toBe("[PERSON_1]");
    expect(first.utterances[0].text).toBe("[PERSON_1], [DATE_OF_BIRTH_1].");
    expect(second.utterances[0].text).toBe("[PERSON_1], [DATE_OF_BIRTH_2].");
  });
});

describe("leak guard", () => {
  it("counts a raw value left in the output", async () => {
    const keys = new KeyMap();
    await redactText("my brother Graham", keys, [], noAnalyzer);
    expect(countLeaks("Graham called today", keys)).toBe(1);
    expect(countLeaks("[PERSON_1] called today", keys)).toBe(0);
  });
});

describe("NHS checksum", () => {
  it("accepts a valid number and rejects an invalid one", () => {
    expect(isValidNhsNumber("943 476 5919")).toBe(true);
    expect(isValidNhsNumber("943 476 5918")).toBe(false);
  });

  it("scores valid NHS numbers higher", () => {
    expect(findPatternSpans("943 476 5919").find((s) => s.type === "NHS_NUMBER")?.score).toBe(0.95);
    expect(findPatternSpans("485 777 3456").find((s) => s.type === "NHS_NUMBER")?.score).toBe(0.6);
  });
});

describe("Presidio client", () => {
  it("fails with a helpful message and no text when Presidio is down", async () => {
    const analyzer = presidioAnalyzer("http://127.0.0.1:1/analyze");
    await expect(analyzer("Margaret Ellison")).rejects.toThrow(/Cannot reach Presidio.*--profile tools/);
    await expect(analyzer("Margaret Ellison")).rejects.not.toThrow(/Ellison/);
  });
});
