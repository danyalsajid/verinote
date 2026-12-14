// All calls to the server live here. Components never call fetch() directly.
import type { AskResult, ConsultDetail, ConsultSummary, Review, ReviewAction, SoapNote } from "./types";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const listConsults = () => call<{ consults: ConsultSummary[] }>("/api/consults").then((b) => b.consults);

export const getConsult = (id: string) => call<ConsultDetail>(`/api/consults/${encodeURIComponent(id)}`);

export const ask = (patientId: string, question: string) =>
  call<AskResult>("/api/ask", { method: "POST", body: JSON.stringify({ patientId, question }) });

export const review = (id: string, action: ReviewAction, extra: { note?: SoapNote; comment?: string } = {}) =>
  call<Review>(`/api/consults/${encodeURIComponent(id)}/review`, { method: "POST", body: JSON.stringify({ action, ...extra }) });
