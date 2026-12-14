// Hallucination checker: is every note point backed by the transcript lines it cites?
//
// For each point, in order:
//   1. Citations exist?                      no  -> ❌ unsupported
//   2. Every number in the point is in the cited lines ("three" = 3, "twice" = 2)?  no -> ❌
//   3. Meaning: embedding similarity between the point and its cited lines
//        >= pass threshold -> ✅ supported
//        <  fail threshold -> ❌ unsupported
//        in between        -> borderline: ask the LLM judge (only these, to save calls);
//                             judge yes -> ✅, judge no or error -> ⚠️ check
//   + If another line matches much better than the cited ones: hint "better match: line N".
// Plus a completeness check: allergies, regular medications, safety-netting advice.
//
// Run: npm run check -- consult-001     (or --all; writes data/safe/notes/<id>.check.json)

import { readFile, writeFile } from "node:fs/promises";
import { config } from "./config.js";
import { embed } from "./embeddings.js";
import { generateJson } from "./generate-json.js";
import { SECTIONS, type NotePoint, type SoapNote } from "./generate-note.js";
import { CONSULT_ID_PATTERN, parseTranscript, type Transcript } from "./transcript.js";

export type Status = "supported" | "check" | "unsupported"; // ✅ ⚠️ ❌

export interface PointCheck {
  section: string;
  index: number;
  status: Status;
  similarity: number | null;
  missingNumbers: string[];
  betterMatch: number | null; // a line number, or null
  judge: "supported" | "unsupported" | "error" | null; // null = not asked
  reasons: string[];
}

export interface CompletenessItem { topic: string; mentionedOnLines: number[]; captured: boolean }

export interface NoteCheck { points: PointCheck[]; completeness: CompletenessItem[] }

// ---------------- Numbers ----------------

const WORDS: Record<string, number> = {
  zero: 0, one: 1, once: 1, single: 1, two: 2, twice: 2, both: 2, three: 3, thrice: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, fortnight: 14,
};

/** All numbers in a text, as strings: "100mg twice" -> ["100", "2"]. "38.2" stays "38.2". */
export function extractNumbers(text: string): string[] {
  const found: string[] = [];
  for (const m of text.toLowerCase().matchAll(/\d+(?:\.\d+)?|[a-z]+/g)) {
    const token = m[0];
    if (/^\d/.test(token)) found.push(String(Number(token)));
    else if (token in WORDS) found.push(String(WORDS[token]));
  }
  return found;
}

/** Numbers in the point that don't appear in the cited lines (as digits or words). */
export function missingNumbers(point: string, citedText: string): string[] {
  const available = new Set(extractNumbers(citedText));
  // "for a week" means one week: in the transcript, "a"/"an" can stand for 1.
  if (/\ban?\b/i.test(citedText)) available.add("1");
  return [...new Set(extractNumbers(point))].filter((n) => !available.has(n));
}

// ---------------- Completeness ----------------

const TOPICS: { topic: string; pattern: RegExp }[] = [
  { topic: "allergies", pattern: /\ballerg/i },
  { topic: "regular medications", pattern: /\b(tablets?|medications?|regular(ly)?|already (on|taking)|getting on with the)\b/i },
  {
    topic: "safety-netting advice",
    pattern: /\b(call back|ring 111|999|come back|contact (us|the surgery)|book an appointment|if (it|you|things|symptoms)\b[^.]*\b(worse|again|develop|not (better|improving)|aren't improving))/i,
  },
];

export function checkCompleteness(t: Transcript, note: SoapNote): CompletenessItem[] {
  const cited = new Set(SECTIONS.flatMap((s) => note[s].flatMap((p) => p.lines)));
  const noteText = SECTIONS.flatMap((s) => note[s].map((p) => p.text)).join("\n");
  return TOPICS.flatMap(({ topic, pattern }) => {
    const lines = t.utterances.filter((u) => pattern.test(u.text)).map((u) => u.line);
    if (lines.length === 0) return []; // not mentioned in the consultation: nothing to capture
    return [{ topic, mentionedOnLines: lines, captured: lines.some((l) => cited.has(l)) || pattern.test(noteText) }];
  });
}

// ---------------- Judge (borderline only) ----------------

const JUDGE_SCHEMA = { type: "object", properties: { supported: { type: "boolean" } }, required: ["supported"] };
const JUDGE_SYSTEM = `You check a clinical note against a transcript.
Answer {"supported": true} only if the transcript lines clearly state everything in the note point.
Answer {"supported": false} if the point adds, changes or contradicts anything. Reply with JSON only.`;

export async function judge(point: string, cited: string): Promise<"supported" | "unsupported" | "error"> {
  try {
    const r = await generateJson<{ supported: boolean }>(
      [
        { role: "system", content: JUDGE_SYSTEM },
        { role: "user", content: `Transcript lines:\n${cited}\n\nNote point: ${point}` },
      ],
      JUDGE_SCHEMA,
      (v) => (typeof (v as { supported?: unknown })?.supported === "boolean" ? [] : ["no boolean 'supported'"]),
      50,
    );
    return r.value.supported ? "supported" : "unsupported";
  } catch {
    return "error";
  }
}

// ---------------- Per point ----------------

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0); // vectors are normalised

/** Similarity of every point to every transcript line, computed in two embedding calls. */
export async function similarityMatrix(points: NotePoint[], t: Transcript): Promise<number[][]> {
  const [pointVecs, lineVecs] = await Promise.all([
    embed(points.map((p) => p.text)),
    embed(t.utterances.map((u) => u.text)),
  ]);
  return pointVecs.map((pv) => lineVecs.map((lv) => dot(pv, lv)));
}

/** Decide a point's status from the measurements (no model calls: easy to test). */
export function classify(
  point: NotePoint,
  lineCount: number,
  sims: number[], // similarity to each transcript line (index 0 = line 1)
  missing: string[],
  thresholds = config.checker,
): Omit<PointCheck, "section" | "index" | "judge"> & { borderline: boolean } {
  const reasons: string[] = [];
  const valid = point.lines.length > 0 && point.lines.every((l) => Number.isInteger(l) && l >= 1 && l <= lineCount);
  if (!valid) return { status: "unsupported", similarity: null, missingNumbers: [], betterMatch: null, reasons: ["citation missing or invalid"], borderline: false };

  const similarity = Math.max(...point.lines.map((l) => sims[l - 1]));
  const bestIndex = sims.indexOf(Math.max(...sims));
  const betterMatch =
    !point.lines.includes(bestIndex + 1) && sims[bestIndex] - similarity >= thresholds.betterMatchMargin ? bestIndex + 1 : null;
  if (betterMatch) reasons.push(`better match: line ${betterMatch}`);

  let status: Status = "check";
  let borderline = false;
  if (missing.length) {
    status = "unsupported";
    reasons.push(`number(s) not in cited lines: ${missing.join(", ")}`);
  } else if (similarity >= thresholds.similarityPass) {
    status = "supported";
  } else if (similarity < thresholds.similarityFail) {
    status = "unsupported";
    reasons.push(`low similarity to cited lines (${similarity.toFixed(2)})`);
  } else {
    borderline = true;
    reasons.push(`borderline similarity (${similarity.toFixed(2)})`);
  }
  return { status, similarity, missingNumbers: missing, betterMatch, reasons, borderline };
}

export async function checkNote(t: Transcript, note: SoapNote, options = { useJudge: config.checker.useJudge }): Promise<NoteCheck> {
  const flat = SECTIONS.flatMap((s) => note[s].map((p, index) => ({ section: s, index, point: p })));
  const matrix = await similarityMatrix(flat.map((f) => f.point), t);
  const textOf = (lines: number[]) =>
    lines.map((l) => t.utterances[l - 1]).filter(Boolean).map((u) => `${u.line} ${u.speaker}: ${u.text}`).join("\n");

  const points: PointCheck[] = [];
  for (const [i, { section, index, point }] of flat.entries()) {
    const cited = textOf(point.lines);
    const c = classify(point, t.utterances.length, matrix[i], missingNumbers(point.text, cited));
    let judgeResult: PointCheck["judge"] = null;
    let status = c.status;
    if (c.borderline) {
      if (options.useJudge) {
        judgeResult = await judge(point.text, cited);
        // A small judge model is too strict to be trusted with ❌: a "no" from it means ⚠️ (check).
        status = judgeResult === "supported" ? "supported" : "check";
        c.reasons.push(`judge: ${judgeResult}`);
      }
    }
    points.push({ section, index, status, similarity: c.similarity, missingNumbers: c.missingNumbers, betterMatch: c.betterMatch, judge: judgeResult, reasons: c.reasons });
  }
  return { points, completeness: checkCompleteness(t, note) };
}

export const STATUS_ICON: Record<Status, string> = { supported: "✅", check: "⚠️", unsupported: "❌" };

async function checkOne(consultId: string): Promise<void> {
  const t = parseTranscript(await readFile(`data/safe/${consultId}.txt`, "utf8"));
  const saved = JSON.parse(await readFile(`data/safe/notes/${consultId}.json`, "utf8"));
  const result = await checkNote(t, saved.note);
  await writeFile(`data/safe/notes/${consultId}.check.json`, JSON.stringify(result, null, 2) + "\n");
  console.log(`${consultId}:`);
  for (const p of result.points) {
    console.log(`  ${STATUS_ICON[p.status]} ${p.section}[${p.index}] ${p.reasons.join("; ")}`);
  }
  for (const c of result.completeness) {
    console.log(`  ${c.captured ? "✅" : "⚠️"} ${c.topic} (mentioned on line ${c.mentionedOnLines.join(", ")})${c.captured ? "" : ": not in note"}`);
  }
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  const ids = arg === "--all"
    ? ["001", "002", "003", "004", "005", "006"].map((n) => `consult-${n}`)
    : [arg];
  for (const id of ids) {
    if (!id || !CONSULT_ID_PATTERN.test(id)) throw new Error("Usage: npm run check -- consult-001   (or --all)");
    await checkOne(id);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: Error) => { console.error(`Check failed: ${err.message}`); process.exitCode = 1; });
}
