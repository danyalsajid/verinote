// Split a transcript into "doctor question + patient answer" chunks.
// Pure function: no database, no model. Easy to test.
//
// Rule: a new chunk starts whenever a DOCTOR line comes after a PATIENT line.
// So each chunk = one or more doctor lines, then the patient's reply line(s).
// (v1 used "previous line + current line", which mixed unrelated topics.)

import type { Transcript } from "./transcript.js";

export interface Chunk {
  lineStart: number;
  lineEnd: number; // inclusive
  text: string; // "DOCTOR: ...\nPATIENT: ..."
}

/**
 * @param overlap  extra FOLLOWING lines added to each chunk (0 = plain pairs).
 *   With 1, a patient's question at the end of a pair travels with the doctor's reply.
 */
export function chunkTranscript(transcript: Transcript, overlap = 0): Chunk[] {
  const pairs = pairUtterances(transcript.utterances);
  if (overlap === 0) return pairs.map(toChunk);

  const all = transcript.utterances;
  return pairs.map((pair) => {
    const lastIndex = all.indexOf(pair.at(-1)!);
    return toChunk([...pair, ...all.slice(lastIndex + 1, lastIndex + 1 + overlap)]);
  });
}

function pairUtterances(utterances: Transcript["utterances"]): Transcript["utterances"][] {
  const chunks: Transcript["utterances"][] = [];
  let current: Transcript["utterances"] = [];

  for (const u of utterances) {
    const previous = current.at(-1);
    if (u.speaker === "DOCTOR" && previous?.speaker === "PATIENT") {
      chunks.push(current);
      current = [];
    }
    current.push(u);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function toChunk(utterances: Transcript["utterances"]): Chunk {
  return {
    lineStart: utterances[0].line,
    lineEnd: utterances.at(-1)!.line,
    text: utterances.map((u) => `${u.speaker}: ${u.text}`).join("\n"),
  };
}
