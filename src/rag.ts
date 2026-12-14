// "Ask about this patient": retrieve records (patient filter in SQL), then answer with citations.

import { config } from "./config.js";
import { countRowsWithOtherModel, searchChunks, type SearchHit } from "./db.js";
import { embedOne } from "./embeddings.js";
import { generateJson } from "./generate-json.js";
import type { Message } from "./llm.js";
import { PATIENT_ID_PATTERN } from "./transcript.js";

export const MAX_K = 50;
export const MAX_QUESTION_LENGTH = 500;

/** Check inputs BEFORE touching the model or database. Throws on anything unexpected. */
export function validateRetrieveInput(patientId: unknown, question: unknown, k: unknown): void {
  if (typeof patientId !== "string" || !PATIENT_ID_PATTERN.test(patientId)) {
    throw new Error("patientId must look like P001");
  }
  if (typeof question !== "string" || question.trim() === "" || question.length > MAX_QUESTION_LENGTH) {
    throw new Error(`question must be 1-${MAX_QUESTION_LENGTH} characters`);
  }
  if (typeof k !== "number" || !Number.isInteger(k) || k < 1 || k > MAX_K) {
    throw new Error(`k must be a whole number from 1 to ${MAX_K}`);
  }
}

let modelChecked = false;

/** Refuse to search if the index was built with a different embedding model. */
async function assertIndexMatchesModel(): Promise<void> {
  if (modelChecked) return;
  if ((await countRowsWithOtherModel()) > 0) {
    throw new Error("Index was built with a different embedding model. Run: npm run index");
  }
  modelChecked = true;
}

/** Top-k chunks for one patient's question, most similar first. */
export async function retrieve(patientId: string, question: string, k: number = config.topK): Promise<SearchHit[]> {
  validateRetrieveInput(patientId, question, k);
  await assertIndexMatchesModel();
  return searchChunks(patientId, await embedOne(question), k);
}

// ---------------- Answering ("Ask about this patient") ----------------

export const NOT_FOUND = "Not found in this patient's records.";

export interface Citation { date: string; line: number }
export interface Answer { answer: string; citations: Citation[] }

export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string" },
    citations: {
      type: "array",
      items: { type: "object", properties: { date: { type: "string" }, line: { type: "integer" } }, required: ["date", "line"] },
    },
  },
  required: ["answer", "citations"],
};

const ANSWER_SYSTEM = `You answer a clinician's question about ONE patient using ONLY the records given.
Each record line starts with [date, line N].
Rules:
- Answer briefly and factually from the records. Do not guess, diagnose or advise.
- Cite every record line you used in "citations" as {"date": "YYYY-MM-DD", "line": N}.
- If the records do not contain the answer, reply exactly: {"answer": "${NOT_FOUND}", "citations": []}
Reply with JSON only.`;

/** Turn search hits into numbered lines, oldest consultation first, each line once. */
export function formatRecords(hits: SearchHit[]): string {
  const seen = new Map<string, { date: string; consultId: string; line: number; text: string }>();
  for (const h of hits) {
    h.text.split("\n").forEach((text, i) => {
      const line = h.lineStart + i;
      seen.set(`${h.consultId}:${line}`, { date: h.consultDate, consultId: h.consultId, line, text });
    });
  }
  return [...seen.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.consultId.localeCompare(b.consultId) || a.line - b.line)
    .map((r) => `[${r.date}, line ${r.line}] ${r.text}`)
    .join("\n");
}

/** Problems with an answer: wrong shape, or citations to lines we didn't give the model. */
export function validateAnswer(value: unknown, allowed: Set<string>): string[] {
  const v = value as Partial<Answer>;
  if (typeof v?.answer !== "string" || v.answer.trim() === "") return ["no answer text"];
  if (!Array.isArray(v.citations)) return ["citations is not a list"];
  if (v.answer.trim() === NOT_FOUND) return v.citations.length ? ["'not found' must have no citations"] : [];
  if (v.citations.length === 0) return ["answer has no citations"];
  const bad = v.citations.filter((c) => !allowed.has(`${c?.date}:${c?.line}`));
  return bad.length ? [`${bad.length} citation(s) to lines not in the records`] : [];
}

export async function answer(patientId: string, question: string, k: number = config.topK) {
  const hits = await retrieve(patientId, question, k);
  if (hits.length === 0) return { answer: NOT_FOUND, citations: [], hits, attempts: 0 };

  const records = formatRecords(hits);
  const allowed = new Set(
    hits.flatMap((h) => h.text.split("\n").map((_, i) => `${h.consultDate}:${h.lineStart + i}`)),
  );
  const messages: Message[] = [
    { role: "system", content: ANSWER_SYSTEM },
    // Changing content last.
    { role: "user", content: `Records (oldest first):\n${records}\n\nQuestion: ${question}` },
  ];
  const result = await generateJson<Answer>(messages, ANSWER_SCHEMA, (v) => validateAnswer(v, allowed), 300);
  const a = result.value;
  return { answer: a.answer.trim(), citations: a.citations, hits, attempts: result.attempts };
}

/** "naproxen 500mg twice a day (2026-03-03, line 21)" */
export function formatAnswer(a: Answer): string {
  if (a.answer === NOT_FOUND) return a.answer;
  return `${a.answer} ${a.citations.map((c) => `(${c.date}, line ${c.line})`).join(" ")}`;
}
