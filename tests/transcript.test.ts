import { describe, it, expect } from "vitest";
import { parseTranscript, serializeTranscript } from "../src/transcript.js";

const SAMPLE = `PATIENT_ID: P009
PATIENT_NAME: Test Person (fictional)
DATE: 2026-01-01
TYPE: telephone
---
DOCTOR: Hello.
PATIENT: Hi there.
`;

describe("parseTranscript", () => {
  it("numbers utterances from 1 after the separator", () => {
    const t = parseTranscript(SAMPLE);
    expect(t.utterances).toEqual([
      { line: 1, speaker: "DOCTOR", text: "Hello." },
      { line: 2, speaker: "PATIENT", text: "Hi there." },
    ]);
  });

  it("reads the header and drops the (fictional) marker", () => {
    const t = parseTranscript(SAMPLE);
    expect(t.header).toEqual({ patientId: "P009", patientName: "Test Person", date: "2026-01-01", type: "telephone" });
  });

  it("rejects a bad patient ID", () => {
    expect(() => parseTranscript(SAMPLE.replace("P009", "../etc"))).toThrow(/PATIENT_ID/);
  });

  it("rejects a bad utterance line without echoing its content", () => {
    const bad = SAMPLE.replace("PATIENT: Hi there.", "NURSE: secret-value");
    expect(() => parseTranscript(bad)).toThrow(/line 2/);
    expect(() => parseTranscript(bad)).not.toThrow(/secret-value/);
  });

  it("round-trips through serializeTranscript", () => {
    const t = parseTranscript(SAMPLE);
    expect(parseTranscript(serializeTranscript(t))).toEqual(t);
  });
});
