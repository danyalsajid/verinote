// All settings live here. Each one can be overridden by an environment
// variable; the defaults are for running locally on this Mac.

/** Read a text setting, falling back to a default. */
function text(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

/** Read a number setting. Fails fast on typos like PORT=abc instead of running with NaN. */
function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Setting ${name} must be a number`);
  }
  return value;
}

const PROVIDERS = ["ollama", "cloudflare", "vertex"] as const;
export type AiProvider = (typeof PROVIDERS)[number];

/** Only accept a provider we actually support. */
function provider(): AiProvider {
  const value = text("AI_PROVIDER", "ollama");
  if (!(PROVIDERS as readonly string[]).includes(value)) {
    throw new Error(`AI_PROVIDER must be one of: ${PROVIDERS.join(", ")}`);
  }
  return value as AiProvider;
}

export const config = {
  aiProvider: provider(),

  ollama: {
    host: text("OLLAMA_HOST", "http://127.0.0.1:11434"),
    model: text("OLLAMA_MODEL", "llama3.2"),
  },

  cloudflare: {
    accountId: text("CLOUDFLARE_ACCOUNT_ID", ""),
    apiToken: text("CLOUDFLARE_API_TOKEN", ""), // secret: comes from env only
    model: text("CLOUDFLARE_MODEL", "@cf/meta/llama-3.1-8b-instruct"),
  },

  vertex: {
    projectId: text("VERTEX_PROJECT_ID", ""),
    location: text("VERTEX_LOCATION", "europe-west2"), // London
    // No default: gemini-2.5-flash was retired 2026-10-20. Pick a current Flash model offered in europe-west2.
    model: text("VERTEX_MODEL", ""),
  },

  // Neon URLs need ?sslmode=require
  databaseUrl: text("DATABASE_URL", "postgres://verinote:verinote@127.0.0.1:5433/verinote"),

  presidioUrl: text("PRESIDIO_URL", "http://localhost:5002/analyze"),

  embeddingModel: text("EMBEDDING_MODEL", "Xenova/all-MiniLM-L6-v2"),
  embeddingDimensions: 384,

  topK: num("TOP_K", 8), // phase 3 eval: overlap 1 needs 8 for 20/20 evidence
  // Extra following lines per question+answer chunk (0 = plain pairs). Re-index after changing.
  chunkOverlap: num("CHUNK_OVERLAP", 1),

  // Hallucination checker. Similarity of a note point to its cited lines (0..1):
  //   >= pass -> supported; < fail -> unsupported; in between -> ask the LLM judge.
  // Calibrated by eval/calibrate-checker.ts (see its output for how these were chosen).
  checker: {
    similarityPass: num("CHECK_SIMILARITY_PASS", 0.73),
    similarityFail: num("CHECK_SIMILARITY_FAIL", 0.37),
    // Suggest "better match: line N" when another line beats the cited ones by this much.
    betterMatchMargin: num("CHECK_BETTER_MATCH_MARGIN", 0.05),
    useJudge: text("CHECK_USE_JUDGE", "true") === "true",
  },

  generation: {
    maxOutputTokens: num("MAX_OUTPUT_TOKENS", 1024),
    maxRetries: num("MAX_RETRIES", 3),
    temperature: num("TEMPERATURE", 0.1),
    timeoutMs: num("GENERATION_TIMEOUT_MS", 180000), // fail fast instead of hanging
    retryTemperatureStep: num("RETRY_TEMPERATURE_STEP", 0.15),
  },

  host: text("HOST", "127.0.0.1"),
  port: num("PORT", 3000),
} as const;
