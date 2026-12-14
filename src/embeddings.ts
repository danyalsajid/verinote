// Turn text into 384-number vectors with MiniLM, running locally (no API calls).
// The SAME model must be used for indexing and for questions; if it changes, re-index.
// Library: @huggingface/transformers v4 (pipeline API, checked against v4.3.2 types).

import { pipeline } from "@huggingface/transformers";
import { config } from "./config.js";

// Minimal shape of what we use from the pipeline (its full TS type is very large).
type Extractor = (
  texts: string[],
  options: { pooling: "mean"; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

let extractor: Promise<Extractor> | undefined;

/** Load the model once (first call downloads it, about 90 MB, then it's cached). */
function getExtractor(): Promise<Extractor> {
  extractor ??= pipeline("feature-extraction", config.embeddingModel, { dtype: "fp32" }) as unknown as Promise<Extractor>;
  return extractor;
}

/**
 * Mean pooling = average the vectors of every word-piece into one vector.
 * Normalising = scale it to length 1, so cosine similarity is a simple dot product.
 */
export async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const extract = await getExtractor();
  const output = await extract(texts, { pooling: "mean", normalize: true });
  const vectors = output.tolist();
  for (const v of vectors) {
    if (v.length !== config.embeddingDimensions) {
      throw new Error(`Embedding has ${v.length} dimensions, expected ${config.embeddingDimensions}`);
    }
  }
  return vectors;
}

export async function embedOne(text: string): Promise<number[]> {
  return (await embed([text]))[0];
}
