import type { ConsultSummary } from "../types";

const REVIEW_LABEL = { approve: "approved", edit: "edited", reject: "rejected" } as const;

export function ConsultList(props: { consults: ConsultSummary[]; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <nav className="consult-list" aria-label="Consultations">
      <h2>Consultations</h2>
      <ul>
        {props.consults.map((c) => (
          <li key={c.id}>
            <button className={c.id === props.selectedId ? "selected" : ""} onClick={() => props.onSelect(c.id)}>
              <strong>{c.patientId}</strong> {c.date}
              <span className="meta">
                {c.type}
                {!c.hasNote && " · no note"}
                {c.review && ` · ${REVIEW_LABEL[c.review]}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
