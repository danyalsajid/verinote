// Parsing and writing transcript files. Pure functions: no file or network access.
//
// File format:
//   PATIENT_ID: P001
//   PATIENT_NAME: ...
//   DATE: 2026-02-10
//   TYPE: face-to-face
//   ---
//   DOCTOR: ...      <- line 1
//   PATIENT: ...     <- line 2

export type Speaker = "DOCTOR" | "PATIENT";

export interface Utterance {
  line: number; // 1 = first utterance after "---" (same numbering as eval-set.json)
  speaker: Speaker;
  text: string;
}

export interface TranscriptHeader {
  patientId: string;
  patientName: string;
  date: string;
  type: string;
}

export interface Transcript {
  header: TranscriptHeader;
  utterances: Utterance[];
}

export const PATIENT_ID_PATTERN = /^P\d{3}$/;
export const CONSULT_ID_PATTERN = /^consult-\d{3}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function parseTranscript(content: string): Transcript {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const separator = lines.indexOf("---");
  if (separator === -1) throw new Error("Transcript has no '---' separator line");

  const header = parseHeader(lines.slice(0, separator));
  const utterances: Utterance[] = [];

  for (const raw of lines.slice(separator + 1)) {
    if (raw.trim() === "") continue; // ignore blank lines (e.g. trailing newline)
    const lineNumber = utterances.length + 1;
    const match = /^(DOCTOR|PATIENT):\s?(.*)$/.exec(raw);
    // Error messages give the line number only, never the content (may contain identifiers).
    if (!match) throw new Error(`Utterance line ${lineNumber} must start with DOCTOR: or PATIENT:`);
    utterances.push({ line: lineNumber, speaker: match[1] as Speaker, text: match[2] });
  }

  return { header, utterances };
}

function parseHeader(lines: string[]): TranscriptHeader {
  const fields = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0) fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }

  const patientId = fields.get("PATIENT_ID") ?? "";
  const date = fields.get("DATE") ?? "";
  if (!PATIENT_ID_PATTERN.test(patientId)) throw new Error("Header PATIENT_ID must look like P001");
  if (!DATE_PATTERN.test(date)) throw new Error("Header DATE must look like 2026-02-10");

  return {
    patientId,
    // Raw files mark names "(fictional)"; that marker isn't part of the name.
    patientName: (fields.get("PATIENT_NAME") ?? "").replace(/\s*\(fictional\)\s*$/i, ""),
    date,
    type: fields.get("TYPE") ?? "",
  };
}

export function serializeTranscript(t: Transcript): string {
  const head = [
    `PATIENT_ID: ${t.header.patientId}`,
    `PATIENT_NAME: ${t.header.patientName}`,
    `DATE: ${t.header.date}`,
    `TYPE: ${t.header.type}`,
    "---",
  ];
  const body = t.utterances.map((u) => `${u.speaker}: ${u.text}`);
  return [...head, ...body].join("\n") + "\n";
}
