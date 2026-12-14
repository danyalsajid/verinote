// The web API + the built React app. Express 5.
//
//   GET  /api/consults               list of consultations
//   GET  /api/consults/:id           transcript + note + checker results + latest review
//   POST /api/ask                    { patientId, question } -> cited answer + records used
//   POST /api/consults/:id/review    { action: approve | edit | reject, note?, comment? }
//
// Every input is validated BEFORE it touches a file path, the database or the AI.
// Run: npm run build:web && npm run serve     (then open http://127.0.0.1:3000)

import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { validateNote, type SoapNote } from "./generate-note.js";
import { answer as defaultAnswer, MAX_QUESTION_LENGTH } from "./rag.js";
import { CONSULT_ID_PATTERN, PATIENT_ID_PATTERN, parseTranscript } from "./transcript.js";

const ACTIONS = ["approve", "edit", "reject"] as const;
const MAX_COMMENT = 1000;

/** A 400 error with a message that is safe to show (never contains patient text). */
class BadRequest extends Error {}

export interface AppOptions {
  dataDir?: string; // folder with <consult>.txt, notes/, reviews/  (tests pass a temp copy)
  webDir?: string; // built React app
  answer?: typeof defaultAnswer; // swappable so tests don't need Postgres or an AI
}

export function createApp(options: AppOptions = {}) {
  const dataDir = options.dataDir ?? "data/safe";
  const webDir = options.webDir ?? "frontend/dist";
  const answer = options.answer ?? defaultAnswer;

  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
    next();
  });
  app.use(express.json({ limit: "100kb" }));

  // The ONLY way a URL value becomes a file path: it must match consult-NNN exactly,
  // so "../", "%2e%2e", absolute paths etc. are rejected before any file is touched.
  function consultId(req: Request): string {
    const id = String(req.params.id);
    if (!CONSULT_ID_PATTERN.test(id)) throw new BadRequest("Consult id must look like consult-001");
    return id;
  }
  const file = (...parts: string[]) => path.join(dataDir, ...parts);
  const readJson = async (p: string) => (existsSync(p) ? JSON.parse(await readFile(p, "utf8")) : null);

  app.get("/api/consults", async (_req, res) => {
    const ids = (await readdir(dataDir)).map((f) => f.replace(/\.txt$/, "")).filter((id) => CONSULT_ID_PATTERN.test(id)).sort();
    const consults = await Promise.all(
      ids.map(async (id) => {
        const { header } = parseTranscript(await readFile(file(`${id}.txt`), "utf8"));
        const review = await readJson(file("reviews", `${id}.json`));
        return {
          id,
          patientId: header.patientId,
          date: header.date,
          type: header.type,
          hasNote: existsSync(file("notes", `${id}.json`)),
          review: review?.latest?.action ?? null,
        };
      }),
    );
    res.json({ consults });
  });

  app.get("/api/consults/:id", async (req, res) => {
    const id = consultId(req);
    const txt = file(`${id}.txt`);
    if (!existsSync(txt)) return void res.status(404).json({ error: "Consultation not found" });
    const t = parseTranscript(await readFile(txt, "utf8"));
    const saved = await readJson(file("notes", `${id}.json`));
    const review = await readJson(file("reviews", `${id}.json`));
    res.json({
      id,
      patientId: t.header.patientId,
      date: t.header.date,
      type: t.header.type,
      utterances: t.utterances,
      // If the clinician edited the note, show their version.
      note: review?.latest?.note ?? saved?.note ?? null,
      generatedBy: saved ? `${saved.provider}/${saved.model}` : null,
      check: review?.latest?.note ? null : await readJson(file("notes", `${id}.check.json`)), // checks apply to the AI version only
      review: review?.latest ?? null,
    });
  });

  app.post("/api/ask", async (req, res) => {
    const { patientId, question } = req.body ?? {};
    if (typeof patientId !== "string" || !PATIENT_ID_PATTERN.test(patientId)) throw new BadRequest("patientId must look like P001");
    if (typeof question !== "string" || question.trim() === "" || question.length > MAX_QUESTION_LENGTH) {
      throw new BadRequest(`question must be 1-${MAX_QUESTION_LENGTH} characters`);
    }
    const a = await answer(patientId, question.trim());
    res.json({
      answer: a.answer,
      citations: a.citations,
      // The records the model saw, oldest first, so the clinician can check them.
      records: [...a.hits]
        .sort((x, y) => x.consultDate.localeCompare(y.consultDate) || x.lineStart - y.lineStart)
        .map((h) => ({ consultId: h.consultId, date: h.consultDate, lineStart: h.lineStart, lineEnd: h.lineEnd, text: h.text, similarity: h.similarity })),
    });
  });

  app.post("/api/consults/:id/review", async (req, res) => {
    const id = consultId(req);
    if (!existsSync(file("notes", `${id}.json`))) return void res.status(404).json({ error: "No note to review" });
    const { action, note, comment } = req.body ?? {};
    if (!ACTIONS.includes(action)) throw new BadRequest(`action must be one of: ${ACTIONS.join(", ")}`);
    if (comment !== undefined && (typeof comment !== "string" || comment.length > MAX_COMMENT)) {
      throw new BadRequest(`comment must be text up to ${MAX_COMMENT} characters`);
    }
    if (action === "edit") {
      const t = parseTranscript(await readFile(file(`${id}.txt`), "utf8"));
      const problems = validateNote(note, t.utterances.length);
      if (problems.length) throw new BadRequest(`Edited note is invalid: ${problems.slice(0, 3).join("; ")}`);
    } else if (note !== undefined) {
      throw new BadRequest("note is only allowed with action 'edit'");
    }

    const entry = {
      action,
      at: new Date().toISOString(),
      ...(action === "edit" ? { note: note as SoapNote } : {}),
      ...(comment ? { comment } : {}),
    };
    // Keep the full history; "latest" is what the UI shows.
    const reviewFile = file("reviews", `${id}.json`);
    const existing = (await readJson(reviewFile)) ?? { history: [] };
    const updated = { latest: action === "approve" && existing.latest?.note ? { ...entry, note: existing.latest.note } : entry, history: [...existing.history, entry] };
    await mkdir(file("reviews"), { recursive: true });
    await writeFile(reviewFile, JSON.stringify(updated, null, 2) + "\n");
    res.status(201).json(updated.latest);
  });

  app.use("/api", (_req, res) => void res.status(404).json({ error: "Not found" }));

  // The built React app (index.html + assets). Any other path gets index.html.
  if (existsSync(webDir)) {
    app.use(express.static(webDir));
    app.get("/{*splat}", (_req, res) => res.sendFile(path.resolve(webDir, "index.html")));
  }

  // Errors: safe messages only. Never echo request bodies (they can contain patient text).
  // Express spots an error handler by its 4 parameters, so _next must stay even though unused.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof BadRequest) return void res.status(400).json({ error: err.message });
    if (err.type === "entity.parse.failed") return void res.status(400).json({ error: "Body must be valid JSON" });
    if (err.type === "entity.too.large") return void res.status(413).json({ error: "Request too large" });
    console.error(`Server error: ${err.message}`);
    res.status(500).json({ error: "Something went wrong" });
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createApp().listen(config.port, config.host, () => {
    console.log(`Verinote on http://${config.host}:${config.port}`);
  });
}
