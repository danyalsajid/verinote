import { useEffect, useRef } from "react";
import type { Utterance } from "../types";

/** The transcript, with the lines a note point cites highlighted and scrolled into view. */
export function TranscriptPanel(props: { utterances: Utterance[]; highlighted: number[] }) {
  const lineRefs = useRef(new Map<number, HTMLLIElement>());

  // Runs after React has drawn the new highlight: scroll the first cited line into view.
  useEffect(() => {
    const first = Math.min(...props.highlighted);
    lineRefs.current.get(first)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [props.highlighted]);

  return (
    <section className="column transcript" aria-label="Transcript">
      <h2>Transcript</h2>
      <ol>
        {props.utterances.map((u) => (
          <li
            key={u.line}
            ref={(el) => { if (el) lineRefs.current.set(u.line, el); else lineRefs.current.delete(u.line); }}
            className={`${u.speaker.toLowerCase()} ${props.highlighted.includes(u.line) ? "highlight" : ""}`}
          >
            <span className="line-no">{u.line}</span>
            <span className="speaker">{u.speaker === "DOCTOR" ? "Doctor" : "Patient"}</span>
            <span>{u.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
