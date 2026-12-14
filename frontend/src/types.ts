// Shapes of the JSON the API returns (mirrors src/server.ts).

export type Status = "supported" | "check" | "unsupported";
export type Section = "subjective" | "objective" | "assessment" | "plan";
export const SECTIONS: Section[] = ["subjective", "objective", "assessment", "plan"];

export interface NotePoint { text: string; lines: number[] }
export type SoapNote = Record<Section, NotePoint[]>;

export interface PointCheck { section: Section; index: number; status: Status; reasons: string[]; betterMatch: number | null }
export interface CompletenessItem { topic: string; mentionedOnLines: number[]; captured: boolean }
export interface NoteCheck { points: PointCheck[]; completeness: CompletenessItem[] }

export type ReviewAction = "approve" | "edit" | "reject";
export interface Review { action: ReviewAction; at: string; comment?: string; note?: SoapNote }

export interface ConsultSummary { id: string; patientId: string; date: string; type: string; hasNote: boolean; review: ReviewAction | null }
export interface Utterance { line: number; speaker: "DOCTOR" | "PATIENT"; text: string }
export interface ConsultDetail {
  id: string; patientId: string; date: string; type: string;
  utterances: Utterance[]; note: SoapNote | null; generatedBy: string | null;
  check: NoteCheck | null; review: Review | null;
}

export interface Citation { date: string; line: number }
export interface RecordUsed { consultId: string; date: string; lineStart: number; lineEnd: number; text: string; similarity: number }
export interface AskResult { answer: string; citations: Citation[]; records: RecordUsed[] }
