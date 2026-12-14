import type { NotePoint as Point, PointCheck } from "../types";

const ICON = { supported: "✅", check: "⚠️", unsupported: "❌" } as const;
const LABEL = { supported: "Supported by cited lines", check: "Check this point", unsupported: "Not supported by cited lines" } as const;

/** One line of the note. Clicking it highlights its source lines in the transcript. */
export function NotePoint(props: {
  point: Point;
  check?: PointCheck;
  editing: boolean;
  onChange: (text: string) => void;
  onClick: (lines: number[]) => void;
}) {
  const { point, check } = props;
  if (props.editing) {
    return (
      <li className="note-point editing">
        <input value={point.text} onChange={(e) => props.onChange(e.target.value)} aria-label="Note point text" />
        <span className="lines">L{point.lines.join(", L")}</span>
      </li>
    );
  }
  return (
    <li className={`note-point ${check?.status ?? "unchecked"}`}>
      <button onClick={() => props.onClick(point.lines)} title="Show source lines">
        {check && <span className="icon" aria-label={LABEL[check.status]} title={LABEL[check.status]}>{ICON[check.status]}</span>}
        {/* Plain text: React escapes it, so model output can never become HTML. */}
        <span className="text">{point.text}</span>
        <span className="lines">L{point.lines.join(", L")}</span>
      </button>
      {check && check.reasons.length > 0 && <div className="reasons">{check.reasons.join(" · ")}</div>}
    </li>
  );
}
