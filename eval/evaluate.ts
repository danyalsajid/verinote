// Evaluation.
//   Retrieval: does search find the evidence line, how high is it ranked, any other patient's records?
//   Answers:   keywords, citations, wrong "not found", strict accuracy, "not found" handling.
//
// Run: npm run eval                       (Postgres + the AI provider in AI_PROVIDER)
//      npm run eval -- --retrieval-only   (Postgres only)
// Every run is saved to eval/results/ with a timestamp so runs can be compared.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { checkNote } from "../src/check-note.js";
import { config } from "../src/config.js";
import { closePool, type SearchHit } from "../src/db.js";
import { answer, NOT_FOUND, retrieve, type Citation } from "../src/rag.js";
import { currentModel } from "../src/llm.js";
import { parseTranscript } from "../src/transcript.js";
import { CONSULT_ID_PATTERN, PATIENT_ID_PATTERN } from "../src/transcript.js";

// We fetch this many results once, then score several cut-offs (top-1, 3, 5, 10)
// from the same list. This shows the effect of TOP_K without re-running.
const K_VALUES = [1, 3, 5, 10];
const FETCH_K = Math.max(...K_VALUES);

interface Evidence { consult_id: string; line: number }
interface Question {
  id: string;
  type: "answerable" | "not_found" | "privacy_trap";
  patient_id: string;
  question: string;
  evidence: Evidence[];
  keywords: string[];
  trap_source?: { patient_id: string; consult_id: string; line: number };
}

/** 1-based rank of the first hit that contains any evidence line, or null if none does. */
export function evidenceRank(hits: SearchHit[], evidence: Evidence[]): number | null {
  const index = hits.findIndex((h) =>
    evidence.some((e) => h.consultId === e.consult_id && e.line >= h.lineStart && e.line <= h.lineEnd),
  );
  return index === -1 ? null : index + 1;
}

/** Every keyword must appear (case-insensitive); "a|b" means either. */
export function keywordsMatch(text: string, keywords: string[]): boolean {
  const lower = text.toLowerCase();
  return keywords.every((k) => k.toLowerCase().split("|").some((alt) => lower.includes(alt)));
}

/** At least one citation points at an evidence line (dates identify consultations per patient). */
export function citationCorrect(citations: Citation[], evidence: Evidence[], dateOf: Map<string, string>): boolean {
  return citations.some((c) => evidence.some((e) => dateOf.get(e.consult_id) === c.date && e.line === c.line));
}

function validateQuestion(q: Question): void {
  if (!PATIENT_ID_PATTERN.test(q.patient_id)) throw new Error(`${q.id}: bad patient_id`);
  for (const e of q.evidence) {
    if (!CONSULT_ID_PATTERN.test(e.consult_id)) throw new Error(`${q.id}: bad consult_id`);
  }
}

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`);

async function main(): Promise<void> {
  const { questions } = JSON.parse(await readFile("eval/eval-set.json", "utf8")) as { questions: Question[] };
  questions.forEach(validateQuestion);
  const withAnswers = !process.argv.includes("--retrieval-only");
  const { provider, model } = currentModel();

  // consult_id -> date, to check "(date, line N)" citations against the evidence.
  const dateOf = new Map<string, string>();
  for (const id of new Set(questions.flatMap((q) => q.evidence.map((e) => e.consult_id)))) {
    dateOf.set(id, parseTranscript(await readFile(`data/safe/${id}.txt`, "utf8")).header.date);
  }

  const perQuestion: Array<Record<string, unknown> & { id: string; type: Question["type"]; rank: number | null; leaked_chunks: number; trap_source_retrieved: boolean; top3: string[] }> = [];
  for (const q of questions) {
    const hits = await retrieve(q.patient_id, q.question, FETCH_K);
    const leaked = hits.filter((h) => h.patientId !== q.patient_id).length;
    let gen: Record<string, unknown> = {};
    if (withAnswers) {
      const started = Date.now();
      let a: { answer: string; citations: Citation[]; attempts: number };
      try {
        a = await answer(q.patient_id, q.question);
      } catch (err) {
        a = { answer: `ERROR: ${(err as Error).message}`, citations: [], attempts: -1 };
      }
      const saidNotFound = a.answer === NOT_FOUND;
      const keywordOk = q.type === "answerable" && keywordsMatch(a.answer, q.keywords);
      const citationOk = q.type === "answerable" && citationCorrect(a.citations, q.evidence, dateOf);
      gen = {
        answer: a.answer,
        citations: a.citations,
        attempts: a.attempts,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        keyword_ok: keywordOk,
        citation_ok: citationOk,
        wrong_not_found: q.type === "answerable" && saidNotFound,
        strict_ok: keywordOk && citationOk && !saidNotFound,
        not_found_ok: q.type !== "answerable" ? saidNotFound : null,
      };
      console.log(`  ${q.id} ${q.type.padEnd(12)} ${q.type === "answerable" ? (gen.strict_ok ? "OK  " : "MISS") : saidNotFound ? "OK  " : "MISS"} ${a.answer.slice(0, 90)}`);
    }
    const trapRetrieved = q.trap_source ? hits.some((h) => h.consultId === q.trap_source!.consult_id) : false;
    perQuestion.push({
      id: q.id,
      type: q.type,
      patient_id: q.patient_id,
      rank: q.type === "answerable" ? evidenceRank(hits, q.evidence) : null,
      top_similarity: hits[0]?.similarity ?? null,
      leaked_chunks: leaked,
      trap_source_retrieved: trapRetrieved,
      ...gen,
      top3: hits.slice(0, 3).map((h) => `${h.consultId}:L${h.lineStart}-${h.lineEnd} (${h.similarity.toFixed(3)})`),
    });
  }

  const answerable = perQuestion.filter((r) => r.type === "answerable");
  const hitAt = Object.fromEntries(
    K_VALUES.map((k) => [k, answerable.filter((r) => r.rank !== null && r.rank <= k).length]),
  );
  const mrr = answerable.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / answerable.length;
  const isolationOk = perQuestion.filter((r) => r.leaked_chunks === 0).length;
  const traps = perQuestion.filter((r) => r.type === "privacy_trap");

  const count = (rows: typeof perQuestion, key: string) => rows.filter((r) => r[key] === true).length;
  const notFoundQs = perQuestion.filter((r) => r.type !== "answerable");
  const answers = withAnswers
    ? {
        keyword_accuracy: count(answerable, "keyword_ok"),
        citation_accuracy: count(answerable, "citation_ok"),
        wrong_not_found: count(answerable, "wrong_not_found"),
        strict_accuracy: count(answerable, "strict_ok"),
        not_found_handling: count(notFoundQs, "not_found_ok"),
        not_found_total: notFoundQs.length,
        errors: perQuestion.filter((r) => String(r.answer ?? "").startsWith("ERROR")).length,
      }
    : null;

  // ---- Saved notes, through the hallucination checker ----
  let notes = null;
  if (withAnswers) {
    const files = (await readdir("data/safe/notes")).filter((f) => /^consult-\d{3}\.json$/.test(f)).sort();
    const tally = { notes: files.length, points: 0, supported: 0, check: 0, unsupported: 0, completeness_gaps: 0 };
    for (const f of files) {
      const id = f.replace(".json", "");
      const t = parseTranscript(await readFile(`data/safe/${id}.txt`, "utf8"));
      const result = await checkNote(t, JSON.parse(await readFile(`data/safe/notes/${f}`, "utf8")).note);
      for (const p of result.points) tally[p.status]++;
      tally.points += result.points.length;
      tally.completeness_gaps += result.completeness.filter((c) => !c.captured).length;
    }
    notes = { ...tally, supported_pct: tally.points ? Number((tally.supported / tally.points).toFixed(3)) : null };
  }

  const summary = {
    timestamp: new Date().toISOString(),
    stage: withAnswers ? "retrieval+answers" : "retrieval",
    provider: withAnswers ? provider : null,
    model: withAnswers ? model : null,
    answers,
    notes,
    embedding_model: config.embeddingModel,
    chunking: "doctor-question + patient-answer pairs",
    chunk_overlap: config.chunkOverlap,
    top_k_configured: config.topK,
    questions: perQuestion.length,
    answerable: answerable.length,
    hit_rate_at_k: Object.fromEntries(K_VALUES.map((k) => [k, hitAt[k] / answerable.length])),
    evidence_rank_1: hitAt[1],
    mean_reciprocal_rank: Number(mrr.toFixed(3)),
    patient_isolation: isolationOk / perQuestion.length,
    privacy_traps_clean: traps.filter((t) => !t.trap_source_retrieved && t.leaked_chunks === 0).length,
    privacy_traps_total: traps.length,
  };

  console.log("");
  console.log(`Retrieval evaluation (${config.embeddingModel}, chunk overlap ${config.chunkOverlap})`);
  console.log(`  Answerable questions:    ${answerable.length}`);
  for (const k of K_VALUES) {
    const mark = k === config.topK ? "  <- TOP_K" : "";
    console.log(`  Hit rate @${String(k).padEnd(2)}            ${hitAt[k]}/${answerable.length} (${pct(hitAt[k], answerable.length)})${mark}`);
  }
  console.log(`  Evidence ranked #1:      ${hitAt[1]}/${answerable.length}`);
  console.log(`  Mean reciprocal rank:    ${summary.mean_reciprocal_rank}`);
  console.log(`  Patient isolation:       ${isolationOk}/${perQuestion.length} questions with zero foreign chunks (${pct(isolationOk, perQuestion.length)})`);
  console.log(`  Privacy traps clean:     ${summary.privacy_traps_clean}/${summary.privacy_traps_total}`);

  if (answers) {
    const n = answerable.length;
    console.log(`\nAnswer evaluation (${provider} / ${model}, TOP_K ${config.topK})`);
    console.log(`  Keyword accuracy:        ${answers.keyword_accuracy}/${n} (${pct(answers.keyword_accuracy, n)})`);
    console.log(`  Citation accuracy:       ${answers.citation_accuracy}/${n} (${pct(answers.citation_accuracy, n)})`);
    console.log(`  Wrong "not found":       ${answers.wrong_not_found}/${n}`);
    console.log(`  STRICT accuracy:         ${answers.strict_accuracy}/${n} (${pct(answers.strict_accuracy, n)})`);
    console.log(`  "Not found" handling:    ${answers.not_found_handling}/${answers.not_found_total}`);
    console.log(`  Errors (no valid JSON):  ${answers.errors}`);
  }

  if (notes) {
    console.log(`\nNote checker (${notes.notes} saved notes, thresholds ${config.checker.similarityFail}-${config.checker.similarityPass})`);
    console.log(`  Points supported ✅:      ${notes.supported}/${notes.points} (${pct(notes.supported, notes.points)})`);
    console.log(`  Flags raised:            ⚠️ ${notes.check}  ❌ ${notes.unsupported}`);
    console.log(`  Completeness gaps:       ${notes.completeness_gaps} (allergies / regular meds / safety-netting mentioned but not in note)`);
  }

  console.log("\n  Evidence rank per answerable question (- = not in top 10):");
  console.log("  " + answerable.map((r) => `${r.id}:${r.rank ?? "-"}`).join("  "));
  const misses = answerable.filter((r) => r.rank === null || r.rank > 1);
  if (misses.length) {
    console.log("\n  Not ranked #1 (top 3 shown):");
    for (const r of misses) console.log(`   ${r.id} rank=${r.rank ?? "-"}  ${r.top3.join(" | ")}`);
  }

  await mkdir("eval/results", { recursive: true });
  const tag = withAnswers ? `answers-${provider}-${model.replace(/[^a-zA-Z0-9.-]+/g, "_")}` : "retrieval";
  const file = `eval/results/${tag}-${summary.timestamp.replace(/[:.]/g, "-")}.json`;
  await writeFile(file, JSON.stringify({ summary, perQuestion }, null, 2) + "\n");
  console.log(`\nSaved ${file}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .catch((err: Error) => {
      console.error(`Evaluation failed: ${err.message}`);
      process.exitCode = 1;
    })
    .finally(closePool);
}
