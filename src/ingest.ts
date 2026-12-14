// Ingest: data/raw/*.txt -> data/safe/*.txt (pseudonymised) + keys/<patient>.json
//
// Run:  npm run ingest                 (writes files, prints counts)
//       npm run ingest -- --show-redacted   (also prints the safe text)
// Needs: Presidio running (docker compose --profile tools up -d presidio-analyzer)

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { KeyMap, countLeaks, presidioAnalyzer, redactText, type Analyzer } from "./privacy.js";
import { CONSULT_ID_PATTERN, parseTranscript, serializeTranscript, type Transcript } from "./transcript.js";

const RAW_DIR = "data/raw";
const SAFE_DIR = "data/safe";
const KEYS_DIR = "keys";

export interface IngestResult {
  consultId: string;
  patientId: string;
  safe: Transcript;
}

/** Pseudonymise one parsed transcript using that patient's key map. */
export async function redactTranscript(raw: Transcript, keys: KeyMap, analyzer: Analyzer): Promise<Transcript> {
  const fullName = raw.header.patientName;
  const namePlaceholder = keys.seedName(fullName);
  const knownNames = [fullName, ...fullName.split(/\s+/)];

  const utterances = [];
  for (const u of raw.utterances) {
    utterances.push({ ...u, text: await redactText(u.text, keys, knownNames, analyzer) });
  }
  return { header: { ...raw.header, patientName: namePlaceholder }, utterances };
}

async function main(): Promise<void> {
  const showRedacted = process.argv.includes("--show-redacted");
  const analyzer = presidioAnalyzer();

  const files = (await readdir(RAW_DIR)).filter((f) => f.endsWith(".txt")).sort();
  const keyMaps = new Map<string, KeyMap>(); // one per patient
  const results: IngestResult[] = [];

  for (const file of files) {
    const consultId = path.basename(file, ".txt");
    // Reject unexpected file names (also blocks path tricks like "../x").
    if (!CONSULT_ID_PATTERN.test(consultId)) {
      console.warn(`Skipping file with unexpected name (expected consult-NNN.txt)`);
      continue;
    }

    const raw = parseTranscript(await readFile(path.join(RAW_DIR, file), "utf8"));
    const patientId = raw.header.patientId;
    if (!keyMaps.has(patientId)) keyMaps.set(patientId, new KeyMap());
    const keys = keyMaps.get(patientId)!;

    const safe = await redactTranscript(raw, keys, analyzer);
    results.push({ consultId, patientId, safe });
  }

  // Leak guard over each patient's final text, after ALL their consults are processed,
  // so a name found only in a later consult is also checked against earlier ones.
  let failed = false;
  for (const r of results) {
    const leaks = countLeaks(serializeTranscript(r.safe), keyMaps.get(r.patientId)!);
    if (leaks > 0) {
      console.error(`LEAK: ${r.consultId} still contains ${leaks} known identifier(s). Not written.`);
      failed = true;
    }
  }
  if (failed) process.exit(1);

  await mkdir(SAFE_DIR, { recursive: true });
  await mkdir(KEYS_DIR, { recursive: true, mode: 0o700 });

  for (const r of results) {
    await writeFile(path.join(SAFE_DIR, `${r.consultId}.txt`), serializeTranscript(r.safe));
  }
  for (const [patientId, keys] of keyMaps) {
    const body = { patient_id: patientId, created: new Date().toISOString(), placeholders: keys.entries };
    await writeFile(path.join(KEYS_DIR, `${patientId}.json`), JSON.stringify(body, null, 2) + "\n", { mode: 0o600 });
  }

  // Summary: counts by placeholder type only (no raw values are ever printed).
  for (const r of results) {
    const text = serializeTranscript(r.safe);
    const counts: Record<string, number> = {};
    for (const m of text.matchAll(/\[([A-Z_]+)_\d+\]/g)) counts[m[1]] = (counts[m[1]] ?? 0) + 1;
    console.log(`${r.consultId} (${r.patientId}): ${JSON.stringify(counts)}`);
    if (showRedacted) console.log("\n" + text);
  }
  console.log(`Wrote ${results.length} safe transcripts to ${SAFE_DIR}/ and ${keyMaps.size} key files to ${KEYS_DIR}/`);
}

// Run main() only when executed directly, not when imported by tests.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: Error) => {
    console.error(`Ingest failed: ${err.message}`);
    process.exit(1);
  });
}
