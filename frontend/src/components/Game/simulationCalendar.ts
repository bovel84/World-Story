/**
 * World Story — Task B: il calendario civile del salto
 * ===================================================
 * Una sola regola per la data mostrata e per `jump_days`: entrambe derivano
 * dalla **stessa** destinazione, calcolata su un calendario UTC.
 *
 * Perché UTC e non `Date` locale: a Europe/Rome la mezzanotte locale è le
 * 23:00 UTC del giorno prima. Passando da `toISOString()` il 1° febbraio
 * tornava «31 gennaio» (30 giorni invece di 31) e il 29 febbraio tornava
 * «28 febbraio» (28 invece di 29). L'ora legale produce lo stesso scarto su
 * marzo/ottobre. Le date ISO `YYYY-MM-DD` sono giorni civili, non istanti:
 * qui si convertono in millisecondi UTC e si leggono con i getter UTC.
 *
 * Il significato dei preset resta quello di calendario (clamp del giorno):
 * 31/01 + 1 mese = 29/02 in un anno bisestile, 28/02 altrimenti.
 */

export interface IsoCalendarDate {
  year: number;
  /** 1-12 (non l'indice JavaScript). */
  month: number;
  day: number;
}

const MONTHS_IT = [
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
];

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** Un giorno civile da `YYYY-MM-DD`; `null` se non è una data reale. */
export function parseIsoDate(value: string | null | undefined): IsoCalendarDate | null {
  const match = ISO_RE.exec(String(value ?? '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const candidate = { year, month, day };
  // Rifiuta i giorni inesistenti (es. 31/02) invece di farli scorrere.
  const ms = utcMillis(candidate);
  const roundTrip = new Date(ms);
  if (roundTrip.getUTCFullYear() !== year
    || roundTrip.getUTCMonth() + 1 !== month
    || roundTrip.getUTCDate() !== day) return null;
  return candidate;
}

function utcMillis(date: IsoCalendarDate): number {
  return Date.UTC(date.year, date.month - 1, date.day);
}

function toIso(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Giorni civili dopo `days` (anche negativi), senza scarti di fuso/DST. */
export function addDaysIso(dateISO: string, days: number): string | null {
  const start = parseIsoDate(dateISO);
  if (!start || !Number.isFinite(days)) return null;
  return toIso(new Date(utcMillis(start) + Math.trunc(days) * DAY_MS));
}

/** Mesi civili dopo `months`, con il giorno limitato all'ultimo del mese. */
export function addMonthsIso(dateISO: string, months: number): string | null {
  const start = parseIsoDate(dateISO);
  if (!start || !Number.isFinite(months)) return null;
  const monthIndex = start.month - 1 + Math.trunc(months);
  const year = start.year + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12 + 1;
  // Giorno 0 del mese successivo = ultimo giorno del mese richiesto.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(start.day, lastDay)).padStart(2, '0')}`;
}

/** Distanza in giorni civili tra due date (positiva se `end` è dopo `start`). */
export function daysBetweenIso(startISO: string, endISO: string): number | null {
  const start = parseIsoDate(startISO);
  const end = parseIsoDate(endISO);
  if (!start || !end) return null;
  return Math.round((utcMillis(end) - utcMillis(start)) / DAY_MS);
}

/** «1 febbraio 1951»; stringa vuota se la data non è un giorno civile. */
export function formatItalianDate(dateISO: string | null | undefined): string {
  const date = parseIsoDate(dateISO);
  if (!date) return '';
  return `${date.day} ${MONTHS_IT[date.month - 1]} ${date.year}`;
}

/**
 * Etichetta di una destinazione che può arrivare già in italiano dal motore
 * oppure come data ISO. Non inventa nulla: un testo non-ISO resta com'è.
 */
export function formatCalendarOrText(value: string | null | undefined): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return ISO_RE.test(text) ? formatItalianDate(text) || text : text;
}
