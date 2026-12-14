// Finding identifiers and replacing them with numbered placeholders.
// Used ONLY by ingest. Nothing after ingestion needs this file or Presidio.

import { config } from "./config.js";

export type EntityType =
  | "PERSON"
  | "DATE_OF_BIRTH"
  | "NHS_NUMBER"
  | "PHONE"
  | "EMAIL"
  | "ADDRESS"
  | "POSTCODE"
  | "LOCATION";

/** One detected identifier: where it is in the text, and how sure we are. */
export interface Span {
  type: EntityType;
  start: number;
  end: number; // exclusive
  score: number;
  source: string; // which recogniser found it (for debugging counts, never the value)
}

/** Anything that finds spans in a piece of text: Presidio, or a fake one in tests. */
export type Analyzer = (text: string) => Promise<Span[]>;

// ---------------------------------------------------------------------------
// Presidio
// ---------------------------------------------------------------------------

// We list entities explicitly so DATE_TIME is never requested: it flags
// durations like "four days", which are clinically important.
const PRESIDIO_ENTITIES: Record<string, EntityType> = {
  PERSON: "PERSON",
  LOCATION: "LOCATION",
  PHONE_NUMBER: "PHONE",
  EMAIL_ADDRESS: "EMAIL",
  UK_NHS: "NHS_NUMBER",
  UK_POSTCODE: "POSTCODE",
};

interface PresidioResult {
  entity_type: string;
  start: number;
  end: number;
  score: number;
}

export function presidioAnalyzer(url: string = config.presidioUrl): Analyzer {
  return async (text) => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          language: "en",
          entities: Object.keys(PRESIDIO_ENTITIES),
          score_threshold: 0.4,
        }),
      });
    } catch {
      throw new Error(
        `Cannot reach Presidio at ${url}. Start it with: docker compose --profile tools up -d presidio-analyzer`,
      );
    }
    // Don't include the response body: Presidio may echo the text back.
    if (!response.ok) throw new Error(`Presidio returned HTTP ${response.status}`);

    const results = (await response.json()) as PresidioResult[];
    return results
      .filter((r) => r.entity_type in PRESIDIO_ENTITIES)
      .map((r) => ({
        type: PRESIDIO_ENTITIES[r.entity_type],
        start: r.start,
        end: r.end,
        score: r.score,
        source: `presidio:${r.entity_type}`,
      }));
  };
}

// ---------------------------------------------------------------------------
// Our own UK patterns
// ---------------------------------------------------------------------------

const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";
const ORDINAL_WORDS =
  "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|" +
  "fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty-\\w+|thirtieth|thirty-first";
const DAY = `(?:\\d{1,2}(?:st|nd|rd|th)?|${ORDINAL_WORDS})`;
const YEAR = "(?:19|20)\\d{2}";
const STREET_SUFFIX =
  "Road|Street|Avenue|Grove|Lane|Close|Drive|Way|Crescent|Place|Terrace|Gardens|Court|Square|Hill|Park|Row|Walk|Rise|View|Mews";

interface PatternRule {
  type: EntityType;
  regex: RegExp;
  score: number;
  source: string;
  group?: number; // if set, only this capture group is the identifier
}

const RULES: PatternRule[] = [
  // Dates that include a YEAR are treated as dates of birth. Durations ("four days",
  // "since Sunday", "last month") have no year, so they are never matched.
  { type: "DATE_OF_BIRTH", source: "dob-numeric", score: 0.95, regex: new RegExp(`\\b\\d{1,2}[/.-]\\d{1,2}[/.-]${YEAR}\\b`, "g") },
  { type: "DATE_OF_BIRTH", source: "dob-words", score: 0.95, regex: new RegExp(`\\b${DAY}(?: of)? (?:${MONTHS}),? ${YEAR}\\b`, "gi") },
  { type: "DATE_OF_BIRTH", source: "dob-month-first", score: 0.95, regex: new RegExp(`\\b(?:${MONTHS}) ${DAY},? ${YEAR}\\b`, "gi") },

  { type: "NHS_NUMBER", source: "nhs", score: 0.6, regex: /\b\d{3}[ -]?\d{3}[ -]?\d{4}\b/g },

  { type: "PHONE", source: "uk-mobile", score: 0.85, regex: /(?:\+44\s?7\d{3}|\b07\d{3})\s?\d{3}\s?\d{3}\b/g },
  { type: "PHONE", source: "uk-landline", score: 0.85, regex: /(?:\+44\s?|\b0)[12]\d{2,4}\s?\d{3}\s?\d{3,4}\b/g },

  { type: "POSTCODE", source: "uk-postcode", score: 0.9, regex: /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/g },

  {
    type: "ADDRESS",
    source: "uk-street",
    score: 0.9,
    regex: new RegExp(`\\b(?:Flat \\d+[A-Z]?,?\\s)?\\d+[A-Z]?,?\\s(?:[A-Z][a-z]+\\s){1,3}(?:${STREET_SUFFIX})\\b`, "g"),
  },

  // Relatives named in passing: "my brother Graham". Only the name is replaced.
  {
    type: "PERSON",
    source: "relative",
    score: 0.9,
    group: 1,
    regex: /\b[Mm]y (?:brother|sister|wife|husband|partner|son|daughter|mother|mum|father|dad|aunt|uncle|cousin|nephew|niece|grandson|granddaughter|friend|carer) ([A-Z][a-z]+)\b/g,
  },
];

/** NHS numbers have a mod-11 check digit. A valid one makes us more confident. */
export function isValidNhsNumber(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 10) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(digits[i]) * (10 - i);
  const check = 11 - (sum % 11);
  const expected = check === 11 ? 0 : check;
  return expected !== 10 && expected === Number(digits[9]);
}

export function findPatternSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const rule of RULES) {
    for (const match of text.matchAll(rule.regex)) {
      const whole = match[0];
      const part = rule.group ? match[rule.group] : whole;
      // The captured group is at the end of the match in our rules.
      const start = match.index + whole.length - part.length;
      let score = rule.score;
      if (rule.type === "NHS_NUMBER" && isValidNhsNumber(part)) score = 0.95;
      spans.push({ type: rule.type, start, end: start + part.length, score, source: rule.source });
    }
  }
  return spans;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The patient's own name (from the header) is a known identifier: always replace it. */
export function findKnownNameSpans(text: string, names: string[]): Span[] {
  const spans: Span[] = [];
  for (const name of names) {
    if (name.length < 2) continue;
    const regex = new RegExp(`\\b${escapeRegex(name)}\\b`, "gi");
    for (const m of text.matchAll(regex)) {
      spans.push({ type: "PERSON", start: m.index, end: m.index + m[0].length, score: 1, source: "known-name" });
    }
  }
  return spans;
}

// ---------------------------------------------------------------------------
// Overlaps and placeholders
// ---------------------------------------------------------------------------

/**
 * When two detections overlap, keep the higher-confidence one
 * (on a tie, the longer one). Returns spans sorted by position.
 */
export function resolveOverlaps(spans: Span[]): Span[] {
  const byPriority = [...spans].sort(
    (a, b) => b.score - a.score || b.end - b.start - (a.end - a.start) || a.start - b.start,
  );
  const kept: Span[] = [];
  for (const span of byPriority) {
    const clashes = kept.some((k) => span.start < k.end && k.start < span.end);
    if (!clashes) kept.push(span);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/** Same value → same key, ignoring case, spacing and punctuation differences. */
function normalise(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Remembers which placeholder each value got, for ONE patient, so "Margaret Ellison"
 * is [PERSON_1] in every one of that patient's consultations.
 */
export class KeyMap {
  private byValue = new Map<string, string>(); // normalised value -> placeholder
  private counters = new Map<EntityType, number>();
  readonly entries: Record<string, string> = {}; // placeholder -> original value (goes to keys/)
  readonly rawValues = new Set<string>(); // every raw string replaced (for the leak guard)

  placeholderFor(type: EntityType, value: string): string {
    const key = `${type}:${normalise(value)}`;
    this.rawValues.add(value);
    const existing = this.byValue.get(key);
    if (existing) return existing;

    const n = (this.counters.get(type) ?? 0) + 1;
    this.counters.set(type, n);
    const placeholder = `[${type}_${n}]`;
    this.byValue.set(key, placeholder);
    this.entries[placeholder] = value;
    return placeholder;
  }

  /** Make the full name and each part of it share one placeholder. */
  seedName(fullName: string): string {
    const placeholder = this.placeholderFor("PERSON", fullName);
    for (const part of fullName.split(/\s+/)) {
      if (part.length >= 2) {
        this.byValue.set(`PERSON:${normalise(part)}`, placeholder);
        this.rawValues.add(part);
      }
    }
    return placeholder;
  }
}

/** Replace each span with its placeholder. Spans must not overlap. */
export function pseudonymise(text: string, spans: Span[], keys: KeyMap): string {
  let out = "";
  let cursor = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    out += text.slice(cursor, span.start) + keys.placeholderFor(span.type, text.slice(span.start, span.end));
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

/**
 * Leak guard: does any value we replaced somewhere still appear anywhere in the output?
 * Returns how many leaks were found (never the values themselves).
 */
export function countLeaks(safeText: string, keys: KeyMap): number {
  let leaks = 0;
  for (const value of keys.rawValues) {
    if (new RegExp(`\\b${escapeRegex(value)}\\b`, "i").test(safeText)) leaks++;
  }
  return leaks;
}

/** Find and replace every identifier in one piece of text. */
export async function redactText(
  text: string,
  keys: KeyMap,
  knownNames: string[],
  analyzer: Analyzer,
): Promise<string> {
  const spans = [
    ...findKnownNameSpans(text, knownNames),
    ...findPatternSpans(text),
    ...(await analyzer(text)),
  ];
  return pseudonymise(text, resolveOverlaps(spans), keys);
}
