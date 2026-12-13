# Verinote: project brief for Claude Code

> **Verinote**: privacy-first AI clinical notes, where every line has a source.

## What this project is

Verinote is a portfolio project: a privacy-first assistant that turns GP consultation transcripts into
structured SOAP notes for clinician review, and answers questions about one patient's past
consultations using RAG.

**Intended purpose (do not drift from this):** documentation support only. The clinician
reviews and approves every output. No diagnosis, no treatment suggestions, no automated clinical
actions. Do not add features that recommend diagnoses or treatments.

**Data:** fictional / mock consultations only (our own mock transcripts, plus public mock
datasets such as PriMock57). Never real patient data.

## About me (the developer)

- I know JavaScript basics and am learning. I built a first version ("v1") in plain JavaScript.
  Verinote is a **fresh start**: none of the v1 code is included, on purpose. The lessons from v1
  are written into this brief as rules; follow the rules, and build everything from scratch.
- Use the name **Verinote** consistently: package name `verinote`, page title, README, Docker
  image and Cloud Run service names (`verinote`).
- **Explain what you did in simple terms after each task**, including any new concept, and keep
  code readable for a beginner: clear names, short functions, comments on the "why".
- I'm on a MacBook Air with limited memory. Never require Presidio, Ollama and other heavy
  services to run at the same time (see "Memory" below).

## Working rules

1. **Work one phase at a time** (see PROMPTS.md). Stop at the end of each phase, summarise what
   changed and how to run it, and wait for me before starting the next phase.
2. **Measure, don't guess.** Every phase has a "done when" check. Run it and show me the numbers.
3. **Write tests** for new logic (parsing, pseudonymisation, chunking, citation checks, API routes).
4. **Don't commit or push** unless I ask. Suggest a commit message at the end of each phase.
5. **Never commit secrets** (`.env`, keys, connection strings) or the `keys/` folder.
6. If a library API is uncertain or may have changed, **check the current official docs** before
   writing code against it, and tell me which version you used.

## Tech stack

| Layer | Choice |
|---|---|
| Language | TypeScript on Node.js 24, ES modules |
| Front end | React (Vite) |
| Back end | Express (serves the API and the built React app) |
| Database | PostgreSQL + pgvector. Local: Docker image `pgvector/pgvector:pg18`. Online: Neon (London) |
| Embeddings | `Xenova/all-MiniLM-L6-v2` via `@huggingface/transformers` (384 dimensions, runs locally) |
| AI (generation) | Swappable provider: `ollama` (local), `cloudflare` (Workers AI), `vertex` (Gemini) |
| Privacy | Microsoft Presidio analyzer (Docker) + custom UK patterns. Runs locally only |
| Optional workflow | LangGraph.js for generate → check → regenerate → clinician approval |
| Containers | Docker + Docker Compose (`compose.yaml`) |
| Hosting | Google Cloud Run, region `europe-west2` (London) |
| CI/CD | GitHub Actions |

## Architecture

```
Offline, on my Mac only:
  data/raw/*.txt ──ingest──► Presidio + UK patterns ──► data/safe/ (committed)  +  keys/ (never committed)

Indexing:
  data/safe/ ──chunk (Q&A pairs)──► embed (MiniLM) ──► Postgres/pgvector (with patient_id metadata)

Runtime:
  React UI ──► Express API ──► rag.ts / generate-note.ts / check-note.ts
                                   │                 │
                                   ▼                 ▼
                         pgvector (patient filter)   llm.ts ──► ollama | cloudflare | vertex
```

## Non-negotiable design rules (lessons from v1)

**Privacy**
- Pseudonymisation happens **once, at ingestion**. After ingestion, no code reads `data/raw/`
  and nothing needs Presidio.
- Replace identifiers with numbered placeholders (`[PERSON_1]`, `[DATE_1]`, `[NHS_NUMBER_1]`...).
  Store the placeholder → value key in `keys/`, separately from the data.
- **Skip Presidio's `DATE_TIME` entity**: it flags durations like "four days" and "since
  Sunday", which are clinically important. Use our own regex for dates of birth instead.
- Add custom UK recognisers/patterns for NHS numbers, UK phone numbers, **UK postcodes and
  street addresses** (v1 leaked "14 Elm Grove, LS6 2AB").
- Resolve overlapping detections by keeping the higher-confidence one.
- Never log or print raw identifiers. Error messages may only contain pseudonymised text.
- Embeddings are sensitive too (they can be partially inverted): treat the vector table as
  patient data.

**Retrieval**
- Chunk by **doctor question + patient answer pairs** (v1's "previous line + current line"
  mixed unrelated topics). Keep metadata: `patient_id`, `consult_id`, `consult_date`, line range.
- Every search must filter `WHERE patient_id = $n` **inside the SQL query** (pre-filtering).
- Use parameterised SQL only. Add an HNSW index on the embedding column.
- The embedding model must be the same for indexing and querying. If it changes, re-index.

**Generation**
- All model calls go through `src/llm.ts` (`generate(messages, options)`), so providers are
  swappable via `AI_PROVIDER` in config. No other file imports a provider SDK.
- Few-shot examples go in **separate chat turns** (system → user example → assistant example →
  user real task). v1 leaked the example's content into a real note when it was all in one message.
- Put fixed content (rules, examples) **first** and changing content (transcript) **last**, so
  providers that support prompt caching can reuse it.
- JSON output: request JSON (schema if the provider supports it), cap output length, stream
  long generations, validate the shape, and **retry up to 3 times** with slightly higher
  temperature on retries (small models can loop and never close the JSON).
- Every note point and every answer must cite transcript line numbers / `(date, line N)`.
- For "Ask about this patient", give the model the retrieved records **sorted by date, oldest
  first**, and require "Not found in this patient's records." when the answer isn't there.

**Safety checks**
- Hallucination checker: embedding similarity between each note point and its cited lines,
  plus a numbers check (every number in the point must appear in the cited lines; handle number
  words like "three", "once"), plus LLM-as-a-judge for borderline points.
- Calibrate thresholds on some notes and confirm on others. Keep thresholds in config.

**Evaluation**
- `eval/eval-set.json` is written **before** the features it tests.
- Report separately: retrieval hit rate, evidence rank, patient isolation, keyword answer
  accuracy, citation accuracy, wrong "not found", **strict accuracy** (fact + correct citation +
  no wrong "not found"), and "not found" handling.
- Save every run with a timestamp, provider and model name, so runs can be compared.

**Web security**
- Validate all inputs (consult IDs like `consult-001`, patient IDs like `P001`); reject anything
  else, including path-traversal attempts.
- Never render model output as HTML (React's default escaping; no `dangerouslySetInnerHTML`).
- Bind to `127.0.0.1` locally; in containers bind `0.0.0.0` and publish ports to `127.0.0.1` only.

**Docker / infrastructure**
- Postgres 18 images: mount the data volume at `/var/lib/postgresql` (not `/var/lib/postgresql/data`).
- Don't expose the database port in Compose unless explicitly needed.
- Ollama runs on the host Mac (Docker on macOS can't use the Apple GPU). Containers reach it via
  `http://host.docker.internal:11434` with `extra_hosts: host.docker.internal:host-gateway`.
- Presidio is a Compose profile (`tools`), not started by default.
- Bake the embedding model into the image at build time. Exclude `keys/`, `.env`, `node_modules`
  from the image via `.dockerignore`.
- All settings via environment variables with sensible local defaults (`src/config.ts`).

## Memory (MacBook Air)

Design scripts so only one heavy tool is needed per step:

| Step | Needs |
|---|---|
| Ingest | Presidio (Docker) only |
| Index | Postgres only |
| Generate notes / evaluate / web app | Postgres + one AI provider |

Use streaming plus an output length cap for local generation, so a slow or looping model fails
fast instead of hitting a 5-minute timeout.

## Configuration (`src/config.ts`, all overridable by env vars)

- `AI_PROVIDER` = `ollama` | `cloudflare` | `vertex` (default `ollama`)
- `OLLAMA_HOST` (default `http://127.0.0.1:11434`), `OLLAMA_MODEL` (default `llama3.2`)
- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_MODEL` (default `@cf/meta/llama-3.2-3b-instruct`)
- Vertex: project ID, location `europe-west2` where the chosen model supports it, model name
- `DATABASE_URL` (default local Docker Postgres; Neon URLs need `sslmode=require`)
- `PRESIDIO_URL` (default `http://localhost:5002/analyze`)
- `TOP_K` (default 5), checker thresholds, max output tokens, retry count
- `HOST` (default `127.0.0.1`), `PORT` (default 3000)

## Folder structure

```
verinote/
├── CLAUDE.md, PROMPTS.md, README.md
├── compose.yaml, Dockerfile, .dockerignore, .gitignore, package.json, tsconfig.json
├── .github/workflows/ci.yml, deploy.yml
├── data/raw/          (fictional transcripts; only ingest reads these)
├── data/safe/         (pseudonymised transcripts + generated notes; committed)
├── keys/              (never committed)
├── src/  config.ts, ingest.ts, privacy.ts, db.ts, embeddings.ts, index-data.ts,
│         llm.ts, rag.ts, generate-note.ts, check-note.ts, server.ts
├── frontend/          (React + Vite)
├── eval/  eval-set.json, evaluate.ts, results/
└── tests/
```

## Definition of "good enough" (targets)

- Retrieval hit rate ≥ 95%, evidence ranked #1 for most questions
- Patient isolation 100%, zero cross-patient leaks (including the privacy-trap questions)
- Strict answer accuracy ≥ 90% with the chosen demo provider
- Every note point has a valid citation; checker flags known-bad points

## Online demo constraints (Phase 7)

- Fictional, pseudonymised data only. `keys/` and `data/raw/` are never deployed.
- Login in front of the app, a rate limit on AI endpoints, and a Google Cloud budget alert.
- GitHub → Google Cloud auth via Workload Identity Federation (no long-lived keys in GitHub).
- Target cost: about $0/month (Cloud Run free tier, Neon free tier, Cloudflare Workers AI free
  allocation).
