// Labelled privacy check: how many planted identifiers were removed from data/safe/,
// and how many clinical phrases survived. Prints types and consult IDs, never values.
//
// Run: npm run privacy:check   (needs no services; run after npm run ingest)

import { readFile } from "node:fs/promises";

interface Labels {
  consults: Record<string, { must_redact: { type: string; value: string }[]; must_keep: string[] }>;
}

// Common words that can legitimately appear elsewhere, so they don't count as a leak on their own.
const COMMON = new Set(["road", "street", "avenue", "flat", "of", "march", "july", "november"]);

/**
 * An identifier counts as caught only if neither the whole value nor any
 * distinctive piece of it (a name word, a digit group) remains. This catches
 * partial redactions such as "14 [ADDRESS_1] Road".
 */
export function isLeaked(value: string, safeText: string): boolean {
  const lower = safeText.toLowerCase();
  if (lower.includes(value.toLowerCase())) return true;
  const pieces = value.split(/[\s,/]+/).filter((p) => p.length >= 3 && !COMMON.has(p.toLowerCase()));
  return pieces.some((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(safeText));
}

async function main(): Promise<void> {
  const labels = JSON.parse(await readFile("eval/privacy-labels.json", "utf8")) as Labels;
  let redactTotal = 0, redactCaught = 0, keepTotal = 0, keepKept = 0;
  const byType: Record<string, { caught: number; total: number }> = {};
  const problems: string[] = [];

  for (const [consultId, label] of Object.entries(labels.consults)) {
    const safe = await readFile(`data/safe/${consultId}.txt`, "utf8");

    for (const item of label.must_redact) {
      const caught = !isLeaked(item.value, safe);
      redactTotal++;
      if (caught) redactCaught++;
      else problems.push(`MISSED ${item.type} in ${consultId}`);
      byType[item.type] ??= { caught: 0, total: 0 };
      byType[item.type].total++;
      if (caught) byType[item.type].caught++;
    }

    for (const phrase of label.must_keep) {
      keepTotal++;
      // Clinical phrases contain no identifiers, so naming them is safe.
      if (safe.toLowerCase().includes(phrase.toLowerCase())) keepKept++;
      else problems.push(`LOST clinical phrase "${phrase}" in ${consultId}`);
    }
  }

  console.log(`Identifiers caught:      ${redactCaught}/${redactTotal}`);
  for (const [type, c] of Object.entries(byType)) console.log(`  ${type.padEnd(14)} ${c.caught}/${c.total}`);
  console.log(`Clinical phrases kept:   ${keepKept}/${keepTotal}`);
  for (const p of problems) console.log(`  ${p}`);
  if (problems.length > 0) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: Error) => {
    console.error(`Privacy check failed: ${err.message}`);
    process.exit(1);
  });
}
