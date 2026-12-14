import { useState, type FormEvent } from "react";
import { ask } from "../api";
import type { AskResult } from "../types";

/** "Ask about this patient": the answer, its citations, and the records the AI was given. */
export function AskBox(props: { patientId: string; onError: (message: string) => void }) {
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!question.trim()) return;
    setBusy(true);
    setResult(null);
    try {
      setResult(await ask(props.patientId, question));
    } catch (err) {
      props.onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ask-box">
      <h3>Ask about {props.patientId}</h3>
      <form onSubmit={submit}>
        <input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500}
          placeholder="e.g. What is the patient allergic to?" aria-label="Question" />
        <button disabled={busy}>{busy ? "Thinking…" : "Ask"}</button>
      </form>
      {result && (
        <div className="answer">
          <p>
            <strong>{result.answer}</strong>{" "}
            {result.citations.map((c) => <span key={`${c.date}-${c.line}`} className="cite">({c.date}, line {c.line})</span>)}
          </p>
          <details>
            <summary>Records used ({result.records.length}, oldest first)</summary>
            <ul className="records">
              {result.records.map((r) => (
                <li key={`${r.consultId}-${r.lineStart}`}>
                  <div className="meta">{r.date} · {r.consultId} · lines {r.lineStart}–{r.lineEnd} · similarity {r.similarity.toFixed(2)}</div>
                  <pre>{r.text}</pre>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </div>
  );
}
