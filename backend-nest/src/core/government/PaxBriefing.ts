/**
 * WS-CONSULENTE-PAX — Il briefing nazionale in stile Pax Historia.
 *
 * Il vecchio briefing era una catena di protocolli (fatti verificati, segnali
 * interni, ancore del Consiglio, repair) che lasciava poco spazio alla prosa
 * politica. Qui c'è **una** chiamata: il modello legge la mappa, la premessa,
 * la cronaca, la diplomazia recente, le azioni del capo di Stato e le allerte
 * gravi del motore, e restituisce 6–9 situazioni narrative con 2–5 mosse.
 *
 * Il contratto con il resto del sistema non cambia: `AdvisorResponse`, con
 * situazioni e proposte nello stesso formato di sempre. Le schede prodotte qui
 * sono `basis: 'story'`: titolo, sintesi e mosse bastano, senza chiavi del
 * motore. Il clic su una mossa la prepara, non la esegue (P-I2).
 *
 * Design: `docs/superpowers/specs/2026-12-07-consulente-situazioni-stile-pax-design.md`
 * §5.1 (prompt), §5.2 (parser), §5.4 (memoria), §8bis D1/D2/D6.
 */
import { z } from 'zod';
import { shortId } from '../../utils/short-id';
import type { PromptVariables } from '../../prompts/types';
import { buildRealitySignals } from './RealitySignals';
import { renderPlayerStorylines, renderSignedActs } from './RealityAdvisor';
import { CABINET_SEATS, type CabinetSeat } from './Cabinet';
import type { AdvisorResponse, AdvisorSituation } from './AdvisorSituations';
import type { CouncilIssue, CouncilOption } from './CouncilIssue';
import type { VerifiedWorldSnapshot } from './VerifiedWorldSnapshot';

/** Interruttore di deploy: `pax` è il predefinito; `ADVISOR_BRIEFING_ENGINE=legacy`
 * riporta al vecchio briefing a due fasi. */
export type AdvisorBriefingEngine = 'pax' | 'legacy';

export function advisorBriefingEngine(env: NodeJS.ProcessEnv = process.env): AdvisorBriefingEngine {
  return String(env.ADVISOR_BRIEFING_ENGINE ?? '').trim().toLocaleLowerCase('it') === 'legacy' ? 'legacy' : 'pax';
}

/** Tetto del parser e della memoria per risposte legacy o sopra il limite del prompt (nove). */
export const MAX_PAX_SITUATIONS = 12;

/** Riassunto compatto del briefing, persistito sul gioco (§5.4). */
export interface PaxBriefingMemory {
  date: string;
  turn: number;
  situations: Array<{ title: string; description: string; optionTitles: string[] }>;
}

export interface PaxBriefingInput {
  vars: PromptVariables;
  snapshot: VerifiedWorldSnapshot;
  /** Apertura (turno ≤ 1): entra la baseline storica del paese (D2). */
  opening: boolean;
  startDate?: string | null;
  historicalBaseline?: string | null;
  /** Briefing del turno precedente, da proseguire o chiudere. */
  previous?: PaxBriefingMemory | null;
  /** Situazioni già presentate in questo turno, per «altre proposte». */
  current?: PaxBriefingMemory | null;
  /** «Altre proposte»: da due a quattro nuove situazioni, diverse da quelle già viste. */
  additional?: boolean;
  /** C9 — Sezioni del profilo iniziale non stimate dal modello (solo se esistono). */
  countryProfileProvenance?: string | null;
}

export class PaxBriefingParseError extends Error {
  constructor(message = 'Il briefing non contiene situazioni valide') {
    super(message);
    this.name = 'PaxBriefingParseError';
  }
}

/**
 * Nessuna cifra in descrizioni e mosse, tranne gli anni di quattro cifre.
 * Gli anni sono l'unica eccezione ammessa: servono a collocare una vicenda,
 * non a promettere quantità che il motore non ha.
 */
export function hasForbiddenDigits(text: string): boolean {
  return /\d/.test(text.replace(/\b\d{4}\b/g, ''));
}

/** Messaggio di sistema breve: ruolo, lingua, blocco unico, niente cifre (D1). */
export const PAX_BRIEFING_SYSTEM = [
  'Sei il Primo Consigliere del capo di Stato in un gioco strategico a turni di storia anche alternativa: parli come uomo di Stato al suo sovrano, mai come un assistente.',
  'Rispondi in italiano con una breve introduzione e con il solo blocco ```pax_briefing richiesto, senza protocolli, tabelle o altri blocchi strutturati.',
  'Le situazioni sono vicende politiche concrete, raccontate con i nomi della mappa e delle politie; ogni mossa è un ordine in prima persona plurale, pronto da eseguire e mai un esito.',
  'Nessuna cifra nelle descrizioni e nelle mosse: importi, percentuali e quantità di truppe sono vietati; gli anni sono ammessi.',
].join('\n');

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value).trim();
}

function section(title: string, body: string | null | undefined): string {
  const content = text(body);
  return content ? `[${title}]\n${content}` : '';
}

/**
 * Un filone è estraneo solo quando `parties` lo dichiara **esplicitamente** e
 * la polity del giocatore non è tra le parti. `snapshot.storylines` è già la
 * proiezione scoped del giocatore: `parties` è un metadato opzionale, e la sua
 * assenza non è una prova di estraneità.
 */
function explicitlyUnrelatedStoryline(storyline: { parties?: readonly string[] }, polityId: string): boolean {
  return Array.isArray(storyline.parties)
    && storyline.parties.length > 0
    && !storyline.parties.includes(polityId);
}

/** I filoni dello snapshot che non sono esplicitamente di un altro paese. */
function playerStorylines(snapshot: VerifiedWorldSnapshot) {
  return (snapshot.storylines ?? []).filter(storyline => !explicitlyUnrelatedStoryline(storyline, snapshot.polityId));
}

/** Solo gli allarmi che meritano una vicenda: importanza ≥ 2, mai le decisioni. */
export function paxBriefingAlerts(snapshot: VerifiedWorldSnapshot): string[] {
  const unrelatedStorylineIds = new Set((snapshot.storylines ?? [])
    .filter(storyline => explicitlyUnrelatedStoryline(storyline, snapshot.polityId))
    .map(storyline => storyline.id));
  return buildRealitySignals(snapshot)
    .filter(signal => {
      // Un filone esplicitamente di un paese terzo non è un'allerta del
      // giocatore: resta nel mondo e nella Cronaca, ma non apre una questione.
      const storylineRefs = signal.sourceRefs.filter(ref => ref.startsWith('storylines.'));
      return !storylineRefs.some(ref => unrelatedStorylineIds.has(ref.slice('storylines.'.length)));
    })
    .filter(signal => signal.importance >= 2 && signal.domain !== 'decision')
    .map(signal => `- ${signal.title ?? signal.subject ?? signal.domain}: ${signal.reason}`);
}

/** Toglie l'intestazione tecnica del renderer: l'intestazione del blocco è nostra. */
function withoutHeader(rendered: string | undefined): string | undefined {
  return rendered?.replace(/^\[[^\n]*\]\n/, '').trim() || undefined;
}

/**
 * I filoni del preset nel registro del briefing: restano i fatti del filone
 * (titolo, stato, sintesi, direzione), cade il protocollo `council_issue` del
 * vecchio percorso, che D1 esclude dal briefing `pax`.
 */
function storylineLines(snapshot: VerifiedWorldSnapshot): string | undefined {
  // `snapshot.storylines` è già la proiezione H07 dei filoni del giocatore.
  // Non si richiede `parties` (metadato opzionale): si esclude solo un filone
  // che dichiara esplicitamente altre parti e non il giocatore.
  const storylines = playerStorylines(snapshot);
  if (!storylines.length) return undefined;
  const rendered = withoutHeader(renderPlayerStorylines({ ...snapshot, storylines }));
  if (!rendered) return undefined;
  const lines = rendered.split('\n').filter(line => /^\s*(?:-|Direzione:)/.test(line))
    .map(line => line.replace(/^-\s*\[storyline:[^\]]+\]\s*/, '- '));
  return lines.length ? lines.join('\n') : undefined;
}

function historyLines(memory: PaxBriefingMemory | null | undefined): string {
  return (memory?.situations ?? []).map(situation => {
    const moves = (situation.optionTitles ?? []).length ? ` — Mosse: ${situation.optionTitles.join('; ')}` : '';
    return `- ${situation.title}: ${situation.description}${moves}`;
  }).join('\n');
}

/** Prompt del briefing `pax`: traduzione e adattamento italiano di `actions.txt`. */
export function buildPaxBriefingPrompt(input: PaxBriefingInput): string {
  const { vars, snapshot, opening } = input;
  const polity = text(vars.PLAYER_POLITY) || snapshot.polityName || snapshot.polityId;
  const alerts = paxBriefingAlerts(snapshot);
  const previous = input.previous?.situations.length ? historyLines(input.previous) : '';
  const current = input.additional && input.current?.situations.length ? historyLines(input.current) : '';
  // Solo il testo della baseline: l'intestazione tecnica e la gerarchia delle
  // fonti (`HISTORICAL_BASELINE_RULE`) sono protocollo del vecchio percorso, e
  // in un briefing `pax` reintrodurrebbero la scala CURRENT STATE > … (D1).
  const baseline = opening && input.historicalBaseline ? text(input.historicalBaseline) : '';

  return [
    `Sei il Primo Consigliere del capo di Stato di ${polity}, in un gioco strategico a turni che racconta storia anche alternativa. La partita può svolgersi in un mondo storico o immaginario: ${polity} è la politia che il capo di Stato guida. Rivolgiti a lui con «Eccellenza» o con il titolo che si addice al regime, oppure per nome della nazione: MAI «giocatore» o «utente».`,

    section('Il tuo ruolo', `Il tuo compito è offrire un ventaglio ampio di mosse da considerare, e magari intraprendere, che aiutino il capo di Stato e la sua politia nei loro obiettivi, nelle campagne in corso e nelle preoccupazioni immediate.
Parla come un uomo di Stato al suo sovrano: concreto, immerso nel mondo, mai generico. Ogni riferimento a luoghi, regioni, politie e forze usa i nomi della mappa e dello stato del paese qui sotto.`),

    section('Procedura', `1. Individua fino a nove «questioni da sorvegliare» che il capo di Stato deve tenere d'occhio e controllare: una ribellione che monta e va sedata o schiacciata, una questione economica, i rapporti o il conflitto con altre politie, gli affari interni, qualunque cosa conti davvero per lui.
2. Ogni questione deve riguardare ${polity}, la politia che il capo di Stato guida: i suoi interessi, le sue forze, le sue decisioni, le sue regioni. Uno sviluppo estero entra solo se ha un nesso esplicito con ${polity} — la nomina, un suo confine, un alleato o un nemico dichiarato, una sua azione — e non perché compare nella cronaca del mondo. Non aprire questioni su paesi terzi privi di quel nesso.
3. Alcune riguardano gli obiettivi che il capo di Stato persegue: li ricavi dalle sue azioni e dagli atti che ha già firmato.
4. La maggior parte nasce dalla cronologia e dalla storia della partita. All'inizio della partita (primo turno, nessun evento alle spalle) la fonte principale è la premessa del preset: racconta quel punto di partenza, non un passato inventato.
5. Continuità: se qui sotto trovi le situazioni del briefing precedente, prosegui, aggiorna o chiudi quei filoni alla luce di ciò che è successo. Non riproporre identica una situazione che gli eventi hanno superato e non riproporre come da decidere un atto già firmato.
6. Ogni questione diventa una situazione con da due a cinque mosse concrete tra cui il capo di Stato può scegliere. Il clic su una mossa la prepara, non la esegue: scrivi l'ordine, non l'esito.
7. Gli allarmi gravi del motore non sono un elenco tecnico: ogni allerta grave deve diventare una delle situazioni, raccontata come vicenda politica con i suoi luoghi e i suoi attori.
8. La selezione è finita: non superare le nove situazioni. Se i fatti pertinenti sono meno, proponi meno situazioni invece di riempire con paesi terzi o con questioni inventate; il numero delle questioni non è una quota da raggiungere.`),

    section('Forma', `- Titolo della situazione: una frase o meno, concreta («Prevenire un colpo di Stato», «Una minaccia che sale a est»).
- Descrizione: 2–3 frasi, 15–25 parole, che spiegano la causa e il contesto. **Il limite di 25 parole è importante: non superarlo.**
- Mosse: da 2 a 5 per situazione. Titolo immersivo («Costringerli a scoprirsi», «Stringere la morsa sui dissidenti»). Contenuto di al massimo 30 parole, in prima persona plurale al presente («Convochiamo…», «Inviamo…»), preciso, legato alla mappa e allo stato del gioco, eseguibile così com'è. Niente consigli generici, niente «dovremmo» o «potremmo».
- Nessuna cifra nelle descrizioni e nelle mosse: niente importi, percentuali o quantità di truppe. Gli anni sono ammessi. Le quantità le conosce il motore: la prosa descrive l'ordine, non i numeri.`),

    section('Allerte del motore', alerts.length
      ? `${alerts.join('\n')}
Ogni allerta grave deve diventare una delle situazioni, raccontata come vicenda politica.`
      : 'Nessuna allerta grave.'),

    section('Premessa del preset', text(vars.WORLD_BEFORE_ROUND_ONE_TEXT)),

    section('Storia del paese prima della partita', baseline),

    section('Mappa completa', `La mappa completa, da cui prendere i nomi dei luoghi:
${text(vars.GRAND_MAP_DESCRIPTION_NO_CITY)}`),

    section('Regioni e forze del giocatore', `Regioni controllate:
${text(vars.PLAYER_POLITY_REGIONS) || 'nessuna indicata'}

Forze a disposizione:
${text(vars.PLAYER_POLITY_BATTALION_SUMMARIES) || 'nessuna indicata'}`),

    section('Stato del paese secondo il motore', `${text(vars.STRATEGIC_STATE)}
Questo è lo stato misurato dal motore: non contraddirlo e non inventare risorse che non compaiono.`),

    // C9 — Solo per i profili (legacy o non stimati) che hanno sezioni
    // deterministiche: nessun costo di token nei profili interamente stimati.
    input.countryProfileProvenance
      ? section('Provenienza del profilo iniziale', `${input.countryProfileProvenance}
Una cifra dichiarata deterministica è un ordine di grandezza del motore, non una stima del paese: non presentarla come tale.`)
      : '',

    section('Cronaca degli eventi', text(vars.ALL_EVENTS_WITH_CONSOLIDATION)),

    section('Diplomazia recente', text(vars.CHATS_NON_CONSOLIDATED_ROUNDS)),

    section('Azioni del giocatore', `Tutte le azioni del capo di Stato:
${text(vars.PLAYER_EVERY_ACTION_NOT_PREVIOUS) || 'nessuna'}

Azioni di questo turno:
${text(vars.PLAYER_ACTIONS_THIS_ROUND) || 'nessuna'}`),

    section('Filoni del preset', storylineLines(snapshot)),

    section('Atti firmati', withoutHeader(renderSignedActs(snapshot))),

    section('Situazioni del briefing precedente', previous
      ? `Briefing del ${input.previous?.date || 'giorno precedente'} (turno ${input.previous?.turn ?? 0}).
${previous}
Prosegui i filoni ancora aperti, aggiornali con ciò che è successo o chiudili se gli eventi li hanno superati.`
      : ''),

    section('Situazioni già presentate in questo turno', current
      ? `${current}
Proponi da due a quattro nuove questioni, diverse da quelle già presentate: non ripeterle e non riformularle con altre parole.`
      : ''),

    section('Data', `La data è ${text(vars.ORIGIN_ROUND_GRAMMATICAL_DATE) || snapshot.date || 'non disponibile'}. Analizza lo stato del mondo e consegna il rapporto sulle mosse da considerare.
Data iniziale del preset: ${text(input.startDate) || 'non disponibile'}. Data corrente: ${snapshot.date ?? 'non disponibile'}.
Conosci la storia reale solo fino alla data iniziale; dopo quella data conosci solo gli eventi generati dalla partita e già avvenuti alla data corrente. Non anticipare fatti, tecnologie, guerre o esiti storici reali successivi al preset, anche se oggi li conosci. Se la data iniziale manca, non usare storia reale esterna. Le date future possono descrivere solo piani o ipotesi, mai fatti già accaduti.
All'inizio la premessa del preset spiega molto; dopo alcuni turni la storia della partita pesa di più; dopo anni domina, e il passato reale resta solo contesto remoto: confronta programmi ed eventi datati della partita, non la timeline reale.`),

    section('Formato di uscita', `Rispondi con una breve introduzione (al massimo due frasi, 240 caratteri) e con un solo blocco fenced \`\`\`pax_briefing che contiene JSON valido. Niente altro testo strutturato.

Schema:
\`\`\`json
{
  "intro": "…",
  "situations": [
    {
      "title": "…",
      "description": "…",
      "kind": "problem | opportunity",
      "ministers": ["esteri", "guerra"],
      "options": [{ "title": "…", "content": "…" }]
    }
  ]
}
\`\`\`
- "ministers" sceglie solo tra: ${CABINET_SEATS.join(', ')}.
- "kind": "problem" per una minaccia, "opportunity" per un'occasione da cogliere.
- Non aggiungere chiavi di segnale, fatti verificati, riferimenti o campi extra: il motore li ricava da sé.
- Prima di chiudere il blocco, controlla che ogni descrizione abbia due o tre frasi e non superi le 25 parole, che ogni mossa stia entro 30 parole e che nessuna descrizione né mossa contenga cifre (gli anni sono ammessi).`),
  ].filter(Boolean).join('\n\n');
}

/** Una scheda tollerante: le lunghezze le governa il prompt, non lo schema.
 *  Un campo accessorio malformato (`kind`, `ministers`) degrada: la situazione
 *  resta una scheda `story`, e senza mosse valide non apre proposte. Le mosse
 *  si validano una per una (`paxOptionSchema`), non come blocco unico. */
const paxSituationSchema = z.object({
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().min(1).max(600),
  kind: z.enum(['problem', 'opportunity']).optional().catch(undefined),
  ministers: z.array(z.string()).optional().catch(undefined),
});

/** Una singola mossa: si valida da sé, così una mossa malformata non porta via
 *  le altre della stessa situazione (§5.2). */
const paxOptionSchema = z.object({
  title: z.string().trim().min(2).max(80),
  content: z.string().trim().min(10).max(400),
});

/** Candidati in ordine: fence `pax_briefing`, fence `json`, JSON nudo con prosa attorno. */
function jsonCandidates(text_: string): string[] {
  const candidates: string[] = [];
  for (const pattern of [/```pax_briefing\b([^]*?)(?:```|$)/gi, /```json\b([^]*?)(?:```|$)/gi]) {
    for (const match of text_.matchAll(pattern)) candidates.push(match[1].trim());
  }
  const start = text_.indexOf('{');
  const end = text_.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(text_.slice(start, end + 1));
  return candidates;
}

/** Il primo involucro leggibile **con** situazioni vince: un blocco decorativo
 *  (`{"intro":"x"}`) prima del briefing vero non deve svuotare la risposta. */
function parseEnvelope(text_: string): Record<string, unknown> {
  const parseable: Record<string, unknown>[] = [];
  for (const candidate of jsonCandidates(text_)) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) parseable.push(parsed as Record<string, unknown>);
    } catch {
      // Prova il candidato successivo: la risposta può avere prosa attorno.
    }
  }
  const withSituations = parseable.find(envelope => Array.isArray(envelope.situations) && envelope.situations.length > 0);
  if (withSituations) return withSituations;
  if (parseable.length) return parseable[0];
  throw new PaxBriefingParseError('La risposta non contiene un blocco pax_briefing leggibile');
}

/** Solo sedie reali del Gabinetto; vuoto o invalido → Interno (come oggi). */
function paxMinisters(raw: readonly string[] | undefined): CabinetSeat[] {
  const seats = (raw ?? []).map(seat => seat.toLocaleLowerCase('it').trim());
  const valid = [...new Set(seats.filter((seat): seat is CabinetSeat => (CABINET_SEATS as readonly string[]).includes(seat)))];
  return valid.length ? valid : ['interno'];
}

/** Le mosse con cifre vietate si scartano; sotto le due mosse la scheda resta nuda.
 *  Oltre le cinque mosse si tengono le prime cinque: un elenco lungo non deve
 *  costare l'intera proposta (§5.2). */
function paxOptions(raw: unknown): CouncilOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  // Ogni mossa si valida da sola: una malformata si scarta, le altre restano.
  const valid = raw.flatMap(entry => {
    const parsed = paxOptionSchema.safeParse(entry);
    return parsed.success ? [{ title: parsed.data.title, content: parsed.data.content }] : [];
  });
  const kept = valid.filter(option => !hasForbiddenDigits(option.title) && !hasForbiddenDigits(option.content));
  return kept.length >= 2 ? kept.slice(0, 5) : undefined;
}

/** Blocco `pax_briefing` → `AdvisorResponse`: situazioni `story` e proposte solo con mosse. */
export function parsePaxBriefing(snapshot: VerifiedWorldSnapshot, text_: string): AdvisorResponse {
  const envelope = parseEnvelope(text_);
  const intro = typeof envelope.intro === 'string' ? envelope.intro.trim() : '';
  const rawSituations = Array.isArray(envelope.situations) ? envelope.situations : [];
  const situations: AdvisorSituation[] = [];
  const issues: CouncilIssue[] = [];

  for (const raw of rawSituations) {
    if (situations.length >= MAX_PAX_SITUATIONS) break;
    const parsed = paxSituationSchema.safeParse(raw);
    if (!parsed.success) continue;
    const data = parsed.data;
    // §5.1.4: nessuna cifra (tranne gli anni) nemmeno nelle descrizioni. Una
    // descrizione con quantità inventate scarta la scheda intera, non solo la
    // prosa: senza descrizione pulita non c'è né situazione né proposta.
    if (hasForbiddenDigits(data.description)) continue;
    const kind = data.kind ?? 'problem';
    const id = `situation-${shortId()}`;
    const rawOptions = (raw as Record<string, unknown>).options;
    const options = paxOptions(rawOptions);
    situations.push({
      id,
      title: data.title,
      summary: data.description,
      signalKeys: [],
      kind,
      ...(options ? { options } : {}),
      importance: kind === 'opportunity' ? 1 : 2,
      basis: 'story',
    });
    // P-I2/T03: senza almeno due mosse valide non c'è una proposta da portare al Consiglio.
    if (!options) continue;
    issues.push({
      id: `issue-${shortId()}`,
      title: data.title,
      question: data.description,
      options,
      situationId: id,
      verifiedFacts: [],
      suggestedMinisters: paxMinisters(data.ministers),
      origin: 'advisor',
      sourceRefs: [],
      createdDate: snapshot.date ?? 'unknown',
      basis: 'story',
    });
  }

  if (!situations.length) throw new PaxBriefingParseError();
  return { reply: intro, situations, issues };
}

/** Riassunto compatto da salvare sul gioco dopo un briefing riuscito (§5.4). */
export function paxBriefingMemory(snapshot: VerifiedWorldSnapshot, result: AdvisorResponse): PaxBriefingMemory {
  return {
    date: snapshot.date ?? '',
    turn: snapshot.turn ?? 0,
    situations: result.situations.map(situation => ({
      title: situation.title,
      description: situation.summary,
      optionTitles: (situation.options ?? []).map(option => option.title),
    })),
  };
}

/** «Altre proposte» aggiunge le nuove situazioni a quelle del turno, tetto 12 (D3).
 *  Oltre il tetto si tengono le **ultime** dodici: le nuove proposte sono quelle
 *  appena chieste, e tagliare la coda perderebbe proprio loro. */
export function mergePaxBriefingMemory(current: PaxBriefingMemory | null, added: PaxBriefingMemory): PaxBriefingMemory {
  if (!current) return added;
  return {
    date: added.date,
    turn: added.turn,
    // Il tetto taglia le più vecchie: le nuove proposte sono quelle che contano.
    situations: [...current.situations, ...added.situations].slice(-MAX_PAX_SITUATIONS),
  };
}
