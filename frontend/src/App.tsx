// The top component: owns the shared state and passes it down to the panels.
import { useEffect, useState } from "react";
import { getConsult, listConsults } from "./api";
import type { ConsultDetail, ConsultSummary, SoapNote } from "./types";
import { ConsultList } from "./components/ConsultList";
import { NotePanel } from "./components/NotePanel";
import { TranscriptPanel } from "./components/TranscriptPanel";
import { AskBox } from "./components/AskBox";
import { ReviewBar } from "./components/ReviewBar";

export function App() {
  const [consults, setConsults] = useState<ConsultSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [consult, setConsult] = useState<ConsultDetail | null>(null);
  const [highlighted, setHighlighted] = useState<number[]>([]); // transcript lines to highlight
  const [draft, setDraft] = useState<SoapNote | null>(null); // non-null while editing
  const [error, setError] = useState<string | null>(null);

  const refreshList = () => listConsults().then(setConsults).catch((e: Error) => setError(e.message));
  useEffect(() => { void refreshList(); }, []);

  // Whenever the selection changes, load that consultation.
  useEffect(() => {
    if (!selectedId) return;
    setConsult(null);
    setHighlighted([]);
    setDraft(null);
    getConsult(selectedId).then(setConsult).catch((e: Error) => setError(e.message));
  }, [selectedId]);

  const reload = () => {
    if (selectedId) getConsult(selectedId).then(setConsult).catch((e: Error) => setError(e.message));
    void refreshList();
    setDraft(null);
  };

  return (
    <div className="app">
      <header>
        <h1>Verinote</h1>
        <p className="tagline">Privacy-first AI clinical notes, where every line has a source</p>
      </header>
      <div className="banner" role="note">
        Prototype with fictional data. Every AI output must be reviewed by a clinician.
      </div>
      {error && <div className="error" role="alert">{error} <button onClick={() => setError(null)}>×</button></div>}

      <main>
        <ConsultList consults={consults} selectedId={selectedId} onSelect={setSelectedId} />
        {consult ? (
          <>
            <section className="column">
              <h2>{consult.id} · {consult.patientId} · {consult.date} · {consult.type}</h2>
              <NotePanel
                note={draft ?? consult.note}
                check={draft ? null : consult.check}
                generatedBy={consult.generatedBy}
                editing={draft !== null}
                onChange={setDraft}
                onPointClick={setHighlighted}
              />
              {consult.note && (
                <ReviewBar
                  consultId={consult.id}
                  note={consult.note}
                  review={consult.review}
                  draft={draft}
                  onStartEdit={() => setDraft(structuredClone(consult.note))}
                  onCancelEdit={() => setDraft(null)}
                  onSaved={reload}
                  onError={setError}
                />
              )}
              <AskBox patientId={consult.patientId} onError={setError} />
            </section>
            <TranscriptPanel utterances={consult.utterances} highlighted={highlighted} />
          </>
        ) : (
          <p className="placeholder">{selectedId ? "Loading…" : "Choose a consultation."}</p>
        )}
      </main>
    </div>
  );
}
