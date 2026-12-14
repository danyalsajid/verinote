// Index: data/safe/*.txt -> chunks -> embeddings -> Postgres.
// Reads ONLY pseudonymised data. Needs Postgres running; Presidio and AI are not needed.
//
// Run: npm run index      (safe to re-run: no duplicates)

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { chunkTranscript } from "./chunking.js";
import { closePool, deleteConsultsNotIn, ensureSchema, replaceConsultChunks } from "./db.js";
import { embed } from "./embeddings.js";
import { config } from "./config.js";
import { CONSULT_ID_PATTERN, parseTranscript } from "./transcript.js";

const SAFE_DIR = "data/safe";

async function main(): Promise<void> {
  await ensureSchema();

  const files = (await readdir(SAFE_DIR)).filter((f) => f.endsWith(".txt")).sort();
  const indexed: string[] = [];
  let totalChunks = 0;

  for (const file of files) {
    const consultId = path.basename(file, ".txt");
    if (!CONSULT_ID_PATTERN.test(consultId)) continue; // ignore unexpected file names

    const transcript = parseTranscript(await readFile(path.join(SAFE_DIR, file), "utf8"));
    const chunks = chunkTranscript(transcript, config.chunkOverlap);
    const vectors = await embed(chunks.map((c) => c.text));

    await replaceConsultChunks(
      consultId,
      chunks.map((c, i) => ({
        patientId: transcript.header.patientId,
        consultId,
        consultDate: transcript.header.date,
        consultType: transcript.header.type,
        lineStart: c.lineStart,
        lineEnd: c.lineEnd,
        text: c.text,
        embedding: vectors[i],
      })),
    );
    indexed.push(consultId);
    totalChunks += chunks.length;
    console.log(`${consultId} (${transcript.header.patientId}): ${chunks.length} chunks`);
  }

  const removed = await deleteConsultsNotIn(indexed);
  console.log(`Chunk overlap: ${config.chunkOverlap} line(s)`);
  console.log(`Indexed ${totalChunks} chunks from ${indexed.length} consultations; removed ${removed} stale rows.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .catch((err: Error) => {
      console.error(`Indexing failed: ${err.message}`);
      process.exitCode = 1;
    })
    .finally(closePool);
}
