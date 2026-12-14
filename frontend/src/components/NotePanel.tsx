import { SECTIONS, type NoteCheck, type SoapNote } from "../types";
import { NotePoint } from "./NotePoint";

export function NotePanel(props: {
  note: SoapNote | null;
  check: NoteCheck | null;
  generatedBy: string | null;
  editing: boolean;
  onChange: (note: SoapNote) => void;
  onPointClick: (lines: number[]) => void;
}) {
  const { note, check } = props;
  if (!note) return <p className="placeholder">No note has been generated for this consultation.</p>;

  const findCheck = (section: string, index: number) => check?.points.find((p) => p.section === section && p.index === index);
  const gaps = check?.completeness.filter((c) => !c.captured) ?? [];

  return (
    <div className="note-panel">
      <p className="meta">Draft {props.generatedBy ? `by ${props.generatedBy}` : ""}. Click a point to see its source.</p>
      {gaps.length > 0 && (
        <div className="gaps">
          ⚠️ Mentioned in the consultation but missing from the note:{" "}
          {gaps.map((g) => (
            <button key={g.topic} onClick={() => props.onPointClick(g.mentionedOnLines)}>{g.topic}</button>
          ))}
        </div>
      )}
      {SECTIONS.map((section) => (
        <div key={section} className="section">
          <h3>{section}</h3>
          {note[section].length === 0 ? (
            <p className="empty">Nothing recorded.</p>
          ) : (
            <ul>
              {note[section].map((point, i) => (
                <NotePoint
                  key={i}
                  point={point}
                  check={findCheck(section, i)}
                  editing={props.editing}
                  onClick={props.onPointClick}
                  onChange={(text) =>
                    props.onChange({ ...note, [section]: note[section].map((p, j) => (j === i ? { ...p, text } : p)) })
                  }
                />
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
