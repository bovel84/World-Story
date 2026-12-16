/**
 * Formato numerico italiano condiviso (16 dicembre 2026).
 * =====================================================
 * Un solo formatter per i testi che il giocatore legge: virgola decimale,
 * punto per le migliaia (`new Intl.NumberFormat('it-IT')`). I valori pieni del
 * motore restano numeri: qui si formatta solo la resa.
 */
const formatters = new Map<number, Intl.NumberFormat>();
function formatter(decimals: number): Intl.NumberFormat {
  const key = Math.max(0, Math.trunc(decimals));
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: key, useGrouping: true });
    formatters.set(key, f);
  }
  return f;
}

/** Numero in italiano: `itNumber(7105)` → «7.105», `itNumber(108.7, 1)` → «108,7». */
export function itNumber(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return formatter(decimals).format(Number(value));
}

/** Data lunga italiana da ISO: «2030-01-01» → «1 gennaio 2030». */
export function itDate(iso?: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  if (!m) return String(iso ?? '');
  const months = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

/**
 * Testo con numeri all'italiana: converte i decimali col punto («108.7%» →
 * «108,7%») e raggruppa gli interi di 4–6 cifre che non siano anni né date né
 * identificativi. I numeri già raggruppati («61.000») restano intatti.
 */
export function itText(text: string): string {
  return String(text ?? '')
    // Decimali col punto → virgola (anche dopo migliaia già raggruppate).
    .replace(/(?<![\d.,A-Za-z])(\d{1,3}(?:\.\d{3})+|\d+)\.(\d{1,2})(?!\d)/g,
      (_match, whole: string, frac: string) => `${whole},${frac}`)
    // Interi di 4–6 cifre senza separatore → punto delle migliaia (non anni).
    .replace(/(?<![\d.,/:\-A-Za-z])(\d{4,6})(?![\d.,/:%\-A-Za-z])/g, (match, digits: string) => {
      const n = Number(digits);
      if (n >= 1900 && n <= 2100) return match;
      return formatter(0).format(n);
    });
}
