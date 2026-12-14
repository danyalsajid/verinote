// Calibrate the checker's similarity thresholds on HALF the labelled notes (consult-001..003),
// then confirm them, unchanged, on the OTHER half (consult-004..006).
//
// Run: npm run calibrate     (embedding model locally; the LLM judge uses AI_PROVIDER)

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { config } from "../src/config.js";
import { classify, judge, missingNumbers, similarityMatrix, type Status } from "../src/check-note.js";
import { currentModel } from "../src/llm.js";
import { parseTranscript, type Transcript } from "../src/transcript.js";

interface Labelled { consult_id: string; source: string; section: string; text: string; lines: number[]; supported: boolean; why?: string; trueLines?: number[] }

const CALIBRATE = new Set(["consult-001", "consult-002", "consult-003"]);

/** Bad points made from good reference points: cite the wrong line, or change a number. */
export function syntheticBadPoints(good: Labelled[]): Labelled[] {
  const out: Labelled[] = [];
  for (const p of good.filter((g) => g.source === "reference")) {
    const wrongLine = p.lines.includes(1) ? 2 : 1; // the identity check: never clinical content
    out.push({ ...p, source: "synthetic:wrong-line", lines: [wrongLine], supported: false, trueLines: p.lines });
    const m = /\d+/.exec(p.text);
    if (m) {
      const text = p.text.slice(0, m.index) + String(Number(m[0]) + 3) + p.text.slice(m.index + m[0].length);
      out.push({ ...p, source: "synthetic:changed-number", text, supported: false });
    }
  }
  return out;
}

interface Measured extends Labelled { sims: number[]; missing: string[]; lineCount: number; cited: string }

const round = (x: number, dir: "up" | "down") => (dir === "up" ? Math.ceil(x * 100) : Math.floor(x * 100)) / 100;

async function main(): Promise<void> {
  const { points } = JSON.parse(await readFile("eval/checker-labels.json", "utf8")) as { points: Labelled[] };
  const all = [...points, ...syntheticBadPoints(points)];

  // Measure similarity + numbers for every point.
  const transcripts = new Map<string, Transcript>();
  const measured: Measured[] = [];
  for (const id of new Set(all.map((p) => p.consult_id))) {
    const t = parseTranscript(await readFile(`data/safe/${id}.txt`, "utf8"));
    transcripts.set(id, t);
    const here = all.filter((p) => p.consult_id === id);
    const matrix = await similarityMatrix(here, t);
    here.forEach((p, i) => {
      const cited = p.lines.map((l) => t.utterances[l - 1]?.text ?? "").join("\n");
      measured.push({ ...p, sims: matrix[i], missing: missingNumbers(p.text, cited), lineCount: t.utterances.length, cited });
    });
  }

  // ---- Choose thresholds on the calibration half ----
  // Only points that reach the similarity step (numbers check passed) inform the thresholds.
  const calib = measured.filter((p) => CALIBRATE.has(p.consult_id));
  const simOf = (p: Measured) => Math.max(...p.lines.map((l) => p.sims[l - 1] ?? -1));
  const reachSim = calib.filter((p) => p.missing.length === 0);
  const maxBad = Math.max(...reachSim.filter((p) => !p.supported).map(simOf));
  const minGood = Math.min(...reachSim.filter((p) => p.supported).map(simOf));
  // pass: above every bad point (nothing bad auto-passes). fail: below every good point.
  let pass = round(maxBad + 0.005, "up");
  let fail = round(minGood - 0.005, "down");
  if (fail > pass) fail = pass = round((maxBad + minGood) / 2, "up"); // perfectly separated: no borderline zone
  const thresholds = { ...config.checker, similarityPass: pass, similarityFail: fail };

  console.log(`Calibration half (consult-001..003): ${calib.length} points, ${calib.filter((p) => !p.supported).length} unsupported`);
  console.log(`  Highest similarity of an UNSUPPORTED point: ${maxBad.toFixed(3)}`);
  console.log(`  Lowest similarity of a SUPPORTED point:     ${minGood.toFixed(3)}`);
  console.log(`  -> pass >= ${pass}, fail < ${fail}, borderline in between goes to the judge`);

  // ---- Score both halves with the same thresholds ----
  const report: Record<string, unknown> = {};
  for (const [name, half] of [
    ["calibration (001-003)", calib],
    ["confirmation (004-006)", measured.filter((p) => !CALIBRATE.has(p.consult_id))],
  ] as const) {
    let judgeCalls = 0;
    const rows = [];
    for (const p of half) {
      const c = classify(p, p.lineCount, p.sims, p.missing, thresholds);
      let status: Status = c.status;
      if (c.borderline) {
        judgeCalls++;
        const j = await judge(p.text, p.cited);
        status = j === "supported" ? "supported" : "check";
      }
      rows.push({ p, c, status });
    }
    const bad = rows.filter((r) => !r.p.supported);
    const good = rows.filter((r) => r.p.supported);
    const hard = bad.filter((r) => r.status === "unsupported").length;
    const caught = bad.filter((r) => r.status !== "supported").length;
    const falseAlarms = good.filter((r) => r.status !== "supported");
    const wrongLine = rows.filter((r) => r.p.trueLines);
    const hintRight = wrongLine.filter((r) => r.c.betterMatch !== null && r.p.trueLines!.includes(r.c.betterMatch)).length;
    const missed = bad.filter((r) => r.status === "supported");

    console.log(`\n${name}: ${half.length} points (${good.length} supported, ${bad.length} unsupported)`);
    console.log(`  Unsupported points flagged:   ${caught}/${bad.length}`);
    console.log(`    of which ❌ (hard evidence): ${hard}, ⚠️: ${caught - hard}`);
    console.log(`  Supported points flagged:     ${falseAlarms.length}/${good.length}  (false alarms)`);
    console.log(`  Borderline -> judge calls:    ${judgeCalls}`);
    console.log(`  "Better match" hint correct:  ${hintRight}/${wrongLine.length} wrong-line points`);
    for (const r of missed) console.log(`  MISSED: [${r.p.source}] "${r.p.text}" L${r.p.lines} sim ${r.c.similarity?.toFixed(2)}`);
    for (const r of falseAlarms) console.log(`  FALSE ALARM: [${r.p.source}] "${r.p.text}" L${r.p.lines} sim ${r.c.similarity?.toFixed(2)} ${r.c.reasons.join("; ")}`);
    report[name] = { points: half.length, unsupported: bad.length, flagged: caught, flagged_hard: hard, false_alarms: falseAlarms.length, judge_calls: judgeCalls, hint_correct: hintRight, wrong_line_points: wrongLine.length };
  }

  await mkdir("eval/results", { recursive: true });
  const ts = new Date().toISOString();
  const file = `eval/results/checker-${ts.replace(/[:.]/g, "-")}.json`;
  await writeFile(file, JSON.stringify({ timestamp: ts, ...currentModel(), embedding_model: config.embeddingModel, thresholds: { pass, fail }, report }, null, 2) + "\n");
  console.log(`\nSaved ${file}\nSet in config: CHECK_SIMILARITY_PASS=${pass} CHECK_SIMILARITY_FAIL=${fail}`);
}


if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: Error) => { console.error(`Calibration failed: ${err.message}`); process.exitCode = 1; });
}
