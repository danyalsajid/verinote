// Database access: Postgres + pgvector.
// Every query is PARAMETERISED ($1, $2...): values are never pasted into SQL text.
// Library: pg 8.x + pgvector 0.3.x (registerTypes / toSql, per the pgvector-node README).
//
// Note: embeddings can be partly inverted back into text, so this table is patient data.

import pg from "pg";
import pgvector from "pgvector/pg";
import { config } from "./config.js";

let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: config.databaseUrl, // Neon: add ?sslmode=require
      max: 5,
      // Teach this connection how to send/receive the "vector" type.
      onConnect: async (client) => pgvector.registerTypes(client),
    });
    // An idle connection can drop (e.g. the database restarts). Without this listener Node
    // crashes with a huge dump; with it, the next query fails with a normal, catchable error.
    pool.on("error", (err) => console.error(`Database connection lost: ${err.message}`));
  }
  return pool;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

/** Create the extension, table and indexes if they don't exist yet. Safe to run repeatedly. */
export async function ensureSchema(): Promise<void> {
  // The extension must exist BEFORE a pooled connection registers the vector type,
  // so use a plain one-off client for this step.
  const client = new pg.Client({ connectionString: config.databaseUrl });
  await client.connect();
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    await client.query(`
      CREATE TABLE IF NOT EXISTS chunks (
        id              bigserial PRIMARY KEY,
        patient_id      text    NOT NULL,
        consult_id      text    NOT NULL,
        consult_date    date    NOT NULL,
        consult_type    text    NOT NULL,
        line_start      integer NOT NULL,
        line_end        integer NOT NULL,
        text            text    NOT NULL,
        embedding_model text    NOT NULL,
        embedding       vector(${config.embeddingDimensions}) NOT NULL,
        UNIQUE (consult_id, line_start)  -- the same chunk can never be stored twice
      )`);
    // HNSW = a fast approximate nearest-neighbour index; cosine ops match our normalised vectors.
    await client.query("CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw ON chunks USING hnsw (embedding vector_cosine_ops)");
    await client.query("CREATE INDEX IF NOT EXISTS chunks_patient_id ON chunks (patient_id)");
  } finally {
    await client.end();
  }
}

export interface ChunkRow {
  patientId: string;
  consultId: string;
  consultDate: string; // YYYY-MM-DD
  consultType: string;
  lineStart: number;
  lineEnd: number;
  text: string;
  embedding: number[];
}

/**
 * Replace ALL chunks of one consultation in a single transaction.
 * Delete-then-insert means re-running never creates duplicates, and a change in
 * chunking or embedding model fully replaces the old rows.
 */
export async function replaceConsultChunks(consultId: string, rows: ChunkRow[]): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM chunks WHERE consult_id = $1", [consultId]);
    for (const r of rows) {
      await client.query(
        `INSERT INTO chunks (patient_id, consult_id, consult_date, consult_type, line_start, line_end, text, embedding_model, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [r.patientId, r.consultId, r.consultDate, r.consultType, r.lineStart, r.lineEnd, r.text, config.embeddingModel, pgvector.toSql(r.embedding)],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Remove consultations that are no longer in data/safe, so the index mirrors the files. */
export async function deleteConsultsNotIn(consultIds: string[]): Promise<number> {
  const result = await getPool().query("DELETE FROM chunks WHERE NOT (consult_id = ANY($1::text[]))", [consultIds]);
  return result.rowCount ?? 0;
}

/** How many rows were embedded with a different model than the one configured now. */
export async function countRowsWithOtherModel(): Promise<number> {
  const result = await getPool().query("SELECT count(*)::int AS n FROM chunks WHERE embedding_model <> $1", [config.embeddingModel]);
  return result.rows[0].n as number;
}

export interface SearchHit {
  patientId: string;
  consultId: string;
  consultDate: string;
  consultType: string;
  lineStart: number;
  lineEnd: number;
  text: string;
  similarity: number; // 1 = identical direction, 0 = unrelated
}

/**
 * Nearest chunks for ONE patient. The patient filter is inside the SQL WHERE clause
 * (pre-filtering), so other patients' rows are never even candidates.
 */
export async function searchChunks(patientId: string, embedding: number[], k: number): Promise<SearchHit[]> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    // With a WHERE filter, a plain HNSW scan can return fewer than k rows.
    // Iterative scan (pgvector 0.8+) keeps searching until k matching rows are found.
    await client.query("SET LOCAL hnsw.iterative_scan = strict_order");
    const result = await client.query(
      `SELECT patient_id, consult_id, to_char(consult_date, 'YYYY-MM-DD') AS consult_date, consult_type,
              line_start, line_end, text, 1 - (embedding <=> $2) AS similarity
         FROM chunks
        WHERE patient_id = $1
        ORDER BY embedding <=> $2
        LIMIT $3`,
      [patientId, pgvector.toSql(embedding), k],
    );
    await client.query("COMMIT");
    return result.rows.map((r) => ({
      patientId: r.patient_id,
      consultId: r.consult_id,
      consultDate: r.consult_date,
      consultType: r.consult_type,
      lineStart: r.line_start,
      lineEnd: r.line_end,
      text: r.text,
      similarity: Number(r.similarity),
    }));
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
