/**
 * World Story — Formattazione condivisa del Dossier Nazione (U03 µ1)
 * ===============================================================
 * Denaro, unità e periodi formattati in modo coerente e leggibile in
 * italiano. Funzioni pure, testate. Nessuna logica di gioco: solo
 * presentazione.
 *
 * Regole:
 *  - valori null/undefined/non-finiti → «—» (mai "NaN" o "undefined");
 *  - raggruppamento delle migliaia DETERMINISTICO (`.`), decimale `,`:
 *    non dipende dai dati ICU del runtime (che in Node non raggruppano
 *    i numeri a 4 cifre);
 *  - denaro col `+` esplicito opzionale sui soli positivi; il meno è sempre
 *    conservato e un valore che arrotonda a zero non mostra segno;
 *  - periodi da date ISO (YYYY-MM-DD) letti come calendario di simulazione,
 *    mai come timestamp locale (stesso pattern di ChatsPanel).
 */

/** Il meno tipografico (U+2212), unico segno negativo del formattatore condiviso. */
const MINUS = '−';

/** Magnitudine effettivamente resa dopo l'arrotondamento a `decimals` cifre.
 * `Math.abs` allinea il calcolo a `groupThousands`, che formatta il valore
 * assoluto: segno e corpo devono guardare la stessa cifra. */
function roundedMagnitude(value: number, decimals: number): number {
  return Number(Math.abs(value).toFixed(decimals));
}

/** Segno da anteporre: il meno è SEMPRE conservato, il `+` solo su richiesta.
 * Il segno si decide **dopo** l'arrotondamento: un valore che si legge «0,00»
 * non mostra né `−0,00` né un `+` decorativo, mentre un negativo che arrotonda
 * a una cifra diversa da zero conserva il meno. Il corpo di `groupThousands` è
 * assoluto, quindi il segno si decide qui una volta sola: nessuna funzione può
 * perdere il meno né sommarlo due volte. */
function signPrefix(value: number, decimals: number, withPlus = false): string {
  if (roundedMagnitude(value, decimals) === 0) return '';
  if (value < 0) return MINUS;
  return withPlus ? '+' : '';
}

/** Raggruppa la parte intera con `.` e usa `,` come decimale (it-IT).
 * Il corpo è assoluto: il segno lo antepone `signPrefix`, così non nasce mai
 * un `-` duplicato e nessuna funzione può perdere il meno. */
function groupThousands(value: number, decimals: number): string {
  const abs = Math.abs(value);
  const fixed = abs.toFixed(decimals);
  const dot = fixed.indexOf('.');
  const intPart = dot === -1 ? fixed : fixed.slice(0, dot);
  const decPart = dot === -1 ? '' : fixed.slice(dot + 1);
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return grouped + (decPart ? `,${decPart}` : '');
}

/** Numero intero/unità con separatore delle migliaia it-IT. */
export function formatNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${signPrefix(value, 0)}${groupThousands(value, 0)}`;
}

export interface FormatMoneyOptions {
  /** Simbolo/valuta da appendere (es. 'mld', 'TEST', '$'). */
  currency?: string;
  /** Cifre decimali (default 0). */
  decimals?: number;
  /** Antepone `+` esplicito ai SOLI valori positivi; il meno è sempre
   * conservato e nessuno dei due segni compare su un valore che arrotonda a zero. */
  sign?: boolean;
}

/** Denaro formattato con separatore it-IT e segno opzionale. */
export function formatMoney(
  value: number | null | undefined,
  opts: FormatMoneyOptions = {},
): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const decimals = opts.decimals ?? 0;
  const sign = signPrefix(value, decimals, opts.sign);
  const currency = opts.currency ? ` ${opts.currency}` : '';
  const body = groupThousands(value, decimals);
  return `${sign}${body}${currency}`;
}

/** Percentuale formattata (es. 42,5%). Il meno è conservato. */
export function formatPercent(value: number | null | undefined, decimals = 0): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${signPrefix(value, decimals)}${groupThousands(value, decimals)}%`;
}

/** Percentuale con decimali solo se il valore non è intero (es. 41,6%, 100%). */
export function formatPercentCompact(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return formatPercent(value, Number.isInteger(value) ? 0 : 1);
}

/* ===========================================================================
 * WS-GOVOFFICE-05B — Il formato delle cifre del ministro (unico punto di verità)
 * ===========================================================================
 * Il motore produce i valori PIENI («0.06575272084693667»): sono la sorgente di
 * verità e **non si toccano** (decisione A dell'autore). Qui si formattano solo
 * alla resa, con una regola sola e riusabile:
 *
 *  - valori assoluti → 2 decimali, virgola it-IT, punto per le migliaia;
 *  - percentuali (unità che contiene «%») → 1 decimale;
 *  - una cifra non numerica/ignota NON diventa 0: torna com'era, e il chiamante
 *    la rende «—» se la provenienza è `unknown`.
 *
 * Nessun `toFixed` sparso: `groupThousands` resta l'unica implementazione del
 * raggruppamento, così l'arrotondamento non diverge fra i punti dell'app.
 */

/** Unità di conteggio: nessun decimale («7.105 uomini», non «7.105,00 uomini»). */
const INTEGER_UNITS = /^(?:uomini|reparti|conteggio|persone)$/i;

/** Cifre decimali per unità: 1 per le percentuali, 0 per i conteggi, 2 per il resto. */
export function decimalsForUnit(unit: string): number {
  const clean = String(unit ?? '').trim();
  if (clean.includes('%')) return 1;
  if (INTEGER_UNITS.test(clean)) return 0;
  return 2;
}

/** Numero con decimali fissi, virgola it-IT, punto per le migliaia, segno conservato. */
export function formatDecimal(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${signPrefix(value, decimals)}${groupThousands(value, decimals)}`;
}

/**
 * Il valore di una cifra del motore, leggibile: 2 decimali (1 se percentuale),
 * con l'unità accanto come oggi (`0,06 mld`, `29,4 %`).
 *
 * `value` è la stringa piena del motore; se non è numerica torna com'era (non si
 * inventa uno zero). Una cifra con provenienza `unknown` non arriva qui: il
 * chiamante la rende «—» prima (vedi `isUnknown`).
 */
export function formatFigureValue(value: string | number, unit: string): string {
  const raw = typeof value === 'number' ? String(value) : String(value).trim();
  const n = raw === '' ? NaN : Number(raw);
  if (!Number.isFinite(n)) return `${raw} ${unit}`.trim();
  return `${formatDecimal(n, decimalsForUnit(unit))} ${unit}`.trim();
}

/**
 * Le cifre DENTRO il testo del motore (il «perché», l'apertura, i bisogni).
 *
 * Il motore scrive i valori pieni anche nella prosa («Il saldo è 0.06575272084693667
 * mld (0.2% del PIL)»). Qui si formattano **solo i decimali** — 2 cifre, 1 se
 * seguiti da «%». Gli interi NON si toccano: «Ho 1 cosa» resta «Ho 1 cosa», un
 * anno non diventa «2.000», e un numero già raggruppato («61.000.000») non si
 * spezza.
 */
export function formatNarratedDecimals(text: string): string {
  if (!text) return text;
  return text.replace(
    /(-?\d+\.\d+)(\s*%?)/g,
    (match: string, raw: string, suffix: string, offset: number, whole: string) => {
      // Non toccare un numero incastrato in un altro:
      // - preceduto da cifra o punto (parte di «61.000.000»);
      // - seguito da «.cifra» (ancora una parte di «61.000.000»);
      // il punto di fine frase NON blocca invece la formattazione.
      const before = whole[offset - 1];
      const after = whole.slice(offset + match.length);
      if (before && /[\d.]/.test(before)) return match;
      if (after.startsWith('.') && /\d/.test(after[1] ?? '')) return match;
      const n = Number(raw);
      if (!Number.isFinite(n)) return match;
      return `${formatDecimal(n, suffix.includes('%') ? 1 : 2)}${suffix}`;
    },
  );
}

/**
 * Testo del motore leggibile: decimali con la virgola («108.7%» → «108,7%») e
 * interi di 4–6 cifre senza separatore raggruppati («7105 uomini» → «7.105
 * uomini»). Non tocca anni (1900–2100), date ISO, identificativi o numeri già
 * raggruppati. Unico formatter condiviso da schermate, cronaca e ricevute.
 */
export function formatEngineProse(text: string): string {
  const raw = String(text ?? '');
  // I numeri già raggruppati («61.000») non sono decimali: si mettono al riparo
  // dal formatter dei decimali e si rimettono intatti.
  const saved: string[] = [];
  const shielded = raw.replace(/(?<![\d.,A-Za-z])(\d{1,3}(?:\.\d{3})+)(?![\d.,A-Za-z])/g, match => {
    saved.push(match);
    return `\uE000${saved.length - 1}\uE001`;
  });
  const normalized = formatNarratedDecimals(shielded)
    .replace(/\uE000(\d+)\uE001/g, (_m, index: string) => saved[Number(index)] ?? '');
  // Interi di 4–6 cifre senza separatore → punto delle migliaia (non anni).
  return normalized.replace(
    /(?<![\d.,/:\-+A-Za-z])(\d{4,6})(?![\d.,/:%\-+A-Za-z])/g,
    (match, digits: string) => {
      const n = Number(digits);
      if (n >= 1900 && n <= 2100) return match;
      return groupThousands(n, 0);
    },
  );
}

/** Data ISO (YYYY-MM-DD) letta come calendario di simulazione. */
export function formatDate(iso?: string | null): string {
  return formatDateOr(iso, '—');
}

/**
 * N08 — unica implementazione della data breve del dossier.
 *
 * Il Dossier (`NationDock/format.ts`) aveva una **seconda** copia di questa
 * funzione, identica nella regola e diversa solo nel fallback («Data non
 * pubblicata» invece di «—»). Due copie della stessa regola divergono: qui la
 * regola è una sola e il fallback è un **parametro**, così ogni chiamante
 * dichiara il proprio senza riscriverla.
 *
 * La lettura è sempre a calendario: la data ISO si interpreta come giorno di
 * simulazione, mai come timestamp locale (`new Date('1951-01-01')` darebbe UTC e
 * in un fuso a ovest slitterebbe di un giorno — difetto documentato in HudBar).
 */
export function formatDateOr(iso: string | null | undefined, fallback: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return iso ? String(iso) : fallback;
  const months = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

/** Quota di una misura negoziata: percentuale it-IT senza zeri inutili. */
export function formatMeasureShare(sharePct: number | null | undefined): string {
  return formatPercentCompact(sharePct);
}

/** Importo numerico di una misura: separatore delle migliaia, virgola se decimale. */
export function formatMeasureAmount(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  return Number.isInteger(amount) ? formatNumber(amount) : formatDecimal(amount, 2);
}

/** Testo di una misura: se è un numero grezzo (5430, 41.6) lo formatta in it-IT. */
export function formatMeasureText(value: string | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return raw;
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  const decimals = raw.includes('.') ? Math.min(4, raw.split('.')[1].length) : 0;
  return decimals === 0 ? formatNumber(n) : formatDecimal(n, decimals);
}

/** Data italiana estesa «1 gennaio 2000» da un giorno ISO YYYY-MM-DD. */
export function formatDateLong(iso?: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? '').trim());
  if (!m) return String(iso ?? '');
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!isCivilDay(year, month, day)) return String(iso ?? '');
  const months = [
    'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
    'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
  ];
  return `${day} ${months[month - 1]} ${year}`;
}

/** Giorno esistente nel calendario civile gregoriano (anni 1–9999). */
function isCivilDay(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= daysInMonth;
}

/**
 * Data civile GG/MM/AAAA (calendario di simulazione, mai timestamp locale).
 *
 * Solo una data ISO **autonoma** (`YYYY-MM-DD`) viene convertita: un timestamp,
 * un ID composito o una data dentro la prosa non sono giorni civili da
 * mostrare e tornano al fallback del chiamante. Anche la data deve esistere
 * davvero: il 31 aprile o il 29 febbraio di un anno non bisestile non
 * diventano GG/MM/AAAA per il solo fatto di avere la forma giusta.
 */
export function formatDateNumeric(iso: string | null | undefined, fallback = ''): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return fallback;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return isCivilDay(year, month, day) ? `${m[3]}/${m[2]}/${m[1]}` : fallback;
}

/**
 * Prova del 13/12 — mai una data ISO grezza a schermo: ogni giorno civile
 * `YYYY-MM-DD` dentro un testo (prosa del modello, titoli del server)
 * diventa GG/MM/AAAA. Timestamp (`…T10:00`), intervalli numerici più lunghi e
 * giorni inesistenti restano come sono.
 */
export function humanizeIsoDates(text: string | null | undefined): string {
  return String(text ?? '').replace(/(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d-]|T\d)/g, (match, y, mo, d) =>
    isCivilDay(Number(y), Number(mo), Number(d)) ? `${d}/${mo}/${y}` : match);
}

/** Periodo da data di inizio a data di fine (es. "1 gen 1951 — 4 gen 1951"). */
export function formatPeriod(start?: string | null, end?: string | null): string {
  const s = formatDate(start);
  const e = formatDate(end);
  if (s !== '—' && e !== '—') return `${s} — ${e}`;
  return s !== '—' ? s : e;
}
