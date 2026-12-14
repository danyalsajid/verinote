// Retrieval for "Ask about this patient". (The answer-generation part comes in a later phase.)

import { config } from "./config.js";
import { countRowsWithOtherModel, searchChunks, type SearchHit } from "./db.js";
import { embedOne } from "./embeddings.js";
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
