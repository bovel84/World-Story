/**
 * World Story — COUNTRY-CLARITY: National Operating Picture
 * ========================================================
 * Il punto d'ingresso della lettura: mette in fila i **sei** domini del paese
 * (economia, risorse, industria, forze armate, popolo, governo), dice come sta
 * il paese in una riga e che cosa chiede attenzione per primo.
 *
 * M01 — «Popolo» è l'area aggiunta perché la dimensione civile non ne aveva una:
 * chi governa per il benessere del proprio popolo deve poterlo leggere.
 *
 * In più compone la **sala operativa**: le risposte brevi alle domande che il
 * giocatore si fa davvero, tutte derivate dai read model qui sopra. Nessuna
 * chiamata, nessun LLM, nessun numero nuovo: solo ciò che il motore pubblica.
 */
import { formatMoney, formatNumber, formatPercent, humanizeIsoDates } from '../../utils/format';

/** Prova del 13/12 — la provenienza del motore in italiano, senza gergo né ISO. */
const PROVENANCE_WORDS: Record<string, string> = {
  'llm-estimate': 'stima del modello', 'historical+map': 'dati storici e mappa', deterministic: 'calcolo deterministico',
  low: 'affidabilità bassa', medium: 'affidabilità media', high: 'affidabilità alta',
};
export function publicCapacitySources(text: string): string {
  return humanizeIsoDates(text).replace(/\(([a-z+-]+), (low|medium|high)\)/g,
    (match, source: string, confidence: string) => PROVENANCE_WORDS[source]
      ? `(${PROVENANCE_WORDS[source]}, ${PROVENANCE_WORDS[confidence]})` : match);
}
import { MONEY_UNIT } from './NationDock/format';
import type { NationAccount, NationResources, HistoryPoint } from './NationDock/types';
import type { ArsenalResponse, Commitment, GovernmentSnapshot, NationalBudgetDetail, PeacetimePressure } from '../../services/api';
import type { CrisisSnapshot } from '../../services/api';
import type { NationalProcess } from './nationDossier';
import { economyOperatingPicture, type EconomyPicture } from './economyOperatingPicture';
import { resourceOperatingPicture, type ResourcePicture } from './resourceOperatingPicture';
import { industryOperatingPicture, type IndustryPicture } from './industryOperatingPicture';
import { governmentOperatingPicture, type GovernmentPicture } from './governmentOperatingPicture';
import { militaryOperatingPicture, type MilitaryPicture } from './militaryOperatingPicture';
import { peopleOperatingPicture, type PeoplePicture } from './peopleOperatingPicture';
import {
  DOMAIN_STATUS_LABEL, attentionFrom, finiteOrNull, statusTone, worstStatus,
  type DomainDriver, type DomainStatus, type DomainStatusLevel, type DriverTone,
} from './domainStatus';
import type { Tone } from './NationDock/types';

/** I toni del Dossier non conoscono «critical»: qui la mappa, senza ambiguità. */
const driverTone = (tone: Tone): DriverTone => (tone === 'negative' ? 'critical' : tone);

export interface OperatingDomain extends DomainStatus {
  id: 'economia' | 'risorse' | 'industria' | 'militare' | 'popolo' | 'governo';
  label: string;
  /** Cifre chiave del dominio, già formattate. */
  facts: Array<{ label: string; value: string; tone?: DriverTone }>;
}

export interface OperatingAnswer {
  id: string;
  question: string;
  answer: string;
  detail?: string;
  tone: DriverTone;
}

export interface NationalOperatingPicture {
  status: DomainStatusLevel;
  headline: string;
  summary: string;
  domains: OperatingDomain[];
  attention: Array<DomainDriver & { domain: string }>;
  answers: OperatingAnswer[];
  economy: EconomyPicture;
  resources: ResourcePicture;
  industry: IndustryPicture;
  military: MilitaryPicture;
  /** M01 — la dimensione civile: istruzione, sanità, ricerca, tenore di vita. */
  people: PeoplePicture;
  government: GovernmentPicture;
}

export interface OperatingPictureInput {
  account?: Partial<NationAccount> | null;
  resources?: Partial<NationResources> | null;
  arsenal?: Partial<ArsenalResponse> | null;
  /** Risorse/assets del paese: reparti della base nazionale (`capacityBase`). */
  assets?: { capacityBase?: { forces?: number } } | null;
  government?: Partial<GovernmentSnapshot> | null;
  budget?: Partial<NationalBudgetDetail> | null;
  commitments?: { commitments: Commitment[]; attention: Commitment[] } | null;
  history?: HistoryPoint[];
  processes?: NationalProcess[] | null;
  completedProcesses?: unknown[] | null;
  maintenance?: Array<{ facilityId: string; typeName: string; operational: boolean; sufficient: boolean; resourceId: string; shortfall: string }> | null;
  crisis?: Partial<CrisisSnapshot> | null;
  pressures?: PeacetimePressure[] | null;
  today?: string | null;
}

/** Denaro con segno esplicito: saldi e variazioni, dove il segno è un'informazione. */
const money = (value: number | null, decimals = 1): string => (value === null ? '—' : formatMoney(value, { currency: MONEY_UNIT, decimals, sign: true }));
/** Denaro **senza** segno: livelli e grandezze (PIL, debito in essere), dove il segno non dice nulla. */
const level = (value: number | null, decimals = 0): string => (value === null ? '—' : formatMoney(value, { currency: MONEY_UNIT, decimals }));

export function nationalOperatingPicture(input: OperatingPictureInput): NationalOperatingPicture {
  const economy = economyOperatingPicture({ account: input.account, budget: input.budget, resources: input.resources, history: input.history });
  const resources = resourceOperatingPicture(input.resources);
  const industry = industryOperatingPicture({
    account: input.account,
    resources: input.resources,
    arsenal: input.arsenal,
    processes: input.processes,
    maintenance: input.maintenance,
  });
  const military = militaryOperatingPicture({
    resources: input.resources,
    arsenal: input.arsenal,
  });
  // M01 — l'area del popolo. Legge le voci civili che il motore pubblica nel
  // bilancio, più Atenei, ricerca e tenuta. Nessuna cifra nuova.
  const people = peopleOperatingPicture({
    account: input.account,
    resources: input.resources,
    budget: input.budget ?? null,
  });
  const government = governmentOperatingPicture({
    government: input.government,
    commitments: input.commitments,
    stability: finiteOrNull(input.account?.stability),
    socialTension: finiteOrNull(input.account?.socialTension),
    today: input.today,
  });

  const domains: OperatingDomain[] = [
    {
      id: 'economia',
      label: 'Economia e cassa',
      status: economy.status,
      headline: economy.headline,
      drivers: economy.drivers,
      facts: [
        { label: 'PIL', value: level(economy.metrics.find(metric => metric.id === 'gdp')?.value ?? null, 0), tone: 'neutral' },
        { label: 'Saldo mensile', value: money(economy.balance), tone: economy.balance === null ? 'neutral' : economy.balance >= 0 ? 'positive' : 'critical' },
        { label: 'Debito', value: level(finiteOrNull(input.resources?.debt), 0), tone: (finiteOrNull(input.resources?.debt) ?? 0) > 0 ? 'warning' : 'positive' },
        { label: 'Debito / PIL', value: economy.debtRatioPct === null ? '—' : formatPercent(economy.debtRatioPct, 0), tone: economy.debtRatioPct === null ? 'neutral' : economy.debtRatioPct >= 100 ? 'critical' : economy.debtRatioPct >= 60 ? 'warning' : 'positive' },
      ],
    },
    {
      id: 'risorse',
      label: 'Risorse e magazzino',
      status: resources.status,
      headline: resources.headline,
      drivers: resources.drivers,
      facts: [
        { label: 'Carburante', value: resources.fuel?.autonomy.text ?? '—', tone: resources.fuel?.tone ?? 'neutral' },
        { label: 'Materiali sotto soglia', value: `${resources.critical.length}`, tone: resources.critical.length === 0 ? 'positive' : 'warning' },
        { label: 'Giacimenti', value: `${resources.natural.length}`, tone: 'neutral' },
        { label: 'Ricerca', value: resources.researchPoints === null ? '—' : formatNumber(resources.researchPoints), tone: 'neutral' },
      ],
    },
    {
      id: 'industria',
      label: 'Industria e produzione',
      status: industry.status,
      headline: industry.headline,
      drivers: industry.drivers,
      facts: [
        { label: 'Stabilimenti', value: industry.establishments === null ? '—' : formatNumber(industry.establishments), tone: (industry.establishments ?? 0) > 0 ? 'neutral' : 'warning' },
        { label: 'Capacità usata', value: formatPercent(industry.usedPct, 0), tone: industry.saturated ? 'critical' : industry.usedPct >= 85 ? 'warning' : industry.usedPct >= 60 ? 'positive' : 'neutral' },
        { label: 'Linee libere', value: formatNumber(industry.capacityFree), tone: industry.capacityFree > 0 ? 'positive' : 'warning' },
        { label: 'Lavorazioni attive', value: formatNumber(industry.assignments.length), tone: 'neutral' },
      ],
    },
    {
      id: 'militare',
      label: 'Forze armate',
      status: military.status,
      headline: military.headline,
      drivers: military.drivers,
      facts: [
        { label: 'Uomini in armi', value: military.manpower ? formatNumber(military.manpower.activePersonnel + military.manpower.mobilizedPersonnel) : '—', tone: military.manpower && military.manpower.activePersonnel + military.manpower.mobilizedPersonnel > 0 ? 'neutral' : 'warning' },
        { label: 'Prontezza', value: military.readiness ? formatPercent(military.readiness.readinessPct, Number.isInteger(military.readiness.readinessPct) ? 0 : 1) : '—', tone: military.readiness ? statusTone(military.readiness.status) : 'neutral' },
        { label: 'Copertura armi individuali', value: formatPercent(military.coverage.find(row => row.id === 'individualWeapons')?.pct ?? 0, 1), tone: military.coverage.find(row => row.id === 'individualWeapons')?.tone ?? 'neutral' },
        { label: 'Prodotti in casa', value: `${military.procurement.filter(row => row.domestic).length}`, tone: 'neutral' },
      ],
    },
    {
      // M01 — l'area che mancava. Prima di questa, la dimensione civile del
      // governo era una sola scheda di dettaglio: un giocatore che voleva
      // investire nel proprio popolo non aveva un'area da guardare.
      id: 'popolo',
      label: 'Popolo e benessere',
      status: people.status,
      headline: people.headline,
      drivers: people.drivers,
      facts: [
        {
          label: 'Spesa civile',
          value: people.socialBurdenPct !== null && people.educationBurdenPct !== null
            ? `${formatPercent(people.socialBurdenPct + people.educationBurdenPct, 1)} del PIL`
            : '—',
          tone: people.civilianShareOfSpendingPct !== null && people.civilianShareOfSpendingPct >= 60 ? 'positive' : 'neutral',
        },
        { label: 'Atenei', value: people.universities === null ? '—' : formatNumber(people.universities), tone: (people.universities ?? 0) > 0 ? 'positive' : 'warning' },
        { label: 'PIL pro capite', value: people.gdpPerCapiteUsd === null ? '—' : formatNumber(people.gdpPerCapiteUsd), tone: 'neutral' },
        { label: 'Tecnologie sbloccate', value: people.technologiesUnlocked === null ? '—' : formatNumber(people.technologiesUnlocked), tone: 'neutral' },
      ],
    },
    {
      id: 'governo',
      label: 'Governo e società',
      status: government.status,
      headline: government.headline,
      drivers: government.drivers,
      facts: [
        { label: 'Stabilità', value: government.stability === null ? '—' : formatPercent(government.stability, 0), tone: government.stability === null ? 'neutral' : government.stability >= 55 ? 'positive' : government.stability >= 40 ? 'warning' : 'critical' },
        { label: 'Tensione sociale', value: government.socialTension === null ? '—' : formatPercent(government.socialTension, 0), tone: government.socialTension === null ? 'neutral' : government.socialTension >= 55 ? 'critical' : government.socialTension >= 35 ? 'warning' : 'positive' },
        { label: 'Fazioni che sostengono', value: `${government.supporting.length}`, tone: government.supporting.length > 0 ? 'positive' : 'warning' },
        { label: 'Fazioni insoddisfatte', value: `${government.unsatisfied.length}`, tone: government.unsatisfied.length === 0 ? 'positive' : 'warning' },
      ],
    },
  ];

  const status = worstStatus(domains.map(domain => domain.status));
  const attention = attentionFrom(domains, 5);
  // Il dominio peggiore è il **primo** in ordine canonico con quello stato:
  // stessa priorità dell'elenco (situazione, forze armate, industria, risorse,
  // economia, governo) e nessuna scelta arbitraria a parità di gravità.
  const worst = domains.find(domain => domain.status === status) ?? domains[0];

  // Quando il paese non tiene, la frase in testa cita il **problema** del
  // dominio peggiore (il primo driver non positivo), non la sua sintesi: una
  // sintesi positiva accanto a uno stato critico sarebbe fuorviante.
  const worstDriver = worst.drivers.find(driver => driver.tone === 'critical' || driver.tone === 'warning') ?? null;
  const headline = status === 'healthy'
    ? 'Il paese tiene: nessun dominio in difficoltà.'
    : status === 'stable'
      ? 'Situazione sotto controllo, con margini da difendere.'
      : `Il punto debole è ${worst.label.toLowerCase()}: ${worstDriver?.label ?? worst.headline}${worstDriver?.detail ? ` — ${worstDriver.detail}` : ''}`;

  const summary = `${DOMAIN_STATUS_LABEL[status]} · ${attention.length === 0 ? 'nessuna attenzione urgente' : `${attention.length} attenzioni da decidere`}`;

  const answers = operatingAnswers({ economy, resources, industry, military, government, input, status, attention });

  return { status, headline, summary, domains, attention, answers, economy, resources, industry, military, people, government };
}

/**
 * Sala operativa: le risposte brevi alle domande del giocatore. Ogni risposta
 * cita il numero del motore da cui deriva; se il dato non esiste, lo dice.
 */
function operatingAnswers(args: {
  economy: EconomyPicture;
  resources: ResourcePicture;
  industry: IndustryPicture;
  military: MilitaryPicture;
  government: GovernmentPicture;
  input: OperatingPictureInput;
  status: DomainStatusLevel;
  attention: Array<DomainDriver & { domain: string }>;
}): OperatingAnswer[] {
  const { economy, resources, industry, military, government, input, status, attention } = args;
  const answers: OperatingAnswer[] = [];

  answers.push({
    id: 'situazione',
    question: 'Come sta il paese?',
    answer: `${DOMAIN_STATUS_LABEL[status]}`,
    tone: statusTone(status),
    detail: attention.length > 0 ? `Prima attenzione: ${attention[0].label} (${attention[0].domain}).` : 'Nessuna attenzione urgente.',
  });

  answers.push({
    id: 'problema',
    question: 'Qual è il problema più urgente?',
    answer: attention.length > 0 ? attention[0].label : 'Nessun problema urgente',
    tone: attention.length > 0 ? attention[0].tone : 'positive',
    detail: attention.length > 0 ? attention[0].detail ?? attention[0].domain : 'Tutti i domini sono sopra le soglie di allerta.',
  });

  if (military.manpower) {
    const reparti = (value: number) => `${formatNumber(value)} ${value === 1 ? 'reparto' : 'reparti'}`;
    const uomini = military.manpower.activePersonnel + military.manpower.mobilizedPersonnel;
    answers.push({
      id: 'manpower',
      question: 'Quante forze ho sotto le armi?',
      answer: `${formatNumber(uomini)} uomini · ${reparti(military.manpower.standing)}`,
      tone: uomini > 0 ? 'neutral' : 'warning',
      detail: `${formatNumber(military.manpower.activePersonnel)} in servizio permanente · ${formatNumber(military.manpower.availableReserve)} riservisti richiamabili su ${formatNumber(military.manpower.reservePersonnel)} addestrati. Un reparto vale ${formatNumber(military.manpower.menPerFormation)} uomini secondo la dottrina d’epoca${military.epochLabel ? ` (${military.epochLabel})` : ''}.`,
    });
    answers.push({
      id: 'mobilitati',
      question: 'Quanti reparti sono mobilitati?',
      answer: reparti(military.manpower.mobilized),
      tone: military.manpower.mobilized > 0 ? 'warning' : 'positive',
      detail: military.manpower.mobilized > 0
        ? `${formatNumber(military.manpower.mobilizedPersonnel)} riservisti alle armi (${formatPercent(military.manpower.mobilizedPct, 1)} della forza): consumano equipaggiamento per diventare operativi.`
        : 'Nessuna riserva richiamata: la forza permanente basta al momento.',
    });
  } else {
    answers.push({
      id: 'manpower',
      question: 'Quante forze ho sotto le armi?',
      answer: 'Dato non pubblicato',
      tone: 'neutral',
      detail: 'Il motore non espone reparti in armi per questa partita.',
    });
  }

  const equipped = military.coverage.filter(row => row.actual > 0);
  answers.push({
    id: 'equipaggiamenti',
    question: 'Con quali equipaggiamenti combattono?',
    answer: equipped.length > 0 ? `${equipped.length} categorie in servizio` : 'Nessun equipaggiamento in servizio',
    tone: equipped.length > 0 ? 'neutral' : 'warning',
    detail: equipped.length > 0
      ? equipped.map(row => `${row.label} ×${formatNumber(row.actual)}`).join(' · ') + '.'
      : 'Costruisci o importa dal catalogo della sezione Forze armate.',
  });

  const weakest = [...military.coverage].sort((a, b) => a.pct - b.pct)[0];
  answers.push({
    id: 'sufficienza',
    question: 'Sono equipaggiati a sufficienza?',
    answer: weakest ? `Copertura più debole: ${formatPercent(weakest.pct, Number.isInteger(weakest.pct) ? 0 : 1)}` : 'Dato non disponibile',
    tone: weakest?.tone ?? 'neutral',
    detail: weakest
      ? `${weakest.label}: ${formatNumber(weakest.actual)} in servizio su ${formatNumber(weakest.required)} della dotazione di riferimento.`
      : 'Il motore non pubblica l’arsenale di questa partita.',
  });

  answers.push({
    id: 'carburante',
    question: 'Quanto carburante possiedo?',
    answer: resources.fuel ? resources.fuel.autonomy.text : 'Dato non pubblicato',
    tone: resources.fuel?.tone ?? 'neutral',
    detail: resources.fuel
      ? `Scorta ${formatNumber(resources.fuel.stock ?? 0)}${resources.fuel.capacity ? ` su un tetto di ${formatNumber(resources.fuel.capacity)}` : ''} · consumo ${formatNumber(resources.fuel.consumptionPerMonth ?? 0)}/mese.`
      : 'Il bilancio materiale del carburante non è pubblicato.',
  });

  answers.push({
    id: 'operazioni',
    question: 'Quanto tempo posso sostenere le operazioni?',
    answer: military.readiness ? `Prontezza ${formatPercent(military.readiness.readinessPct, Number.isInteger(military.readiness.readinessPct) ? 0 : 1)}` : 'Prontezza non pubblicata',
    tone: military.readiness ? statusTone(military.readiness.status) : 'neutral',
    detail: military.readiness?.drivers.filter(driver => driver.tone !== 'positive')[0]?.label
      ?? 'Nessun vincolo materiale rilevante: copertura, carburante e scorte sono sopra le soglie.',
  });

  answers.push({
    id: 'fabbriche',
    question: 'Che cosa producono le mie fabbriche?',
    answer: industry.assignments.length > 0
      ? `${industry.assignments.length} lavorazioni su ${industry.capacityTotal} linee`
      : 'Nessuna lavorazione attiva',
    tone: industry.assignments.length > 0 ? 'neutral' : 'warning',
    detail: industry.assignments.length > 0
      ? industry.assignments.slice(0, 3).map(item => `${item.label} (${item.sector})`).join(' · ') + '.'
      : 'Le linee sono libere: avvia un ordine di produzione o un progetto.',
  });

  answers.push({
    id: 'capacita',
    question: 'Quanto della capacità industriale sto usando?',
    answer: industry.capacityPublished ? `${formatPercent(industry.usedPct, 0)}` : 'Dato non pubblicato',
    tone: !industry.capacityPublished ? 'neutral' : industry.saturated ? 'critical' : industry.usedPct >= 85 ? 'warning' : industry.usedPct >= 60 ? 'positive' : 'neutral',
    detail: !industry.capacityPublished
      ? 'Il motore non pubblica il quadro della capacità industriale per questa partita.'
      : `${industry.capacityUsed} linee occupate, ${industry.capacityFree} libere su ${industry.capacityTotal}${industry.saturated ? ` · industria satura: ${industry.demand} linee richieste, ritmo ridotto al ${formatPercent(industry.overflowFactor * 100, 0)}` : ''}.`,
  });

  const domestic = military.procurement.filter(row => row.domestic);
  const inProduction = military.procurement.filter(row => row.inProduction > 0);
  answers.push({
    id: 'produzione-interna',
    question: 'Quali armi produco internamente?',
    answer: domestic.length > 0 ? `${domestic.length} sistemi producibili` : 'Nessun sistema producibile',
    tone: domestic.length > 0 ? 'positive' : 'warning',
    detail: inProduction.length > 0
      ? `In costruzione adesso: ${inProduction.map(row => `${row.name} ×${formatNumber(row.inProduction)}`).join(', ')}.`
      : domestic.slice(0, 3).map(row => row.name).join(' · ') + (domestic.length > 3 ? ' …' : ''),
  });

  const importOnly = military.procurement.filter(row => !row.canBuild && row.canBuy);
  answers.push({
    id: 'importazioni',
    question: 'Quali devo importare?',
    answer: importOnly.length > 0 ? `${importOnly.length} sistemi solo dall’estero` : 'Nessuna dipendenza obbligata',
    tone: importOnly.length > 0 ? 'warning' : 'positive',
    detail: importOnly.length > 0
      ? importOnly.slice(0, 3).map(row => row.name).join(' · ') + (importOnly.length > 3 ? ' …' : '')
      : 'Tutto ciò che è in servizio è producibile in casa o già acquisito.',
  });

  // Ricerca e infrastrutture: le due leve che non hanno una sezione propria.
  const technologies = Array.isArray(input.resources?.technologies) ? input.resources!.technologies! : [];
  answers.push({
    id: 'ricerca',
    question: 'Quanta ricerca ho e che cosa ho sbloccato?',
    answer: resources.researchPoints === null ? 'Ricerca non pubblicata' : `${formatNumber(resources.researchPoints)} punti ricerca`,
    tone: resources.researchPoints === null ? 'neutral' : 'neutral',
    detail: `${formatNumber(finiteOrNull(input.account?.universities) ?? 0)} atenei · ${technologies.length > 0 ? `${technologies.length} tecnologie sbloccate` : 'nessuna tecnologia sbloccata'}.`,
  });
  answers.push({
    id: 'infrastrutture',
    question: 'Che infrastrutture ho?',
    answer: `${formatNumber(industry.establishments ?? 0)} stabilimenti · ${formatNumber(industry.ports)} porti · ${formatNumber(industry.universities)} atenei`,
    tone: 'neutral',
    detail: input.account?.capacitySources
      ? `Base nazionale calcolata dal motore: ${publicCapacitySources(input.account.capacitySources)}.`
      : 'Fabbriche, porti e atenei sono quelli del conto nazionale e della mappa.',
  });

  answers.push({
    id: 'economia',
    question: 'Quanto produce e quanto spende il paese?',
    answer: economy.balance === null ? 'Bilancio non pubblicato' : `${economy.diagnosis.title}`,
    tone: economy.diagnosis.tone,
    detail: economy.diagnosis.detail,
  });

  answers.push({
    id: 'debito',
    question: 'Sto accumulando debito?',
    answer: finiteOrNull(input.resources?.debt) !== null && (finiteOrNull(input.resources?.debt) ?? 0) > 0
      ? `${level(finiteOrNull(input.resources?.debt), 0)} (${economy.debtRatioPct === null ? '—' : formatPercent(economy.debtRatioPct, 0)} del PIL)`
      : 'Nessun debito pubblico',
    tone: (economy.debtRatioPct ?? 0) >= 100 ? 'critical' : (economy.balance ?? 0) < 0 ? 'warning' : 'positive',
    detail: economy.balance !== null && economy.balance < 0
      ? `Con un disavanzo di ${money(economy.balance)} al mese il debito cresce dello stesso ordine ogni mese.`
      : 'Il saldo non alimenta nuovo debito.',
  });

  answers.push({
    id: 'sostegno',
    question: 'Quale fazione politica mi sostiene?',
    answer: government.supporting.length > 0
      ? `${government.supporting[0].name} (${formatPercent(government.supporting[0].satisfaction, 0)})`
      : government.dominant ? `${government.dominant.name}: appoggio tiepido` : 'Nessuna fazione pubblicata',
    tone: government.supporting.length > 0 ? 'positive' : 'neutral',
    detail: government.supporting.length > 0
      ? government.supporting.map(faction => `${faction.name} ${formatPercent(faction.satisfaction, 0)}`).join(' · ') + '.'
      : 'Nessuna fazione è sopra la soglia di sostegno dichiarato.',
  });

  answers.push({
    id: 'opposizione',
    question: 'Quale fazione è arrabbiata e perché?',
    answer: government.unsatisfied.length > 0
      ? `${government.unsatisfied[0].name} (${formatPercent(government.unsatisfied[0].satisfaction, 0)})`
      : 'Nessuna fazione insoddisfatta',
    tone: government.unsatisfied.length > 0 ? 'warning' : 'positive',
    detail: government.unsatisfied.length > 0
      ? (government.unsatisfied[0].grievance ?? `Chiede: ${government.unsatisfied[0].demand}.`)
      : 'Tutte le fazioni sono almeno neutrali.',
  });

  const processes = input.processes ?? [];
  const blocked = industry.assignments.filter(item => item.blocker);
  answers.push({
    id: 'progetti',
    question: 'Quali progetti sono in corso e cosa li rallenta?',
    answer: processes.length > 0 ? `${processes.length} progetti attivi` : 'Nessun progetto in corso',
    tone: blocked.length > 0 ? 'warning' : 'neutral',
    detail: processes.length > 0
      ? blocked.length > 0
        ? `Rallentati: ${blocked.slice(0, 2).map(item => `${item.label} (${item.blocker})`).join(' · ')}.`
        : `In corso: ${processes.slice(0, 3).map(process => process.title).join(' · ')}${processes.length > 3 ? ' …' : ''}.`
      : 'Apri la sezione Progetti per avviarne uno.',
  });

  answers.push({
    id: 'promesse',
    question: 'Quali promesse sto mantenendo o tradendo?',
    answer: `${government.promises.kept} mantenute · ${government.promises.open} aperte${government.promises.broken > 0 ? ` · ${government.promises.broken} tradite` : ''}`,
    tone: government.promises.broken > government.promises.kept ? 'warning' : 'neutral',
    detail: government.promises.dueSoon > 0
      ? `${government.promises.dueSoon} impegni scadono entro 30 giorni.`
      : 'Nessuna scadenza imminente nel registro degli impegni.',
  });

  return answers;
}
