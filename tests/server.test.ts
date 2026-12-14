import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../src/server.js";

// Each test gets its own copy of data/safe, so reviews never touch the real files.
let dataDir: string;
let calls: Array<[string, string]>;
const fakeAnswer = async (patientId: string, question: string) => {
  calls.push([patientId, question]);
  return {
    answer: "Penicillin",
    citations: [{ date: "2026-02-10", line: 12 }],
    attempts: 1,
    hits: [{ patientId, consultId: "consult-001", consultDate: "2026-02-10", consultType: "x", lineStart: 11, lineEnd: 13, text: "a\nb\nc", similarity: 0.8 }],
  };
};
const app = () => createApp({ dataDir, webDir: "does-not-exist", answer: fakeAnswer });

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), "verinote-"));
  cpSync("data/safe", dataDir, { recursive: true });
  rmSync(path.join(dataDir, "reviews"), { recursive: true, force: true });
  calls = [];
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("GET /api/consults", () => {
  it("lists the six consultations with patient and date", async () => {
    const res = await request(app()).get("/api/consults").expect(200);
    expect(res.body.consults).toHaveLength(6);
    expect(res.body.consults[0]).toMatchObject({ id: "consult-001", patientId: "P001", date: "2026-02-10", hasNote: true, review: null });
  });
});

describe("GET /api/consults/:id", () => {
  it("returns transcript, note and checker results", async () => {
    const res = await request(app()).get("/api/consults/consult-004").expect(200);
    expect(res.body.utterances[0]).toMatchObject({ line: 1, speaker: "DOCTOR" });
    expect(res.body.note.subjective.length).toBeGreaterThan(0);
    expect(res.body.check.points[0]).toHaveProperty("status");
  });

  it.each([
    "..%2F..%2Fetc%2Fpasswd",
    "..%2Fconsult-001",
    "consult-001.txt",
    "consult-1",
    "CONSULT-001",
    "consult-001%00",
    "%2Fetc%2Fpasswd",
  ])("rejects bad id %s with 400", async (id) => {
    const res = await request(app()).get(`/api/consults/${id}`).expect(400);
    expect(res.body.error).toMatch(/consult-001/);
  });

  it("does not serve files through ../ in the path", async () => {
    const res = await request(app()).get("/api/consults/../../package.json");
    expect(res.status).toBe(404);
    expect(res.text).not.toContain("verinote");
  });

  it("404 for a well-formed id that doesn't exist", async () => {
    await request(app()).get("/api/consults/consult-999").expect(404);
  });
});

describe("POST /api/ask", () => {
  it("returns the answer, citations and records used", async () => {
    const res = await request(app()).post("/api/ask").send({ patientId: "P001", question: " Allergies? " }).expect(200);
    expect(res.body).toMatchObject({ answer: "Penicillin", citations: [{ date: "2026-02-10", line: 12 }] });
    expect(res.body.records[0]).toMatchObject({ consultId: "consult-001", lineStart: 11 });
    expect(calls).toEqual([["P001", "Allergies?"]]);
  });

  it.each([
    [{ patientId: "P001' OR 1=1 --", question: "q" }],
    [{ patientId: "../P001", question: "q" }],
    [{ patientId: ["P001"], question: "q" }],
    [{ patientId: "P001", question: "" }],
    [{ patientId: "P001", question: "x".repeat(501) }],
    [{ patientId: "P001", question: { $ne: 1 } }],
    [{}],
  ])("rejects %j without calling the model", async (body) => {
    await request(app()).post("/api/ask").send(body).expect(400);
    expect(calls).toEqual([]);
  });

  it("rejects malformed and oversized JSON", async () => {
    await request(app()).post("/api/ask").set("Content-Type", "application/json").send("{bad").expect(400);
    await request(app()).post("/api/ask").send({ patientId: "P001", question: "x".repeat(200_000) }).expect(413);
  });
});

describe("POST /api/consults/:id/review", () => {
  const reviewFile = () => path.join(dataDir, "reviews", "consult-004.json");

  it("saves an approval with a timestamp and shows it in the list", async () => {
    const res = await request(app()).post("/api/consults/consult-004/review").send({ action: "approve" }).expect(201);
    expect(res.body.action).toBe("approve");
    expect(Date.parse(res.body.at)).not.toBeNaN();
    const list = await request(app()).get("/api/consults");
    expect(list.body.consults.find((c: { id: string }) => c.id === "consult-004").review).toBe("approve");
  });

  it("saves an edited note, which then replaces the AI note", async () => {
    const note = { subjective: [{ text: "Edited", lines: [10] }], objective: [], assessment: [], plan: [] };
    await request(app()).post("/api/consults/consult-004/review").send({ action: "edit", note }).expect(201);
    const res = await request(app()).get("/api/consults/consult-004");
    expect(res.body.note).toEqual(note);
    expect(res.body.check).toBeNull();
  });

  it("keeps the full history", async () => {
    await request(app()).post("/api/consults/consult-004/review").send({ action: "reject", comment: "wrong dose" });
    await request(app()).post("/api/consults/consult-004/review").send({ action: "approve" });
    const saved = JSON.parse(readFileSync(reviewFile(), "utf8"));
    expect(saved.history.map((h: { action: string }) => h.action)).toEqual(["reject", "approve"]);
  });

  it.each([
    [{ action: "delete" }],
    [{}],
    [{ action: "edit" }],
    [{ action: "edit", note: { subjective: [{ text: "x", lines: [999] }], objective: [], assessment: [], plan: [] } }],
    [{ action: "approve", note: { subjective: [] } }],
    [{ action: "reject", comment: "x".repeat(1001) }],
  ])("rejects %j and saves nothing", async (body) => {
    await request(app()).post("/api/consults/consult-004/review").send(body).expect(400);
    expect(existsSync(reviewFile())).toBe(false);
  });

  it("rejects a bad id before writing anything", async () => {
    await request(app()).post("/api/consults/..%2F..%2Fx/review").send({ action: "approve" }).expect(400);
  });
});

describe("security basics", () => {
  it("sets security headers and hides Express", async () => {
    const res = await request(app()).get("/api/consults");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
  it("unknown API routes are JSON 404s", async () => {
    await request(app()).get("/api/nope").expect(404);
  });
});
