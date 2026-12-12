/** A discussion proposal, never an engine mutation or a Pressure. */
import { z } from 'zod';
import { shortId } from '../../utils/short-id';
import { CABINET_SEATS, type CabinetSeat } from './Cabinet';
import { buildRealitySignals } from './RealitySignals';
import { buildCouncilProposalAnchors } from './CouncilProposalAnchors';
import type { VerifiedWorldSnapshot } from './VerifiedWorldSnapshot';
import type { SituationBrief } from './MinisterOpening';
import { resolveStrategicThreadEvidence, type StrategicThreadContext, type StrategicThreadEvidence } from './StrategicThreads';

export type CouncilIssueOrigin = 'advisor' | 'president' | 'minister' | 'event' | 'follow-up';
/**
 * P01 — Una **mossa concreta** su una proposta: il titolo immersivo e l'ordine
 * pronto. È la forma di Pax Historia. NON è un fatto e NON è un effetto: è la
 * prosa con cui il giocatore risponde alla questione (invariante P-I1). Per
 * questo non porta cifre né chiavi canoniche — quelle stanno sulla proposta.
 */
export interface CouncilOption {
  /** Titolo immersivo della strategia, 2-6 parole («Costringerli a svelarsi»). */
  title: string;
  /** L'ordine concreto, 20-45 parole, in prima persona plurale, pronto da eseguire. */
  content: string;
}

export interface CouncilIssue {
  id: string;
  title: string;
  question: string;
  /**
   * Alternative del Consulente da discutere, mai atti approvati.
   * Opzionali per compatibilità e quando le prove non sostengono una scelta.
   */
  options?: CouncilOption[];
  /** Chiavi dei segnali canonici che hanno originato la scheda (ricalcolabili dal server). */
  signalKeys?: string[];
  /** Chiavi degli anchor canonici (opportunità) che hanno originato la scheda. */
  anchorKeys?: string[];
  /** Political context, resolved again by the server; never an inventory or an effect. */
  evidenceKeys?: string[];
  verifiedContext?: StrategicThreadEvidence[];
  /** Presentation link only; never a replacement for canonical proposal facts. */
  situationId?: string;
  verifiedFacts: Array<{ key: string; label: string; value: string; source: string; sourceRef: string }>;
  suggestedMinisters: CabinetSeat[];
  origin: CouncilIssueOrigin;
  sourceRefs: string[];
  createdDate: string;
  /**
   * WS-CONSULENTE-PAX — proposta NARRATIVA: titolo, domanda e mosse bastano.
   * Niente fatti né `sourceRefs`; il `basis` assente resta la proposta con fonti
   * canoniche (retrocompatibile).
   */
  basis?: 'story';
}

const key = z.string().trim().min(1).max(240);
/** Mosse della proposta: prosa pura (titolo + contenuto), nessuna chiave. */
function councilOptions(raw: readonly CouncilOption[] | undefined): CouncilOption[] {
  return (raw ?? []).map(option => ({ title: option.title, content: option.content }));
}
/**
 * WS-CONSULENTE-PAX — i limiti delle LISTE DI CHIAVI valgono solo per le schede
 * con fonti. Una proposta `story` ignora le chiavi: se lo schema ne validasse la
 * forma, una lista vuota (o troppo lunga) la ucciderebbe PRIMA del ramo che le
 * scarta. I numeri sono quelli di sempre, applicati solo a `basis !== 'story'`.
 */
const KEY_LIST_BOUNDS = {
  factKeys: { min: 0, max: 24 },
  verifiedFacts: { min: 0, max: 24 },
  signalKeys: { min: 1, max: 24 },
  anchorKeys: { min: 1, max: 24 },
  evidenceKeys: { min: 1, max: 8 },
} as const satisfies Record<string, { min: number; max: number }>;
type KeyListField = keyof typeof KEY_LIST_BOUNDS;

function checkKeyListBounds(value: Record<string, unknown>, ctx: z.RefinementCtx): void {
  for (const field of Object.keys(KEY_LIST_BOUNDS) as KeyListField[]) {
    const list = value[field];
    if (!Array.isArray(list)) continue;
    const { min, max } = KEY_LIST_BOUNDS[field];
    if (list.length < min) ctx.addIssue({ code: 'too_small', origin: 'array', minimum: min, inclusive: true, message: `Array must contain at least ${min} element(s)` });
    if (list.length > max) ctx.addIssue({ code: 'too_big', origin: 'array', maximum: max, inclusive: true, message: `Array must contain at most ${max} element(s)` });
  }
}

/** `factKeys` (legacy) o `signalKeys` (collegamento canonico a una RealitySignal).
 *  Labels, valori e sourceRefs del modello sono sempre scartati. */
export const councilIssueInputSchema = z.object({
  id: z.string().trim().min(1).max(160).optional(),
  title: z.string().trim().min(1).max(240),
  question: z.string().trim().min(1).max(600),
  // P01 — le mosse concrete. Opzionali (P-I5): una scheda senza opzioni resta valida.
  // Limiti di lunghezza generosi: la prosa la controlla il prompt, non lo schema.
  options: z.array(z.object({
    title: z.string().trim().min(2).max(80),
    content: z.string().trim().min(10).max(400),
  })).min(2).max(5).optional(),
  situationId: z.string().trim().min(1).max(160).optional(),
  // Liste vuote ammesse: una issue con soli signalKeys torna dal client con
  // `verifiedFacts: []`. La presence di almeno una fonte è richiesta dal refine.
  // I limiti di lunghezza NON stanno qui: li applica `checkKeyListBounds` solo
  // alle schede con fonti (vedi KEY_LIST_BOUNDS).
  factKeys: z.array(key).optional(),
  verifiedFacts: z.array(z.object({ key })).optional(),
  signalKeys: z.array(key).optional(),
  // `anchorKeys` (opportunità): stessa disciplina delle signalKeys, namespace
  // distinto per non confondere «ciò che merita attenzione» con «ciò che può
  // sostenere una proposta». Il server risolve sempre factKeys/sourceRefs.
  anchorKeys: z.array(key).optional(),
  evidenceKeys: z.array(key).optional(),
  suggestedMinisters: z.array(z.enum(CABINET_SEATS)).min(1).max(7),
  origin: z.enum(['advisor', 'president', 'minister', 'event', 'follow-up']).optional(),
  // WS-CONSULENTE-PAX — una proposta `story` non richiede fonti canoniche.
  basis: z.literal('story').optional(),
}).superRefine((value, ctx) => {
  // Chiavi ignorate: nessun limite, nessuna presenza richiesta.
  if (value.basis === 'story') return;
  checkKeyListBounds(value, ctx);
}).refine(value => value.basis === 'story'
  || Boolean(value.factKeys?.length || value.verifiedFacts?.length || value.signalKeys?.length || value.anchorKeys?.length || value.evidenceKeys?.length),
{ message: 'Verified source keys required' });

export class InvalidCouncilIssueError extends Error {
  constructor(message = 'Council issue non valida: chiavi di fatto o di segnale richieste') {
    super(message); this.name = 'InvalidCouncilIssueError';
  }
}

/**
 * P09 — Le chiavi ignote **degradano**, non uccidono.
 *
 * Il difetto (misurato su una generazione vera): il modello, senza le chiavi
 * canoniche sotto gli occhi, le **inventa**; una sola chiave ignota faceva
 * fallire l'INTERA scheda e la proposta — titolo, domanda, **opzioni** — spariva,
 * dopo che il modello aveva già lavorato. Il principio da non perdere è un
 * altro: **una chiave inventata non si accetta mai**. Le due cose convivono:
 * la chiave ignota si **scarta** (con un avviso leggibile), la scheda resta; se
 * non resta **nessuna** fonte, allora la scheda muore — come deve.
 */
function resolveSignalLinks(snapshot: VerifiedWorldSnapshot, signalKeys: readonly string[]): { signalKeys: string[]; factKeys: string[]; sourceRefs: string[]; unknown: string[] } {
  const resolved: string[] = [];
  const factKeys: string[] = [];
  const sourceRefs: string[] = [];
  const unknown: string[] = [];
  if (!signalKeys.length) return { signalKeys: resolved, factKeys, sourceRefs, unknown };
  const byKey = new Map(buildRealitySignals(snapshot).map(signal => [signal.key, signal]));
  for (const signalKey of signalKeys) {
    const signal = byKey.get(signalKey);
    // Chiave ignota: si scarta, non si accetta e non si propaga — ma si registra,
    // perché se la scheda non dovesse sopravvivere il motivo deve nominarla.
    if (!signal) { console.warn(`[CouncilIssue] signalKey ignota scartata: ${signalKey}`); unknown.push(`Unknown reality signal key: ${signalKey}`); continue; }
    if (resolved.includes(signalKey)) continue;
    resolved.push(signalKey);
    factKeys.push(...signal.factKeys);
    sourceRefs.push(...signal.sourceRefs);
  }
  return { signalKeys: resolved, factKeys, sourceRefs, unknown };
}

/** Gli anchor si risolvono come le signal: chiave ignota scartata, fatti ricalcolati. */
function resolveAnchorLinks(snapshot: VerifiedWorldSnapshot, anchorKeys: readonly string[]): { anchorKeys: string[]; factKeys: string[]; sourceRefs: string[]; unknown: string[] } {
  const resolved: string[] = [];
  const factKeys: string[] = [];
  const sourceRefs: string[] = [];
  const unknown: string[] = [];
  if (!anchorKeys.length) return { anchorKeys: resolved, factKeys, sourceRefs, unknown };
  const byKey = new Map(buildCouncilProposalAnchors(snapshot).map(anchor => [anchor.key, anchor]));
  for (const anchorKey of anchorKeys) {
    const anchor = byKey.get(anchorKey);
    if (!anchor) { console.warn(`[CouncilIssue] anchorKey ignota scartata: ${anchorKey}`); unknown.push(`Unknown council anchor key: ${anchorKey}`); continue; }
    if (resolved.includes(anchorKey)) continue;
    resolved.push(anchorKey);
    factKeys.push(...anchor.factKeys);
    sourceRefs.push(...anchor.sourceRefs);
  }
  return { anchorKeys: resolved, factKeys, sourceRefs, unknown };
}

/**
 * P09 — Fail-closed sul RISULTATO, non su ogni chiave: la scheda è valida se
 * resta almeno una **fonte canonica** (fatto, segnale o anchor realmente risolti).
 * Le chiavi ignote sono già state scartate; se non resta nulla il motivo le
 * **nomina** (mai in silenzio): la scheda muore per la ragione vera, non per una
 * generica assenza di fatti.
 */
export function resolveCouncilIssue(snapshot: VerifiedWorldSnapshot, raw: unknown, origin?: CouncilIssueOrigin, context: StrategicThreadContext = {}): CouncilIssue {
  const parsed = councilIssueInputSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidCouncilIssueError();
  const input = parsed.data;
  // WS-CONSULENTE-PAX — una proposta `story` ignora tutte le chiavi: niente
  // fatti, niente riferimenti. Restano titolo, domanda, mosse e ministri.
  if (input.basis === 'story') {
    const options = councilOptions(input.options);
    return {
      id: input.id ?? `issue-${shortId()}`, title: input.title, question: input.question,
      ...(options.length ? { options } : {}),
      ...(input.situationId ? { situationId: input.situationId } : {}),
      verifiedFacts: [], suggestedMinisters: [...new Set(input.suggestedMinisters)],
      origin: origin ?? input.origin ?? 'advisor', sourceRefs: [],
      createdDate: snapshot.date ?? 'unknown', basis: 'story',
    };
  }
  const linked = resolveSignalLinks(snapshot, input.signalKeys ?? []);
  const linkedAnchors = resolveAnchorLinks(snapshot, input.anchorKeys ?? []);
  let evidence: StrategicThreadEvidence[];
  try {
    evidence = input.evidenceKeys?.length ? resolveStrategicThreadEvidence(snapshot, input.evidenceKeys, context, linked.signalKeys.length > 0) : [];
  } catch (error) {
    throw new InvalidCouncilIssueError(error instanceof Error ? error.message : 'Invalid political context');
  }
  // Con signalKeys O anchorKeys presenti sono loro l'AUTORITÀ: factKeys/verifiedFacts
  // del client sono ignorati. Solo in loro assenza vale il percorso legacy fail-closed.
  const hasSignals = linked.signalKeys.length > 0 || linkedAnchors.anchorKeys.length > 0;
  const keys = hasSignals
    ? [...new Set([...linked.factKeys, ...linkedAnchors.factKeys])]
    : [...new Set([...(input.factKeys ?? []), ...(input.verifiedFacts ?? []).map(fact => fact.key)])];
  const verifiedFacts = keys.map(key => {
    if (!Object.prototype.hasOwnProperty.call(snapshot.facts, key)) throw new InvalidCouncilIssueError(`Unknown verified fact key: ${key}`);
    const fact = snapshot.facts[key];
    return { key: fact.key, label: fact.label, value: fact.value, source: fact.source, sourceRef: fact.sourceRef };
  });
  // I riferimenti sono SEMPRE canonici: con signalKeys/anchorKeys solo quelli
  // della fonte, mai quelli del modello.
  const sourceRefs = hasSignals
    ? [...new Set([...linked.sourceRefs, ...linkedAnchors.sourceRefs])]
    : [...new Set(verifiedFacts.map(fact => fact.sourceRef))];
  for (const item of evidence) if (!sourceRefs.includes(item.sourceRef)) sourceRefs.push(item.sourceRef);
  // Una signal canonica senza factKeys resta valida se porta un riferimento canonico.
  // Se non resta NULLA, il motivo nomina le chiavi scartate (mai in silenzio):
  // la scheda muore per la ragione vera, non per una generica assenza di fatti.
  if (!verifiedFacts.length && !sourceRefs.length) {
    const unknown = [...linked.unknown, ...linkedAnchors.unknown];
    throw new InvalidCouncilIssueError(
      unknown.length ? unknown.join('; ') : 'Council issue senza fatto né riferimento canonico');
  }
  const options = councilOptions(input.options);
  return {
    id: input.id ?? `issue-${shortId()}`, title: input.title, question: input.question,
    // P01 — le opzioni sono PROSA: niente chiavi, niente cifre. Si conservano
    // solo se presenti e già validate dallo schema (2-5, lunghezze).
    ...(options.length ? { options } : {}),
    // Si conservano SOLO le chiavi realmente risolte (deduplicate): il round-trip
    // del client non può aggiungere chiavi inventate.
    ...(linked.signalKeys.length ? { signalKeys: linked.signalKeys } : {}),
    ...(linkedAnchors.anchorKeys.length ? { anchorKeys: linkedAnchors.anchorKeys } : {}),
    ...(evidence.length ? { evidenceKeys: evidence.map(item => item.key), verifiedContext: evidence } : {}),
    ...(input.situationId ? { situationId: input.situationId } : {}),
    verifiedFacts, suggestedMinisters: [...new Set(input.suggestedMinisters)],
    origin: origin ?? input.origin ?? 'advisor', sourceRefs,
    createdDate: snapshot.date ?? 'unknown',
  };
}

/** Cap tecnico di sicurezza: NON è una quota da riempire, solo un limite anti-abuso. */
export const MAX_COUNCIL_ISSUES = 8;
/** Cap di sicurezza del briefing; non è una quota di questioni da produrre. */
export const MAX_BRIEFING_COUNCIL_ISSUES = 72;

export const COUNCIL_ISSUE_PROTOCOL = [
  'Puoi proporre questioni interministeriali, NON aprire una seduta o creare una crisi. Il Presidente decide se portarle al Consiglio.',
  'Se identifichi una questione concreta che richiede una decisione del Presidente o del Governo, DEVI emettere anche la relativa scheda fenced ```council_issue, una per questione distinta, con JSON {"title":"...","question":"...","options":[{"title":"...","content":"..."}],"signalKeys":["..."],"suggestedMinisters":["lavori","tesoro"]}. Un turno senza decisioni può avere zero schede: solo allora non proporre nulla.',
  'Proponi tutte e sole le questioni strategiche realmente distinte e salienti che meritano una decisione: possono essere nessuna, una o più. Non duplicare lo stesso problema e non creare questioni per riempire una quota. Ogni questione deve poter essere portata separatamente al Consiglio, con fatti canonici e solo ministri pertinenti alla domanda.',
  `Sedie ammesse: ${CABINET_SEATS.join(', ')}. Usa solo chiavi presenti in facts del VerifiedWorldSnapshot se ricorri a factKeys; per il collegamento canonico preferisci signalKeys presi dai SEGNALI DEL MOMENTO / CURRENT STRATEGIC SIGNALS. Niente valori, sourceRefs, fatti nuovi, costi inventati, opzioni Pressure o effetti.`,
  'Per una nuova opera distingui intenzione e inventario; Lavori verifica tracciato e materiali, Tesoro la copertura. Una proposta non certifica fattibilità o autorizzazione.',
  'Una council_issue richiede una decisione concreta (autorizzare, finanziare, ordinare, negoziare, avviare/sospendere, dispiegare); valutare, verificare o sondare restano attività istruttorie.',
].join('\n');

/** Same action quality rules for normal generation and the existing repair pass. */
export const ADVISOR_ACTION_PROTOCOL = [
  'Per ogni questione proponi normalmente 3-5 azioni realmente distinte, idealmente 4 quando il contesto sostiene quattro strategie; non fermarti alle prime due. Se soltanto due vie sono giustificabili, proponi due; se non ne esistono due, ometti options. Titolo 2-6 parole, con un vero orientamento politico; content 30-45 parole (idealmente 220-330 caratteri, limite rigido 400): decisione del Presidente + interlocutore/luogo attestato + strumento e obiettivo + che cosa si sacrifica + possibile risposta degli altri attori, SEMPRE come ipotesi. Prima persona plurale, registro sobrio di World-Story. Includi un costo politico, vincolo o rischio specifico per ogni opzione. Niente formule vuote come «rafforzare la sicurezza» o «rilanciare l’economia» senza dire come.',
  'Le 3-5 alternative devono cambiare mezzo, priorità o compromesso, non essere sinonimi: una via negoziale, una misura diretta, una via graduale e una scelta di contenimento possono essere utili SOLO quando coerenti con il paese e con i fatti, mai come categorie obbligatorie. Esempi di differenze reali: negoziare una concessione oppure mantenere una posizione, sostenere un settore oppure diversificare. Non imporre queste coppie a temi diversi. Nessuna opzione universalmente migliore: una protegge certi interessi ma ne espone altri. Fai emergere il conflitto tra ministri, alleati, opposizione o comunità SOLO se attori e tensioni sono documentati. Esplicita la possibile reazione in forma condizionale (potrebbe, rischia, renderebbe), MAI come un fatto già avvenuto. Non inventare cifre, reparti disponibili, accordi già accettati, scadenze o nuove crisi per rendere interessante la scelta. Se mancano dati operativi, rendi la proposta condizionata alla verifica pertinente; non sostituirla con il solo «studiare». Quando mancano dati per 3-5 strategie, conserva le 2 comprovabili senza opzioni fittizie; se non puoi sostenere neppure due azioni distinte, ometti options e conserva la questione.',
  'Esempio di forma, non fatto da inventare: se le prove attestano una contesa a Kisangani con Kigali, «Negoziare il disimpegno»: «Proponiamo a Kigali un ritiro reciproco da Kisangani subordinato a garanzie concordate; ridurrebbe l’esposizione delle nostre forze, ma richiede concessioni e l’accettazione della controparte». Una seconda via deve offrire un compromesso diverso, coerente con le forze effettive. Non riutilizzare attori o luoghi dell’esempio in altri scenari.',
];

/** Advisor alternatives are generated with the issue, in the same completion. */
export const ADVISOR_COUNCIL_ISSUE_PROTOCOL = [
  'Il CONSULENTE presenta situazioni e AZIONI POSSIBILI; il CONSIGLIO verifica e sviluppa la proposta scelta dal Presidente. Le alternative non sono fatti, autorizzazioni o esiti: nessuna azione viene eseguita senza la firma.',
  'Se identifichi una questione concreta che richiede una decisione del Presidente o del Governo, DEVI emettere la relativa scheda fenced ```council_issue, una per questione distinta, con JSON {"title":"...","question":"...","options":[{"title":"azione 1","content":"...azione concreta e compromesso..."},{"title":"azione 2","content":"...strategia differente..."},{"title":"azione 3","content":"...terza via verificabile..."},{"title":"azione 4","content":"...quarta via, se fondata..."}],"situationId":"tema-politico","signalKeys":["..."],"anchorKeys":["..."],"suggestedMinisters":["guerra","tesoro"]}. Usa situationId solo per una situazione presente; includi solo le liste di chiavi pertinenti e non vuote. Per una questione politica documentata puoi usare evidenceKeys della situazione e del registro STRATEGIC THREAD EVIDENCE anche senza signalKeys o anchorKeys: sono contesto politico, mai prova di inventari o effetti. Scrivi le alternative SOLO in options della council_issue, mai duplicate nella advisor_situation o nella prosa.',
  'Presenta tutte e sole le questioni strategiche realmente distinte e salienti che meritano una decisione: possono essere nessuna, una o più. Non duplicare lo stesso problema e non creare questioni per riempire una quota. Ogni questione deve poter essere portata separatamente al Consiglio, con fonti canoniche e solo ministri pertinenti alla domanda.',
  `Sedie ammesse: ${CABINET_SEATS.join(', ')}. Usa solo chiavi presenti in facts del VerifiedWorldSnapshot se ricorri a factKeys; preferisci signalKeys dai CURRENT STRATEGIC SIGNALS o anchorKeys dai COUNCIL PROPOSAL ANCHORS. Non generare valori, sourceRefs, fatti nuovi, costi inventati o effetti.`,
  ...ADVISOR_ACTION_PROTOCOL,
].join('\n');

/**
 * Istruzioni valide SOLO per il Consulente (che riceve la sezione anchor).
 * Tenute fuori da `COUNCIL_ISSUE_PROTOCOL` — condiviso col ministro — perché il
 * prompt del ministro ha un budget di contesto stretto (JEV-W3).
 */
export const COUNCIL_ANCHOR_PROTOCOL = [
  'Una questione può nascere da un PROBLEMA (aggancia `signalKeys` dai CURRENT STRATEGIC SIGNALS) oppure da un\'OPPORTUNITÀ concreta (aggancia `anchorKeys` dai COUNCIL PROPOSAL ANCHORS). I segnali dicono ciò che MERITA ATTENZIONE; gli anchor sono fatti canonici che POSSONO SOSTENERE una questione. Nel BRIEFING MODE cerca opportunità fondate su un obiettivo o un negoziato specifico documentato, sostenute dagli anchor disponibili e formula la domanda politica aperta: cassa non significa surplus libero, capacità non significa fattibilità. Se mancano appigli non inventarli; dichiara il limite. A ogni richiesta del Presidente cerca attivamente opportunità e presenta questioni politiche concrete pertinenti, anche in conversazione, con alternative concrete nelle options della questione. Parti da paese, data e scenario del preset; aggiorna le opportunità con stato e storia della partita. Per un quadro generale presenta le questioni realmente distinte sostenute dai fatti; per una domanda o un focus specifico resta sul tema, senza ripubblicare l’agenda nazionale. Le opportunità non devono sparire quando ci sono crisi. Ogni questione deve avere la propria council_issue con anchorKeys o signalKeys canoniche, risultato politico da perseguire e vincoli espliciti, non una misura già scelta. Non ripetere atti firmati o questioni già presenti nello stesso messaggio; non riempire una quota se mancano basi verificabili e non trasformare capacità in risorse libere.',
  'Un atto GIÀ FIRMATO è una decisione presa: non riproporlo come se fosse ancora da decidere.',
  'Ogni questione esplicita il risultato politico da perseguire e i vincoli verificati, con alternative da sottoporre al Consiglio. Nessuna cifra non verificata o percentuale inventata.',
  'Registro: prosa da memoria di governo o da briefing politico, MAI un bollettino. Vietati «soddisfazione 32/100», «pressione 19/100», «stabilità 46/100», «PIL», «potenza militare»: l’umore politico si racconta a parole. Non nominare anime del governo, fazioni, dossier, indicatori o meccaniche di gioco.',
  'Non inventare guerre, alleanze, crisi, unità, tecnologie, organizzazioni o territori assenti dal contesto: se un dato manca, dichiara il vincolo senza fabbricarlo. Non riproporre iniziative completate o progetti già aperti come se fossero nuovi.',
].join('\n');

/**
 * WS-CONSULENTE-SITUAZIONI — Separa la SITUAZIONE dalla PROPOSTA DI ATTO in
 * ogni modalità. Vale solo per il Consulente: il ministro riceve il solo
 * `COUNCIL_ISSUE_PROTOCOL` e il suo prompt resta entro il budget di contesto.
 */
export const SITUATION_BASE_PROTOCOL = [
  'Distingui SITUAZIONE da QUESTIONE POLITICA. Una SITUAZIONE è ciò che merita attenzione nel paese, dai segnali e dai fatti verificati. La QUESTIONE POLITICA esprime la decisione concreta ancora aperta, non una proposta di atto già costruita: emetti la relativa council_issue quando esiste davvero una decisione da prendere.',
  'Non fondere situazione e questione: la prima descrive il presente, la seconda pone una domanda politica. Nel briefing ogni situazione deve avere una questione verificata collegata; in conversazione non occorre rigenerare le schede. Non esiste un numero fisso globale e non riempire artificialmente una quota.',
  'La domanda deve chiarire quale risultato politico occorre perseguire e sotto quali vincoli, senza prescrivere una misura. Valutare, verificare, approfondire, monitorare, studiare o sondare informalmente da soli restano attività istruttorie, non decisioni politiche.',
].join('\n');

/**
 * BRIEFING MODE — situazioni e risposte politiche separate ma collegate.
 * Il server integra la base deterministica e segnala la copertura incompleta.
 */
export const ADVISOR_BRIEFING_SITUATION_PROTOCOL = [
  'BRIEFING MODE: formula una questione politica concreta per ogni situazione interpretata come STRATEGIC THREAD (escluse le decisioni già prese), oltre alla sua advisor_situation. Emetti le questioni in blocchi council_issue separati, collegate tramite situationId e usando come prima signalKey quella della situazione principale affrontata. Ogni situazione richiede una propria questione verificata: non usare una sola scheda con molti tag per coprire l’intera agenda. Nessun numero fisso globale: copri tutte le situazioni, non solo quelle raccontate in prosa. La decisione resta aperta: proponi alternative concrete nelle options della council_issue collegata; il Consiglio ne verifica la fattibilità.',
  'Le opportunità richiedono una posta concreta documentata: un accordo da negoziare, una riforma aperta, un settore o un programma con un obiettivo identificabile. Cassa, relazioni amichevoli e capacità produttiva da sole non obbligano a creare una scheda. Usa gli anchor per i vincoli delle proposte, non come titoli o quote da riempire. Anche un’opportunità può avere una advisor_situation kind=opportunity fondata su evidenceKeys, senza inventare una signalKey o una crisi. Non copiare una soluzione generica per ogni segnale. Non riproporre atti firmati: solo modifiche o follow-up motivati da nuove esigenze.',
  'Il Presidente sceglie se approfondire la situazione o portare la questione al Consiglio. Non aprire sedute, firmare atti o avanzare il tempo. Parla come un consigliere politico: collega fatti, significato politico e vincoli; i blocchi servono alla UI, non recitare un elenco robotico.',
  'Non inventare costi, uomini, tempi operativi o risorse: senza cifre verificate esplicita i vincoli di copertura del Tesoro e disponibilità effettiva, senza inventare la fattibilità della proposta. Niente attacchi senza forze disponibili, porti in paesi senza accesso al mare, uso di infrastrutture inesistenti, interlocutori non presenti o tecnologie fuori epoca. Usa cronaca, programmi e atti firmati per distinguere una nuova esigenza da una decisione già presa.',
  'BRIEFING MODE. Descrivi le SITUAZIONI correnti rilevanti: quante ne giustifica lo stato reale del paese, senza un numero fisso. Emetti per ogni situazione un blocco separato ```advisor_situation con JSON {"id":"tema-politico","title":"...","summary":"...","kind":"problem","signalKeys":["chiave-canonica-1","chiave-canonica-2"],"evidenceKeys":["chiave da STRATEGIC THREAD EVIDENCE"]}. Le signalKeys vanno da 0 a 5 e devono essere prese dai CURRENT STRATEGIC SIGNALS: zero è ammesso SOLO con evidenceKeys verificate. Quando ci sono segnali pertinenti collegali comunque. Per attori/luoghi/origini storiche cita evidenceKeys pertinenti, non usare un segnale generico come prova di una crisi specifica. Unisci più segnali in UNA sola situazione SOLO quando raccontano lo stesso problema politico concreto (es. insicurezza nel nord = stabilità interna + prontezza + rifornimenti + rapporti col vicino); non unire problemi distinti solo perché simili: due vicini ostili senza un nesso politico restano due situazioni.',
  'Il thread nasce da CURRENT STATE + PLAYER HISTORY + baseline pertinente, poi diventa advisor_situation e infine questione politica. Non emettere un blocco separato strategic_thread. Usa situationId nelle council_issue per collegarle alla id della situazione; conserva sempre signalKeys, anchorKeys o factKeys canoniche per vincoli e fattibilità: situationId non è una fonte di fatti. Una situazione priva di segnali non autorizza questioni prive di prove.',
  'Editoriale: considera tutti i filoni documentati da CURRENT STRATEGIC SIGNALS, STRATEGIC THREAD EVIDENCE, PLAYER HISTORY e preset pertinente; non fermarti alle prime due crisi. Normalmente organizza il quadro in circa 3-6 situazioni strategiche principali quando esistono davvero altrettanti problemi indipendenti, raggruppando i segnali che descrivono lo stesso problema politico. Una crisi estera, una frattura istituzionale e un’opportunità economica restano questioni diverse soltanto se ciascuna è documentata. Produci più di 6 situazioni solo quando esistono davvero più crisi indipendenti e importanti: non una scheda per indicatore.',
  'Ordina le situazioni per importanza politica e urgenza, non per categoria: prima la crisi principale, poi la seconda priorità, poi le altre situazioni e opportunità. Non organizzare automaticamente in economia, difesa, diplomazia, società.',
  'La SITUAZIONE è la storia politica che emerge dalle prove, non l’etichetta dell’indicatore: spiega cosa sta succedendo, chi o che cosa è coinvolto, perché conta e quale vincolo reale limita il Presidente. I numeri (scorte, prontezza, cassa) restano prove a supporto: non devono dominare il titolo né il corpo del testo. Quando la HISTORICAL BASELINE contiene attori o luoghi reali pertinenti (un gruppo armato, una città, un governo confinante), puoi usarli per dare concretezza, con prudenza e solo se non contraddicono il CURRENT STATE.',
  'Prima di scrivere scegli le vicende dal contesto nazionale e dalla cronaca, poi collega segnali e risorse come vincoli. Ogni scheda deve chiarire chi vuole cosa, contro quale ostacolo, dove e quale scelta è aperta. Non accorpare insurrezioni con attori o teatri diversi, né una crisi tra alleati con la guerra nel paese vicino. Unisci solo fatti della stessa vicenda. Non trasformare una relazione ostile in una nuova aggressione o un deficit in un crollo del prezzo di una materia prima: servono prove specifiche.',
  'Non titolare «Tensioni con [paese]», «Quattro alleati», «Bilancio e scorte» se le fonti spiegano una contesa o una scelta concreta. Nomina quella contesa, i contendenti e la posta; se mancano questi dettagli lascia il dato tra i segnali da approfondire, senza inventare una vicenda. Le opportunità di commercio, debito o riforma devono riferirsi ai settori e interlocutori attestati, non a generiche capacità.',
  'Titolo: massimo 10 parole, attore o luogo documentato + problema o opportunità concreta. Evita metafore («Un paese senza margine», «La scadenza del governo»), superlativi e indicatori travestiti da notizie. Un indicatore basso non dimostra rivolte, blocchi o attacchi: nomina questi fatti solo se attestati dalle evidenceKeys.',
  'summary: due frasi, massimo 280 caratteri. Prima il fatto specifico con attore/luogo, poi la conseguenza o il vincolo concreto. question della council_issue: una domanda breve, massimo 180 caratteri, che esplicita la decisione politica aperta senza ripetere la sintesi. Niente preamboli, diagnosi generiche o elenchi di cifre. Questi sono obiettivi editoriali, non motivi per eliminare una questione fondata.',
  'Esempio di forma, NON fatto da inventare: se le prove attestano incursioni a Kasese, titolo «Incursioni a Kasese interrompono i collegamenti», sintesi sul fatto attestato e sulla conseguenza, domanda «Quale priorità dare alla sicurezza dei collegamenti e alla protezione degli sfollati?». Non usare questo esempio se il paese e le prove sono diversi. Per scorte basse senza altri fatti scrivi «Scorte alimentari insufficienti», senza inventare carestie o una scadenza.',
  'Usa le prove più specifiche e recenti: cronaca e questioni aperte prima delle sole soglie numeriche. Una crisi già esposta torna solo con novità, scadenza documentata o decisione ancora irrisolta; non rivestirla ogni volta di un nuovo titolo. Mantieni fonti canoniche, ministri competenti e collegamento situazione/questione nei blocchi. Le azioni possibili restano proposte da discutere nel Consiglio.',
].join('\n');

/**
 * CONVERSATION MODE — chat normale e approfondimento. Qui il modello NON deve
 * rigenerare l'elenco delle situazioni: solo eventuali problemi NUOVI e distinti.
 */
export const ADVISOR_CONVERSATION_PROTOCOL = [
  'CONVERSATION MODE. NON rigenerare l\'elenco delle situazioni e NON emettere blocchi advisor_situation, salvo che durante la conversazione emerga davvero una NUOVA situazione distinta, non già presentata. Una situazione già presentata resta sullo sfondo: approfondiscila a parole, senza ripubblicarne la scheda.',
  'Se il Presidente sta approfondendo una situazione (FOCUS SITUATION), rispondi SOLO su quella: non presentare nuovamente il quadro nazionale e non elencare le altre situazioni. Restano ammesse le schede council_issue quando esiste una decisione politica concreta ancora aperta, con alternative pertinenti nelle options, senza ripetere quelle già discusse.',
].join('\n');

/**
 * WS-CONSULENTE-MAPPA (M05) — Il Consulente può chiedere al governo di mostrare
 * una **mappa del contesto**. Il blocco è lo stesso che il client riconosce
 * (`tavola`, `op:focus`, `evidence:mappa`). Invariante M-I1: il modello dichiara
 * l'**INTENTO** (o il progetto/idea da illustrare), mai i territori — gli `id`
 * delle regioni li risolve il server dal read model canonico. Vale anche per
 * spiegare un progetto o un'idea con una dimensione territoriale, non solo per
 * una crisi in corso.
 */
export const ADVISOR_MAP_PROTOCOL = [
  'MAPPA — quando conta il territorio. Se la tua raccomandazione riguarda DOVE stanno le cose — il territorio del paese, un confine, uno schieramento, un vicino, una zona contesa — oppure quando vuoi spiegare un tuo progetto o una tua idea che ha una dimensione territoriale (dove andrebbe un\'opera, quali zone ne sono toccate), puoi chiedere al governo di mostrare una mappa: scrivi su una riga sola, da sola, esattamente questo blocco.' +
  '\n```tavola\n{"op":"focus","evidence":"mappa"}\n```',
  'NON scrivere MAI gli id delle regioni dentro il comando: il territorio lo risolve il governo con i dati della mappa, tu dichiari solo *che* vuoi mostrare la geografia (o quale progetto/idea illustrare). Un `regionIds` scritto a mano non è riconosciuto e non serve. Usa la mappa solo quando conta davvero il dove, al massimo una per risposta, e accanto spiega in una frase cosa guardare.',
  'Se la tua raccomandazione riguarda una GRANDEZZA precisa — dove il paese produce, dove vive la gente, dove stanno le forze — puoi dichiararla con `metric`, uno di `pil`, `popolazione`, `difesa`: `{"op":"focus","evidence":"mappa","metric":"pil"}`. È una scelta di *cosa guardare*, mai una cifra: i numeri e la scala li mette il governo dai dati del motore. Senza `metric` la mappa resta politica.',
  'La mappa è una RICHIESTA, non una prova: non sai se il governo potrà disegnarla. Non dire «la mappa conferma», «come vede sulla mappa» o «le mostro questa zona»; descrivi il contesto con prudenza e non inventare confini, guerre o movimenti.',
].join('\n\n');

/**
 * C01 (ripristinata) — Le FIGURE del Consulente. Solo per il Consulente. Il
 * modello sceglie *cosa* mostrare, mai le cifre: la figura la disegna il client
 * con i numeri del motore. La sintassi vive qui e **deve** stare nel prompt
 * reale (`buildRealityAdvisorPrompt`): la PR #192 (2026-10-04) ha sostituito il
 * vecchio prompt, e da allora la vecchia istruzione in `prompts/advisor.ts` è
 * codice morto. Vedi `docs/CONSULENTE_E_MODULO_ORDINI.md`.
 */
export const ADVISOR_FIGURE_PROTOCOL = [
  'FIGURE — quando una frase non basta. Quando una decisione si capisce meglio vedendo *dove* vanno le cose o *come* stanno, puoi chiedere al governo di disegnare una figura: scrivi su una riga sola, da sola, uno di questi comandi.' +
  '\n  [[chart: territorio]]  dove sono ricche le province del paese' +
  '\n  [[chart: bilancio]]    dove va il denaro: le uscite per voce' +
  '\n  [[chart: risorse]]     giacimenti noti e siti produttivi' +
  '\n  [[chart: trend]]       come sta evolvendo il paese (cassa, saldo, stabilità, tensione)',
  'NON scrivere MAI cifre dentro il comando: la figura la disegna il governo con i numeri del motore, tu scegli solo *cosa* mostrare. «[[chart: bilancio]]» è giusto; «[[chart: bilancio 12 mld]]» non è riconosciuto e resta testo. Usa una figura solo quando serve a decidere, al massimo una o due per risposta, e accanto spiega in una frase cosa guardare: la figura mostra, l\'interpretazione è tua.',
].join('\n\n');

/** Narrow advisor-only guard, not a semantic classifier. Ministers/council are unchanged. */
export function isPreparatoryCouncilIssue(issue: Pick<CouncilIssue, 'question'>): boolean {
  return /^(?:(?:si propone di|proporre di|possiamo|vogliamo)\s+)?(?:valutare|verificare|approfondire|monitorare|studiare|sondare)\b/i.test(issue.question.trim())
    || /^(?:autorizzare|ordinare)\s+(?:(?:una?|la|lo|il)\s+)?(?:verifica|valutazione|approfondimento|monitoraggio|studio|sondaggio)\b/i.test(issue.question.trim());
}

/** Conservative identity, not semantic similarity: shared facts/ministers/titles are not duplicates. */
function councilQuestionKey(question: string): string {
  return question.normalize('NFKC').toLowerCase().trim()
    .replace(/[.!?…]+$/u, '').trim().replace(/\s+/g, ' ');
}

/** Normalizza per il confronto atto↔proposta: punteggiatura e spazi, non semantica. */
function signedActKey(value: string): string {
  return value.normalize('NFKC').toLowerCase()
    .replace(/[.!?…:;,]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Un atto già firmato è una decisione PRESA, non una questione aperta. La
 * proposta che lo ripete (testo dell'atto contenuto in titolo o domanda) non
 * deve tornare al Consiglio. Confronto conservativo: solo identità o
 * contenimento dell'INTERO testo dell'atto, mai somiglianza vaga.
 */
function duplicatesSignedAct(snapshot: VerifiedWorldSnapshot, issue: Pick<CouncilIssue, 'title' | 'question'>): string | null {
  const question = signedActKey(issue.question);
  const title = signedActKey(issue.title);
  for (const act of snapshot.recent.signedActs) {
    const text = signedActKey(act.text);
    if (text.length < 8) continue;
    if (question === text || title === text || question.includes(text) || title.includes(text)) return act.id;
  }
  return null;
}

/** Strip invalid/unfinished/duplicate proposals; model text never supplies canonical facts. */
export interface CouncilIssueParseOptions {
  strategicContext?: StrategicThreadContext;
  /** Limite server-side; il briefing può coprire più delle otto questioni di una chat. */
  maxIssues?: number;
  /** Motivo dello scarto: callback per i test, altrimenti il server logga. */
  onDiscard?: (reason: string) => void;
}

export function parseCouncilIssues(snapshot: VerifiedWorldSnapshot, text: string, origin: CouncilIssueOrigin = 'advisor', options: CouncilIssueParseOptions = {}): { reply: string; issues: CouncilIssue[] } {
  const issues: CouncilIssue[] = [];
  const questions = new Set<string>();
  const limit = Math.max(0, Math.min(options.maxIssues ?? MAX_COUNCIL_ISSUES, MAX_BRIEFING_COUNCIL_ISSUES));
  const reply = text.replace(/```council_issue\b([^]*?)(?:```|$)/gi, (_block, json: string) => {
    try {
      if (issues.length < limit) {
        const issue = resolveCouncilIssue(snapshot, JSON.parse(json.trim()), origin, options.strategicContext);
        // Un atto già firmato è una decisione PRESA: riproporlo non è una nuova
        // questione. Deterministico, così il filtro non dipende dal prompt.
        const signed = duplicatesSignedAct(snapshot, issue);
        if (signed) throw new InvalidCouncilIssueError(`Decision already signed: ${signed}`);
        const questionKey = councilQuestionKey(issue.question) || issue.question;
        if (!questions.has(questionKey)) {
          questions.add(questionKey);
          issues.push(issue);
        }
      }
    } catch (error) {
      // Mai in silenzio: il motivo dello scarto resta leggibile.
      const reason = error instanceof Error ? error.message : String(error);
      if (options.onDiscard) options.onDiscard(reason);
      else console.warn(`[CouncilIssue] proposta scartata: ${reason}`);
    }
    return '';
  }).trim();
  return { reply, issues };
}

/** Legacy text/plain transports keep ONLY server-validated issue blocks. */
export function serializeCouncilIssues(result: { reply: string; issues: CouncilIssue[] }): string {
  return [result.reply, ...result.issues.map(issue => `\`\`\`council_issue\n${JSON.stringify(issue)}\n\`\`\``)].filter(Boolean).join('\n\n');
}

/** Title/question are discussion, the facts are canonical and there is no option menu. */
export function councilIssueSituation(issue: CouncilIssue): SituationBrief {
  return {
    factsVerified: true,
    title: issue.title, briefing: ['Tema proposto per la discussione; i fatti correnti sono elencati separatamente.',
      ...(issue.verifiedContext ?? []).map(item => `Contesto ${item.kind}: ${item.text}`)].join('\n'),
    decisionQuestion: issue.question,
    verifiedFacts: issue.verifiedFacts.map(fact => `${fact.label}: ${fact.value}`),
    source: issue.sourceRefs.join('; '), suggestedMinisters: issue.suggestedMinisters, originType: issue.origin,
  };
}
