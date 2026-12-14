// Draft a SOAP note from one pseudonymised transcript, with a line citation on every point.
// Documentation support only: the note records what was SAID; the clinician reviews it.
//
// Run: npm run note -- consult-001     (writes data/safe/notes/consult-001.json)

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { generateJson } from "./generate-json.js";
import type { Message } from "./llm.js";
import { CONSULT_ID_PATTERN, parseTranscript, type Transcript } from "./transcript.js";

export const SECTIONS = ["subjective", "objective", "assessment", "plan"] as const;
export interface NotePoint { text: string; lines: number[] }
export type SoapNote = Record<(typeof SECTIONS)[number], NotePoint[]>;

const pointSchema = {
  type: "array",
  items: {
    type: "object",
    properties: { text: { type: "string" }, lines: { type: "array", items: { type: "integer" } } },
    required: ["text", "lines"],
  },
};
export const NOTE_SCHEMA = {
  type: "object",
  properties: Object.fromEntries(SECTIONS.map((s) => [s, pointSchema])),
  required: [...SECTIONS],
};

// ---- Fixed content first (same for every call, so providers can cache it) ----
const SYSTEM = `You write draft SOAP notes from GP consultation transcripts for a clinician to review.
Rules:
- Use ONLY what is said in the transcript. Never add diagnoses, treatments or advice that were not said.
- Every point must cite the transcript line numbers it comes from in "lines".
- Keep numbers, doses and durations exactly as said.
- Keep placeholders like [PERSON_1] as they are. Skip identity checks (name, date of birth, NHS number, address).
- subjective = what the patient reports; objective = examination findings and observations;
  assessment = the clinician's stated impression; plan = what was agreed (prescriptions, referrals, follow-up).
- If a section has nothing, use an empty list.
Reply with JSON only.`;

// A made-up example, in its OWN chat turns, so its content can't leak into real notes.
const EXAMPLE_TRANSCRIPT = `1 DOCTOR: Hello, can you confirm your name?
2 PATIENT: [PERSON_1].
3 DOCTOR: What's the problem today?
4 PATIENT: A sore throat for four days, and I feel hot.
5 DOCTOR: Let me look. Your temperature is 37.9 and your tonsils are red but there's no pus.
6 PATIENT: Do I need antibiotics?
7 DOCTOR: It looks viral, so antibiotics won't help. Take paracetamol and come back if it's not better in a week.`;
const EXAMPLE_NOTE: SoapNote = {
  subjective: [{ text: "Sore throat for four days; feels hot.", lines: [4] }],
  objective: [{ text: "Temperature 37.9. Tonsils red, no pus.", lines: [5] }],
  assessment: [{ text: "Clinician's impression: likely viral.", lines: [7] }],
  plan: [
    { text: "No antibiotics. Paracetamol.", lines: [7] },
    { text: "Return if not better in a week.", lines: [7] },
  ],
};

export function numberedTranscript(t: Transcript): string {
  return t.utterances.map((u) => `${u.line} ${u.speaker}: ${u.text}`).join("\n");
}

export function buildNoteMessages(t: Transcript): Message[] {
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content: `Transcript:\n${EXAMPLE_TRANSCRIPT}` },
    { role: "assistant", content: JSON.stringify(EXAMPLE_NOTE) },
    // Changing content last.
    { role: "user", content: `Transcript:\n${numberedTranscript(t)}` },
  ];
}

/** Check the note's shape and that every cited line exists. Returns problems (no transcript text). */
export function validateNote(value: unknown, lineCount: number): string[] {
  if (typeof value !== "object" || value === null) return ["not an object"];
  const problems: string[] = [];
  for (const s of SECTIONS) {
    const points = (value as Record<string, unknown>)[s];
    if (!Array.isArray(points)) { problems.push(`${s} is not a list`); continue; }
    points.forEach((p, i) => {
      if (typeof p?.text !== "string" || p.text.trim() === "") problems.push(`${s}[${i}] has no text`);
      if (!Array.isArray(p?.lines) || p.lines.length === 0) problems.push(`${s}[${i}] has no citation`);
      else if (!p.lines.every((n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= lineCount)) {
        problems.push(`${s}[${i}] cites a line that doesn't exist`);
      }
    });
  }
  return problems;
}

export async function generateNote(t: Transcript) {
  const count = t.utterances.length;
  return generateJson<SoapNote>(buildNoteMessages(t), NOTE_SCHEMA, (v) => validateNote(v, count));
}

async function main(): Promise<void> {
  const consultId = process.argv[2];
  if (!consultId || !CONSULT_ID_PATTERN.test(consultId)) throw new Error("Usage: npm run note -- consult-001");
  const t = parseTranscript(await readFile(`data/safe/${consultId}.txt`, "utf8"));
  const started = Date.now();
  const result = await generateNote(t);
  await mkdir("data/safe/notes", { recursive: true });
  const file = `data/safe/notes/${consultId}.json`;
  await writeFile(file, JSON.stringify({ consult_id: consultId, provider: result.provider, model: result.model, note: result.value }, null, 2) + "\n");
  console.log(`${file}: ${SECTIONS.map((s) => `${s} ${result.value[s].length}`).join(", ")} ` +
    `(attempts ${result.attempts}, ${((Date.now() - started) / 1000).toFixed(0)}s, ${result.provider}/${result.model})`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: Error) => { console.error(`Note failed: ${err.message}`); process.exitCode = 1; });
}
