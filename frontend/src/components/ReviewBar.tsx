import { useState } from "react";
import { review } from "../api";
import type { Review, ReviewAction, SoapNote } from "../types";

/** Approve, edit or reject the note. Every decision is saved with a timestamp. */
export function ReviewBar(props: {
  consultId: string;
  note: SoapNote;
  review: Review | null;
  draft: SoapNote | null;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
}) {
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(action: ReviewAction) {
    setBusy(true);
    try {
      await review(props.consultId, action, {
        ...(action === "edit" ? { note: props.draft! } : {}),
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      });
      setComment("");
      props.onSaved();
    } catch (err) {
      props.onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="review-bar">
      {props.review && (
        <p className="meta">
          Last review: <strong>{props.review.action}</strong> at {new Date(props.review.at).toLocaleString("en-GB")}
          {props.review.comment && ` (“${props.review.comment}”)`}
        </p>
      )}
      <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000}
        placeholder="Optional comment" aria-label="Review comment" />
      {props.draft ? (
        <>
          <button disabled={busy} onClick={() => send("edit")}>Save edits</button>
          <button disabled={busy} onClick={props.onCancelEdit}>Cancel</button>
        </>
      ) : (
        <>
          <button disabled={busy} className="approve" onClick={() => send("approve")}>Approve</button>
          <button disabled={busy} onClick={props.onStartEdit}>Edit</button>
          <button disabled={busy} className="reject" onClick={() => send("reject")}>Reject</button>
        </>
      )}
    </div>
  );
}
