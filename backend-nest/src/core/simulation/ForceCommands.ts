/**
 * World Story — ordini di forza in lingua (P0 Consigliere di guerra)
 * =================================================================
 * Il ministro non è una narrazione parallela: quando il Presidente ordina
 * un'operazione sulle forze, il testo viene letto qui e trasformato in una
 * **operazione del motore** (la stessa che la UI «Organizza forze» esegue).
 *
 * Il parser è deterministico di proposito: i numeri e i nomi dell'ordine sono
 * quelli del Presidente, il motore li valida contro riserva, deposito, unità e
 * province reali. Il modello linguistico non può inventare quantità.
 */
export interface EquipmentRequest {
  name: string;
  quantity: number;
}

export type ForceIntent =
  | { kind: 'state' }
  | { kind: 'create'; name?: string; men: number; equipment: EquipmentRequest[]; place?: string }
  | { kind: 'mergeAll' }
  | { kind: 'merge'; from?: string; into?: string }
  /** «Fondi 1ª e 2ª Brigata», «Fusione A, B e C in D»: un solo piano. */
  | { kind: 'mergeMany'; units: string[]; into?: string }
  | { kind: 'split'; unit?: string; men?: number; parts?: number; equipment: EquipmentRequest[] }
  | { kind: 'dissolve'; unit?: string }
  | { kind: 'rename'; from?: string; into: string }
  | { kind: 'move'; unit: string; place: string; equipment: EquipmentRequest[] }
  | { kind: 'produce'; mode: 'build' | 'buy'; equipment: string; quantity: number }
  | { kind: 'reinforce'; unit?: string; men?: number }
  /** `costMld`: il costo già dichiarato nell'atto firmato (stesso numero ovunque). */
  | { kind: 'recall'; men: number; costMld?: number };

const IMPERATIVE = /\b(rinomina|rinominare|chiama|chiamare|intitola|intitolare|crea|creare|crei|creiamo|costituisci|costituire|istituisci|fondi|fondere|fonda|fusione|accorpa|accorpare|unisci|unire|unifica|unificare|sciogli|sciogliere|scioglila|dissolvi|dissolvere|sposta|spostare|spostala|trasferisci|trasferire|muovi|muovere|richiama|richiamare|recluta|arruola|produci|produrre|costruisci|importa|importare|compra|comprare|rinforza|rinforzare|dividi|dividere|dividila|spezza|suddividi)\b/;

const STATE = /\b(quanti uomini|quante unità|quanti reparti|quanta riserva|riserva|massimo richiamabile|bacino|deposito|quali armi|che armi|dove sono|dove si trovano|stato delle forze|stato della forze|consistenza|organico|situazione delle forze)\b/;

/** Numero italiano: «45.000» = 45000, «1.234,5» = 1234.5. */
export function italianNumber(raw: string): number {
  const text = raw.trim().replace(/\s/g, '');
  if (!text) return 0;
  const normalized = /,\d{1,2}$/.test(text)
    ? text.replace(/\./g, '').replace(',', '.')
    : text.replace(/[.,]/g, '');
  const value = Number(normalized);
  return Number.isFinite(value) ? Math.round(value) : 0;
}

const NUM = String.raw`(\d[\d.,]*)`;

/** Importo italiano con decimali: «0,192» = 0.192, «1.234,5» = 1234.5. */
export function italianDecimal(raw: string): number {
  const text = raw.trim().replace(/\s/g, '');
  if (!text) return 0;
  const normalized = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : 0;
}

/** Unità di misura richieste nell'ordine («5.000 fucili», «10 carri»). */
export function equipmentRequests(text: string): EquipmentRequest[] {
  const out: EquipmentRequest[] = [];
  const patterns: Array<[RegExp, string]> = [
    [new RegExp(`${NUM}\\s*(?:fucili|fucile|armi individuali)`, 'gi'), 'fucili'],
    [new RegExp(`${NUM}\\s*(?:carri armati|carri|corazzati)`, 'gi'), 'carri'],
    [new RegExp(`${NUM}\\s*(?:apc|veicoli corazzati|blindati)`, 'gi'), 'apc'],
    [new RegExp(`${NUM}\\s*(?:artiglierie|artiglieria|obici)`, 'gi'), 'artiglieria'],
    [new RegExp(`${NUM}\\s*(?:mlrs|lanciarazzi)`, 'gi'), 'mlrs'],
    [new RegExp(`${NUM}\\s*(?:missili|missile)`, 'gi'), 'missili'],
    [new RegExp(`${NUM}\\s*(?:aerei|aereo|aeromobili|aeromobile|caccia)`, 'gi'), 'aerei'],
    [new RegExp(`${NUM}\\s*(?:droni|drone)`, 'gi'), 'droni'],
    [new RegExp(`${NUM}\\s*(?:navi|nave|scafi)`, 'gi'), 'navi'],
  ];
  for (const [pattern, name] of patterns) {
    for (const match of text.matchAll(pattern)) {
      const quantity = italianNumber(match[1]);
      if (quantity > 0) out.push({ name, quantity });
    }
  }
  return out;
}

/** Luogo dopo «a/in/verso/per» — solo nomi propri, non «riserva» o «deposito». */
function placeOf(text: string): string | undefined {
  const match = text.match(/\b(?:a|in|verso|per|presso)\s+([A-ZÀ-Ù][\wà-ù'’-]+(?:\s+[A-ZÀ-Ù][\wà-ù'’-]+)?)/);
  const place = match?.[1]?.trim();
  if (!place) return undefined;
  if (/^(riserva|deposito|guerra|servizio|milioni|miliardi|uomini|fucili|carri)$/i.test(place)) return undefined;
  return place;
}

/** Nome dell'unità citata dopo il verbo, prima di «a/in/verso» o della fine. */
function unitOf(text: string, verbs: string): string | undefined {
  const pattern = new RegExp(`\\b(?:${verbs})\\b\\s+(?:la\\s+|il\\s+|l['’]|le\\s+|i\\s+)?([^,;]+?)(?=\\s+(?:a|in|verso|presso)\\s+|$)`, 'i');
  const match = text.match(pattern);
  const name = match?.[1]?.trim()
    .replace(/^(?:nuova|nuovo|intera|intero|tutte|tutti)\s+/i, '')
    .replace(/\s+(?:dalla|dal|con|di)\s+.*$/i, '')
    .trim();
  if (!name || name.length < 2) return undefined;
  if (/^(tutte|tutti|forze|divisione|brigata|reggimento|unità|uomini)$/i.test(name)) return undefined;
  return name;
}

/** «Dividila», «scioglila», «spostala»: il soggetto è l'ultimo reparto toccato. */
function pronounUnit(text: string, options: { lastUnit?: string }): string | undefined {
  return /\b(dividila|scioglila|spostala|fondila|rinforzala|trasferiscila)\b/i.test(text) ? options.lastUnit : undefined;
}

/** Domanda di stato: nessun ordine, nessuna proposta in Tavola. */
export function isForceStateQuestion(text: string): boolean {
  const body = text.toLowerCase();
  if (IMPERATIVE.test(body)) return false;
  return STATE.test(body) || /^(come sono messe|dimmi|riepiloga)/.test(body);
}

/**
 * Interpreta il messaggio del Presidente. `null` = non è un ordine sulle forze.
 * `lastUnit` è l'unità toccata dall'ultimo ordine («dividila in due»).
 */
export function parseForceIntent(text: string, options: { lastUnit?: string } = {}): ForceIntent | null {
  const body = text.trim();
  const lower = body.toLowerCase();
  if (!body || isForceStateQuestion(body)) return null;

  if (/\b(richiama|richiamare|recluta|reclutare|arruola|arruolare)\b/.test(lower)) {
    const men = body.match(new RegExp(`${NUM}\\s*(?:uomini|riservisti|reclute|soldati)`));
    const bare = body.match(new RegExp(`(?:richiama|recluta|arruola)\\s+(?:altri\\s+)?${NUM}`));
    const declared = body.match(/costo\s+(?:di\s+)?(\d[\d.,]*)\s*mld/i);
    const count = italianNumber(men?.[1] ?? bare?.[1] ?? '0');
    // «L'atto richiama la legge…»: senza un numero di uomini non è un richiamo.
    if (count <= 0) return null;
    return {
      kind: 'recall',
      men: count,
      ...(declared ? { costMld: italianDecimal(declared[1]) } : {}),
    };
  }

  if (/\b(concentra|concentrare|unifica|unificare|accorpa)\b/.test(lower)
    && /\b(tutte|tutti|forze|reparti|unità)\b/.test(lower)) {
    return { kind: 'mergeAll' };
  }

  if (/\b(crea|creare|crei|costituisci|istituisci)\b/.test(lower)
    && /\b(divisione|brigata|reggimento|unità|formazione|corpo)\b/.test(lower)) {
    const menMatch = body.match(new RegExp(`${NUM}\\s*uomini`))
      ?? body.match(new RegExp(`uomini\\s*[:=]?\\s*${NUM}`))
      ?? body.match(new RegExp(`${NUM}\\s*(?:uomini|riservisti)?\\s*(?:dalla|dalle)?\\s*riserva`));
    const nameMatch = body.match(/(?:chiamata|denominata|nome)\s+[«"']?([^»"',.;]+)[»"']?/i);
    // Nome dopo il verbo: tra «crea» e la prima clausola (quantità, armi,
    // luogo). «Divisione di prova» resta intero, non si ferma a «di».
    const afterVerb = body.match(/\b(?:crea|creare|crei|costituisci|istituisci)\s+([\s\S]+)$/i)?.[1] ?? '';
    const leading = afterVerb
      .replace(/^(?:subito|ora|adesso|poi|quindi|gentilmente|per\s+favore|urgentemente|immediatamente)\s+/i, '')
      .replace(/^(?:una|un|la|il|lo|le|i|gli|l['’])\s+/i, '')
      .replace(/^(?:nuova|nuovo)\s+/i, '')
      .split(/\s+(?:con\s+\d|dalla\s+riserva|dal\s+deposito|\d[\d.,]*\s*(?:uomini|fucili|carri|apc|artiglieria|mlrs|missili|aerei|droni|navi)|\d[\d.,]*\s+[a-zà-ù])/i)[0]
      .split(/\s+(?:a|in|verso|presso|per)\s+[A-ZÀ-Ù].*$/)[0]
      .replace(/[«»"']/g, '')
      .replace(/[\s,;:.]+$/, '')
      .trim();
    const generic = !leading || /^(?:nuova\s+)?(?:divisione|brigata|reggimento|unità|formazione|corpo)$/i.test(leading)
      || /^(?:divisione|brigata|reggimento|unità|formazione|corpo)\s+(?:terrestre|corazzata|alpina|meccanizzata)$/i.test(leading)
      || /^(?:subito|ora|adesso|poi|quindi)$/i.test(leading)
      || /\b(?:uomini|fucili|carri|riserva|deposito)\b/i.test(leading);
    // Nome tra virgolette o citazione esplicita: è il nome scelto e vince su
    // ogni euristica («Crea «Divisione di prova» a Torino…»).
    const quoted = body.match(/\b(?:crea|creare|crei|costituisci|istituisci)\s+(?:una\s+|un\s+|la\s+|il\s+|l['’])?(?:(?:nuova|nuovo)\s+)?[«"']([^»"']+)[»"']/i)?.[1]?.trim();
    const explicit = quoted || nameMatch?.[1]?.trim();
    const label = explicit || (generic ? undefined : leading);
    if (label && /^(?:nuova\s+)?(?:divisione|brigata|reggimento|unità|formazione|corpo)$/i.test(label)) {
      // «Crea una divisione…» senza nome: nessun nome inventato qui.
    }
    return {
      kind: 'create',
      men: italianNumber(menMatch?.[1] ?? '0'),
      equipment: equipmentRequests(body),
      place: placeOf(body),
      ...(label && (explicit || !generic) ? { name: label } : {}),
    };
  }

  if (/\b(dividi|dividere|dividila|spezza|suddividi)\b/.test(lower)) {
    const partsMatch = body.match(/\bin\s+(due|tre|quattro|\d+)\b/);
    const partsWord: Record<string, number> = { due: 2, tre: 3, quattro: 4 };
    const parts = partsMatch ? (partsWord[partsMatch[1]] ?? italianNumber(partsMatch[1])) : undefined;
    const menMatch = body.match(new RegExp(`${NUM}\\s*uomini`));
    return {
      kind: 'split',
      unit: pronounUnit(body, options) ?? unitOf(body, 'dividi|dividere|spezza|suddividi') ?? options.lastUnit,
      parts,
      ...(menMatch ? { men: italianNumber(menMatch[1]) } : {}),
      equipment: equipmentRequests(body),
    };
  }

  if (/\b(sciogli|sciogliere|scioglila|dissolvi|dissolvere|smantella)\b/.test(lower)) {
    return { kind: 'dissolve', unit: pronounUnit(body, options) ?? unitOf(body, 'sciogli|sciogliere|dissolvi|dissolvere|smantella') ?? options.lastUnit };
  }

  const rename = body.match(/\b(?:rinomina|rinominare|chiama|chiamare|intitola|intitolare)\b\s+(?:il\s+|la\s+|l['’])?[«"']?(.+?)[»"']?\s+(?:in|come)\s+[«"']?(.+?)[»"']?\.?$/i);
  if (rename) {
    const from = rename[1].replace(/[«»"']/g, '').trim();
    const into = rename[2].replace(/[«»"']/g, '').trim();
    if (into) return { kind: 'rename', ...(from ? { from } : {}), into };
  }

  if (/\b(sposta|spostare|spostala|trasferisci|trasferire|trasferiscila|muovi|muovere|marciare|marcia)\b/.test(lower)) {
    const place = placeOf(body);
    const unit = pronounUnit(body, options) ?? unitOf(body, 'sposta|spostare|trasferisci|trasferire|muovi|muovere');
    if (!place) return null;
    return { kind: 'move', unit: unit ?? options.lastUnit ?? '', place, equipment: equipmentRequests(body) };
  }

  if (/\b(produci|produrre|costruisci|costruire|importa|importare|compra|comprare|acquista|acquistare)\b/.test(lower)) {
    const equipment = equipmentRequests(body)[0];
    const name = equipment?.name ?? body.match(/\b(fucili|carri|apc|artiglieria|mlrs|missili|aerei|droni|navi)\b/)?.[1];
    if (!name) return null;
    return {
      kind: 'produce',
      mode: /\b(importa|importare|compra|comprare|acquista|acquistare)\b/.test(lower) ? 'buy' : 'build',
      equipment: name,
      quantity: equipment?.quantity ?? 1,
    };
  }

  if (/\b(rinforza|rinforzare|riequipaggia|riequipaggiare)\b/.test(lower)) {
    const menMatch = body.match(new RegExp(`${NUM}\\s*uomini`));
    return {
      kind: 'reinforce',
      unit: unitOf(body, 'rinforza|rinforzare|riequipaggia|riequipaggiare') ?? options.lastUnit,
      ...(menMatch ? { men: italianNumber(menMatch[1]) } : {}),
    };
  }

  const merge = mergeIntent(body);
  if (merge) return merge;

  return null;
}

const MERGE_VERB = String.raw`(?:fondi|fondere|fonda|fondile|fusione(?:\s+(?:di|della|delle|dei|degli|del))?|unisci|unire|accorpa|accorpare)`;
const UNIT_NOUN = /\b(divisione|divisioni|brigata|brigate|reggimento|reggimenti|reparto|reparti|armata|formazione|formazioni|unità)\b/i;

/**
 * Elenco di reparti dopo il verbo di fusione. «1ª e 2ª Brigata corazzata»
 * diventa due nomi completi: l'ordinale nudo eredita il resto del nome
 * dall'ultimo elemento dell'elenco.
 */
function unitList(raw: string): string[] {
  const parts = raw
    .replace(/[«»"]/g, '')
    .split(/\s*(?:,|;|\be\b|\bed\b|\bcon\b|\+)\s*/i)
    .map(part => part.trim()
      .replace(/^(?:la|il|lo|le|i|gli|l['’])\s*/i, '')
      .replace(/[.]+$/, '')
      .trim())
    .filter(Boolean);
  if (parts.length === 0) return [];
  const last = parts[parts.length - 1];
  const ordinal = /^(\d+\s*[ªº°a]?)(\s+.+)$/i.exec(last);
  const suffix = ordinal ? ordinal[2] : '';
  return parts.map(part => (/^\d+\s*[ªº°a]?$/i.test(part) && suffix ? `${part}${suffix}` : part));
}

function mergeIntent(body: string): ForceIntent | null {
  // «inDivisione Torino» (testo incollato da un atto) torna leggibile.
  const text = body.replace(/\b(in|nella|nel|nello|dentro)(?=[A-ZÀ-Ù«])/g, '$1 ').replace(/\s+/g, ' ').trim();
  const verb = new RegExp(`\\b${MERGE_VERB}\\b\\s+(.+)$`, 'i').exec(text);
  if (!verb) return null;
  let rest = verb[1].trim().replace(/[.;]+$/, '');
  let into: string | undefined;
  const target = /^(.*?)\s+(?:in un[’']unica|in una sola|in un solo|dentro|nella|nel|nello|nelle|negli|in)\s+(?:la\s+|il\s+|l['’])?(.+)$/i.exec(rest);
  if (target) {
    rest = target[1].trim();
    const raw = target[2].replace(/[«»"]/g, '').replace(/[.]+$/, '').trim();
    // «in un'unica divisione» non nomina un reparto: decide il motore.
    if (!/^(?:un[’']?unica|una sola|un solo|una|un)\b/i.test(raw) && !/^(?:divisione|brigata|unità|formazione)$/i.test(raw)) into = raw;
  }
  // «Fondi tutte le brigate in una divisione» = concentrare tutte le forze.
  if (/^(?:tutte|tutti)\b/i.test(rest)) return { kind: 'mergeAll' };
  const units = unitList(rest);
  if (units.length === 0 || (!UNIT_NOUN.test(rest) && !into && !/[«»]/.test(body))) return null;
  if (units.length === 1 && into) return { kind: 'merge', from: units[0], into };
  if (units.length === 1) return null;
  return { kind: 'mergeMany', units, ...(into ? { into } : {}) };
}

/**
 * Le frasi operative di un atto firmato. L'atto in Tavola ha intestazione,
 * «Art. 1» e «Proponenti»: si legge solo il testo dopo l'ultimo «Ordine di
 * forza:», poi una frase per operazione.
 */
export function forceActSentences(text: string): string[] {
  let body = String(text || '');
  const marker = body.lastIndexOf('Ordine di forza:');
  if (marker >= 0) body = body.slice(marker + 'Ordine di forza:'.length);
  return body
    .split(/\n/)
    .map(line => line.replace(/^\s*Art\.\s*\d+\s*[-–—.:]?\s*/i, '').trim())
    .filter(line => line && !/^(?:Proponenti\s*:|Ordine di forza\s*:?\s*$)/i.test(line))
    .flatMap(line => line.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ù«])/))
    .map(sentence => sentence.replace(/\s+/g, ' ').trim())
    .filter(sentence => sentence.length > 1);
}

/**
 * Il testo parla di riorganizzare reparti (fondere, sciogliere, dividere,
 * creare, richiamare) anche se il parser non riesce a risolverlo: in quel caso
 * il motore lo **rifiuta** invece di lasciarlo alla cronaca.
 */
const MILITARY_NOUN = /\b(divisione|divisioni|brigata|brigate|reggimento|reggimenti|reparto|reparti|armata)\b/i;

export function looksLikeForceOrder(text: string): boolean {
  const lower = String(text || '').toLowerCase();
  const verb = /\b(fondi|fondere|fonda|fusione|accorpa|accorpare|unisci|unire|concentra|sciogli|sciogliere|scioglimento|dividi|dividere|rinomina|rinominare|chiama|intitola)\b/.test(lower);
  // Solo lessico militare: «una nuova formazione politica» o «un'unità
  // operativa» non sono reparti e restano al run narrativo.
  return verb && MILITARY_NOUN.test(lower);
}

/** Operazione risolta su id reali: è ciò che il motore esegue davvero. */
export type ForceOperation =
  | { op: 'create'; men: number; equipment: Record<string, number>; name?: string; regionId: string }
  | { op: 'merge'; fromUnitId: string; intoUnitId: string }
  | { op: 'mergeMany'; unitIds: string[]; intoUnitId: string }
  | { op: 'split'; unitId: string; men: number; equipment: Record<string, number>; name?: string }
  | { op: 'dissolve'; unitId: string }
  | { op: 'rename'; unitId: string; name: string }
  | { op: 'reallocate'; fromUnitId: string; toUnitId: string; men: number; equipment: Record<string, number> }
  | { op: 'establishment'; unitId: string; men: number }
  | { op: 'move'; unitId: string; regionId: string }
  | { op: 'reinforce'; unitId: string; men: number }
  | { op: 'reequip'; unitId: string; equipmentId: string; quantity: number }
  | { op: 'produce'; mode: 'build' | 'buy'; equipmentId: string; quantity: number }
  | { op: 'recall'; men: number; costMld?: number };

export interface ForceOrderRow {
  label: string;
  before: number;
  after: number;
  unit: 'numero' | 'mld' | 'giorni' | 'pct';
}

/**
 * Anteprima PRIMA → DOPO dell'ordine impartito in chat. `operations` è il
 * payload eseguibile: la conferma non rimanda testo al modello, applica questi
 * id già validati dal motore.
 */
export interface ForceOrderPreview {
  kind: ForceIntent['kind'];
  title: string;
  summary: string;
  operations: ForceOperation[];
  rows: ForceOrderRow[];
  blockers: string[];
  notes: string[];
  /** Correzione calcolata sui limiti reali (riserva, deposito, tetto). */
  suggested: ForceOperation[] | null;
  costMld: number | null;
  timeDays: number | null;
  /** Unità toccata: la chat la ricorda per «dividila in due». */
  focusUnitId?: string | null;
  focusUnitName?: string | null;
}

/**
 * Un atto firmato è un ordine di forza solo se porta una cifra, un reparto
 * nominato o una citazione: così «sciogliere il Consiglio» non diventa mai
 * «sciogliere una brigata».
 */
export function isForceActText(text: string): boolean {
  const sentences = forceActSentences(text);
  if (sentences.length === 0 || !sentences.some(sentence => parseForceIntent(sentence))) return false;
  return /\d/.test(text) || /[«»]/.test(text) || /\b(divisione|brigata|reggimento|unità|formazione|reparto|armata)\b/i.test(text);
}
