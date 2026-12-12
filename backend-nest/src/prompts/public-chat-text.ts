/**
 * P0.1a — Politica condivisa per il testo pubblico di una replica.
 *
 * Il modello risponde con un involucro tecnico `{message}` (a volte dentro un
 * blocco markdown). Solo il contenuto di `message` può diventare dialogo:
 * un oggetto senza messaggio, un JSON annidato o una frase tagliata non sono
 * mai una battuta. Il parser è puro e senza dipendenze, così anche il confine
 * del Governo (Task 2) può riusarlo senza toccare le direttive validate.
 *
 * Due politiche distinte, perché servono a due momenti diversi:
 *  - `publicChatText` — testo NUOVO generato dal modello. Serve punteggiatura
 *    chiara: senza una chiusura vera si tiene solo la frase completa che la
 *    precede, altrimenti null (nessuna ipotesi grammaticale, rigenerazione
 *    limitata a monte).
 *  - `legacyChatText` — riga già salvata da leggere. Una battuta breve e pulita
 *    senza punto finale resta leggibile; involucri, array e JSON tecnici no.
 */

const SIMPLE_ESCAPES: Record<string, string> = {
  '"': '"', '\\': '\\', '/': '/', n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0',
};

const TERMINAL = /[.!?…]["'»)\]]*$/;

/** Toglie un blocco markdown, anche quando la chiusura è andata persa. */
function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const closed = trimmed.match(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?```\s*$/);
  if (closed) return closed[1].trim();
  const open = trimmed.match(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*)$/);
  return open ? open[1].trim() : trimmed;
}

function hasOddQuote(text: string): boolean {
  return (text.match(/"/g) || []).length % 2 === 1;
}

/** Tag del parlante in apertura (`[Francia]`, `[Regno Unito]:`). Solo un nome:
 *  niente virgolette, graffe, virgole o due punti interni, così un array JSON
 *  (anche tagliato) non può mai passare per prosa. */
const SPEAKER_TAG = /^\[\s*\p{L}[^\][{}",:\\\n]{0,59}\]\s*:?\s*/u;

/** Corpo dopo un tag del parlante, oppure null se il testo apre con un array o
 *  un elenco tecnico. Un testo che non apre con `[` resta intatto. */
function withoutSpeakerTag(text: string): string | null {
  if (!text.startsWith('[')) return text;
  const tag = SPEAKER_TAG.exec(text);
  if (!tag) return null;
  const body = text.slice(tag[0].length).trim();
  // Un tag deve introdurre prosa: mai un altro involucro o un array.
  if (!body || /^[\[{"]/.test(body)) return null;
  return body;
}

/**
 * Testo naturale, senza materiale tecnico: nessun involucro, nessun array,
 * nessun segnaposto. Non giudica la completezza della frase.
 */
function naturalText(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (text.includes('\u0000')) return null;
  if (/\\$/.test(text)) return null;
  // Un tag del parlante è prosa legittima: si toglie e si continua a leggere.
  if (text.startsWith('[')) {
    const body = withoutSpeakerTag(text);
    return body ? naturalText(body) : null;
  }
  // Un oggetto dentro message è un altro livello tecnico, non una battuta.
  if (/^\s*\{/.test(text)) return null;
  // Un involucro letterale incollato dentro message.
  if (/"message"\s*:/.test(text)) return null;
  // Il vecchio segnaposto «…» non è una battuta.
  if (/^[…\.]{1,3}$/.test(text)) return null;
  return text;
}

/** Solo le frasi complete iniziali di un valore tagliato. */
function leadingCompleteSentences(value: string): string | null {
  const boundary = /[.!?…]+["'»)\]]*(?=\s|$)/g;
  let end = -1;
  for (const match of value.matchAll(boundary)) end = (match.index ?? 0) + match[0].length;
  const recovered = end > 0 ? value.slice(0, end).trim() : '';
  return recovered || null;
}

/**
 * Testo generato: solo una frase chiusa da punteggiatura chiara. Se la coda è
 * tagliata si tiene la frase completa che la precede; nessuna ipotesi
 * grammaticale e nessun completamento inventato.
 */
function generatedText(value: string): string | null {
  const text = naturalText(value);
  if (!text) return null;
  if (hasOddQuote(text)) return null;
  if (TERMINAL.test(text)) return text;
  const recovered = leadingCompleteSentences(text);
  return recovered ? naturalText(recovered) : null;
}

/**
 * Riga legacy già salvata: si mostra il testo naturale anche senza punteggiatura
 * finale (vecchie battute brevi), ma un involucro tagliato viene comunque
 * ridotto alle frasi complete e il materiale tecnico resta escluso.
 */
function legacyText(value: string): string | null {
  return naturalText(value);
}

function legacyMessageText(value: string): string | null {
  const text = legacyText(value);
  if (!text) return null;
  if (TERMINAL.test(text)) return text;
  const recovered = leadingCompleteSentences(text);
  return recovered ? legacyText(recovered) : text;
}

interface PartialMessage {
  value: string;
  closed: boolean;
  truncatedEscape: boolean;
}

/** Legge il valore di `message` anche quando il JSON esterno è tagliato. */
function readPartialMessage(envelope: string): PartialMessage | null {
  const start = envelope.match(/"message"\s*:\s*"/);
  if (!start) return null;
  let index = (start.index ?? 0) + start[0].length;
  let value = '';
  while (index < envelope.length) {
    const char = envelope[index];
    if (char === '\\') {
      const escape = envelope[index + 1];
      if (escape === undefined) return { value, closed: false, truncatedEscape: true };
      if (escape === 'u') {
        const hex = envelope.slice(index + 2, index + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return { value, closed: false, truncatedEscape: true };
        value += String.fromCharCode(parseInt(hex, 16));
        index += 6;
        continue;
      }
      value += SIMPLE_ESCAPES[escape] ?? escape;
      index += 2;
      continue;
    }
    if (char === '"') return { value, closed: true, truncatedEscape: false };
    value += char;
    index += 1;
  }
  return { value, closed: false, truncatedEscape: false };
}

function envelopeCandidates(unfenced: string): string[] {
  const candidates = [unfenced];
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(unfenced.slice(start, end + 1));
  return candidates;
}

/** Valore di `message` di un involucro valido, oppure null se la forma è sbagliata. */
function envelopeMessage(unfenced: string): { found: boolean; value?: string } {
  for (const candidate of envelopeCandidates(unfenced)) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      // Un involucro esiste: se la forma è sbagliata non si ricade sulla prosa.
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { found: true };
      const message = (parsed as { message?: unknown }).message;
      return { found: true, value: typeof message === 'string' ? message : undefined };
    } catch { /* candidato incompleto: si prova il successivo */ }
  }
  return { found: false };
}

/**
 * Restituisce il testo naturale da mostrare per una replica NUOVA, oppure
 * `null` quando non è utilizzabile: nessun segnaposto, nessun involucro,
 * nessuna clausola tagliata.
 */
export function publicChatText(raw: string): string | null {
  const unfenced = stripFence(String(raw ?? ''));
  if (!unfenced) return null;
  // Un tag del parlante apre la prosa; un array apre materiale tecnico.
  const text = withoutSpeakerTag(unfenced);
  if (!text) return null;

  const envelopeLike = text.startsWith('{') || /"message"\s*:/.test(text);
  if (!envelopeLike) return generatedText(text);

  const envelope = envelopeMessage(text);
  if (envelope.found) return envelope.value === undefined ? null : generatedText(envelope.value);

  // JSON tagliato: recupera la parte di message composta da frasi complete.
  const partial = readPartialMessage(text.slice(Math.max(0, text.indexOf('{'))));
  if (!partial || partial.truncatedEscape) return null;
  const body = partial.closed ? generatedText(partial.value) : leadingCompleteSentences(partial.value);
  return body ? generatedText(body) : null;
}

/**
 * Testo pubblico di una riga già salvata (lettura legacy, nessuna riscrittura).
 * Una battuta breve senza punteggiatura resta leggibile; involucri tecnici,
 * array e segnaposto non diventano mai dialogo.
 */
export function legacyChatText(raw: string): string | null {
  const unfenced = stripFence(String(raw ?? ''));
  if (!unfenced) return null;
  const text = withoutSpeakerTag(unfenced);
  if (!text) return null;

  const envelopeLike = text.startsWith('{') || /"message"\s*:/.test(text);
  if (!envelopeLike) return legacyText(text);

  const envelope = envelopeMessage(text);
  if (envelope.found) return envelope.value === undefined ? null : legacyMessageText(envelope.value);

  const partial = readPartialMessage(text.slice(Math.max(0, text.indexOf('{'))));
  if (!partial || partial.truncatedEscape) return null;
  const body = partial.closed ? legacyMessageText(partial.value) : leadingCompleteSentences(partial.value);
  return body ? legacyText(body) : null;
}
