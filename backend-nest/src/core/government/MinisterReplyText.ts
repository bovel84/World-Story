/**
 * P0.1b — Il confine della risposta del Governo.
 * ==============================================
 *
 * Il provider può rispondere con un involucro tecnico `{"message":"…"}`
 * invece della prosa nativa del protocollo di Governo. Un involucro non è un
 * intervento: la sua parte tecnica non deve arrivare allo stream, alla
 * cronologia salvata (JEV) né alla Tavola. Ma il protocollo nativo — prosa +
 * direttive `decision`/`tavola`/`consiglio` — non cambia: il testo fuori da un
 * involucro genuino è restituito **identico**, senza giudicarne la
 * punteggiatura (una prosa nativa conclusa non richiede una rigenerazione).
 * Anche una risposta che *apre* con una direttiva nativa resta byte per byte:
 * il suo corpo JSON non è un involucro.
 *
 * Il valore di `message` riusa la politica di Task 1 (`publicChatText`): solo
 * testo naturale e completo, mai una clausola tagliata. Le direttive validate
 * vengono estratte **prima**, così l'involucro non le perde: restano nel
 * payload e il client le applica come nella prosa nativa. Una direttiva ancora
 * dentro un involucro tagliato non è «esterna»: non si indovina e non si applica
 * a metà.
 *
 * Modulo **puro**, senza I/O: lo usano il percorso non-streaming (prima del
 * parsing delle direttive, altrimenti la regex dei blocchi leggerebbe il JSON
 * con gli escape) e la rotta streaming, che bufferizza già tutta la risposta.
 */
import { publicChatText } from '../../prompts/public-chat-text';

const DIRECTIVE_TAGS = 'decision|tavola|presentation|presentazione|consiglio|council_issue|advisor_situation|council_proposal';
const DIRECTIVE_SOURCE = `\`\`\`(?:${DIRECTIVE_TAGS})\\b[\\s\\S]*?\`\`\``;
const DIRECTIVE_TAG_ONLY = new RegExp(`^(?:${DIRECTIVE_TAGS})$`, 'i');
/** Un oggetto/array JSON *dentro* il discorso è materiale tecnico, non una battuta. */
const TECHNICAL_JSON_FRAGMENT = /\{\s*"[^"]*"\s*:|\[\s*\{\s*"/;

/** Una risposta conclusa che non contiene discorso pubblico. */
export class MinisterReplyUnusableError extends Error {
  readonly seat: string;
  constructor(seat: string) {
    super('minister_unavailable:unusable_reply');
    this.name = 'MinisterReplyUnusableError';
    this.seat = seat;
  }
}

/**
 * Corpo di un blocco markdown che avvolge l'intera risposta, oppure `null`.
 * Un fence con tag di direttiva (`decision`, `tavola`, …) NON è un wrapper: è
 * la direttiva nativa stessa e va lasciata intatta. Un fence senza tag che
 * contiene prosa viene restituito come corpo, ma non è un involucro.
 */
function wrapperBody(text: string): string | null {
  const closed = text.match(/^```([a-zA-Z0-9_-]*)[ \t]*\r?\n?([\s\S]*?)\r?\n?```[ \t]*$/);
  if (closed) {
    if (DIRECTIVE_TAG_ONLY.test(closed[1])) return null;
    return closed[2].trim();
  }
  const open = text.match(/^```([a-zA-Z0-9_-]*)[ \t]*\r?\n?([\s\S]*)$/);
  if (open && !DIRECTIVE_TAG_ONLY.test(open[1])) return open[2].trim();
  return null;
}

/**
 * Testo candidato all'analisi dell'involucro, oppure `null` per la prosa
 * nativa. Una direttiva nativa (anche solo direttiva) non è mai un involucro.
 */
function envelopeText(text: string): string | null {
  const body = wrapperBody(text) ?? text;
  if (body.startsWith('```')) return null;
  if (body.startsWith('{')) return body;
  // Preambolo breve del provider: il materiale `{"message":` è tecnico.
  if (/\{\s*"message"\s*:/.test(body)) return body;
  return null;
}

/** Indice subito dopo la graffa che chiude l'oggetto aperto in `start`, o -1. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/** Direttive complete scritte FUORI da un involucro strutturalmente chiuso. */
function externalDirectives(rest: string): string[] {
  return rest.match(new RegExp(DIRECTIVE_SOURCE, 'gi')) ?? [];
}

/**
 * Prosa + direttive complete del valore `message`. Una direttiva tagliata (o
 * un altro fence tecnico) chiude il discorso: si tiene solo la prosa completa
 * che la precede, mai un comando a metà. Un frammento JSON inline invalida il
 * discorso (meglio nessuna risposta che JSON grezzo pubblicato).
 */
function messageText(message: string): string | null {
  const directives = message.match(new RegExp(DIRECTIVE_SOURCE, 'gi')) ?? [];
  let proseOnly = message.replace(new RegExp(DIRECTIVE_SOURCE, 'gi'), '\n\n');
  const fence = proseOnly.indexOf('```');
  if (fence >= 0) proseOnly = proseOnly.slice(0, fence);
  const prose = proseOnly.trim() ? publicChatText(proseOnly) : null;
  if (prose !== null && TECHNICAL_JSON_FRAGMENT.test(prose)) return null;
  if (prose === null && directives.length === 0) return null;
  return [prose, ...directives].filter(Boolean).join('\n\n') || null;
}

/** Prosa sicura di un involucro tagliato: solo frasi complete prima del tecnico. */
function partialEnvelopeText(body: string): string | null {
  const recovered = publicChatText(body);
  if (!recovered) return null;
  const fence = recovered.indexOf('```');
  const prose = fence >= 0 ? publicChatText(recovered.slice(0, fence)) : recovered;
  if (!prose || TECHNICAL_JSON_FRAGMENT.test(prose)) return null;
  return prose;
}

/**
 * Testo pubblico di una risposta conclusa del Governo, oppure `null` quando la
 * risposta è solo materiale tecnico (nessun discorso da mostrare).
 */
export function governmentReplyText(raw: string): string | null {
  const original = String(raw ?? '');
  const text = original.trim();
  if (!text) return null;
  const body = envelopeText(text);
  // Prosa nativa (con o senza direttive): nessun filtro, nessuna riscrittura.
  if (body === null) return original;

  const start = body.indexOf('{');
  const end = start >= 0 ? objectEnd(body, start) : -1;
  if (end > start) {
    const candidate = body.slice(start, end);
    let parsed: unknown;
    try { parsed = JSON.parse(candidate); } catch { parsed = undefined; }
    if (parsed !== undefined) {
      // Un oggetto JSON chiuso ma senza `message` non è un intervento.
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const message = (parsed as { message?: unknown }).message;
      if (typeof message !== 'string') return null;
      // Le direttive esterne valgono solo DOPO la chiusura strutturale
      // dell'involucro; il resto (prosa o JSON imprevisto) non si pubblica.
      return [messageText(message), ...externalDirectives(body.slice(end))].filter(Boolean).join('\n\n') || null;
    }
    // Involucro chiuso ma JSON non valido (per esempio una virgola finale): il
    // confine è comunque noto, quindi la prosa sicura si recupera dal **solo**
    // involucro isolato e le direttive si leggono soltanto dopo la chiusura.
    // Il testo tecnico interno (escapato o a metà) non si accoda mai.
    if (/"message"\s*:/.test(candidate)) {
      const prose = partialEnvelopeText(candidate);
      return [prose, ...externalDirectives(body.slice(end))].filter(Boolean).join('\n\n') || null;
    }
  }

  // Involucro tagliato: si recupera solo la prosa completa di `message`.
  if (!/"message"\s*:/.test(body)) {
    // Testo che sembra JSON ma non porta un discorso: nessun fallback nativo.
    return /^\{\s*"/.test(body) ? null : original;
  }
  return partialEnvelopeText(body);
}
