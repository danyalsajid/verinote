// Evaluation, retrieval part: does search find the evidence line, how high is it ranked,
// and does it ever return another patient's records?
//
// Run: npm run eval        (needs Postgres with the index built; no AI provider yet)
// Every run is saved to eval/results/ with a timestamp so runs can be compared.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { config } from "../src/config.js";
import { closePool, type SearchHit } from "../src/db.js";
import { retrieve } from "../src/rag.js";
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
  trap_source?: { patient_id: string; consult_id: string; line: number };
}

/** 1-based rank of the first hit that contains any evidence line, or null if none does. */
export function evidenceRank(hits: SearchHit[], evidence: Evidence[]): number | null {
  const index = hits.findIndex((h) =>
    evidence.some((e) => h.consultId === e.consult_id && e.line >= h.lineStart && e.line <= h.lineEnd),
  );
  return index === -1 ? null : index + 1;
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

  const perQuestion = [];
  for (const q of questions) {
    const hits = await retrieve(q.patient_id, q.question, FETCH_K);
    const leaked = hits.filter((h) => h.patientId !== q.patient_id).length;
    const trapRetrieved = q.trap_source ? hits.some((h) => h.consultId === q.trap_source!.consult_id) : false;
    perQuestion.push({
      id: q.id,
      type: q.type,
      patient_id: q.patient_id,
      rank: q.type === "answerable" ? evidenceRank(hits, q.evidence) : null,
      top_similarity: hits[0]?.similarity ?? null,
      leaked_chunks: leaked,
      trap_source_retrieved: trapRetrieved,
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

  const summary = {
    timestamp: new Date().toISOString(),
    stage: "retrieval",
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

  console.log("\n  Evidence rank per answerable question (- = not in top 10):");
  console.log("  " + answerable.map((r) => `${r.id}:${r.rank ?? "-"}`).join("  "));
  const misses = answerable.filter((r) => r.rank === null || r.rank > 1);
  if (misses.length) {
    console.log("\n  Not ranked #1 (top 3 shown):");
    for (const r of misses) console.log(`   ${r.id} rank=${r.rank ?? "-"}  ${r.top3.join(" | ")}`);
  }

  await mkdir("eval/results", { recursive: true });
  const file = `eval/results/retrieval-${summary.timestamp.replace(/[:.]/g, "-")}.json`;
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
