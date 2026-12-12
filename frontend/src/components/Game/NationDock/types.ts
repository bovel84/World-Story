/**
 * World Story — Dossier Nazione: tipi condivisi
 * ============================================
 * Estratti da `NationDock.tsx` (blocco 2, punto 4): comportamento invariato.
 */
import type { Region } from '../../../types';
import type {
  ArsenalResponse, Commitment, CrisisSnapshot, FiscalPolicyInfo, GovernmentSnapshot, PowerAgenda,
  GovernmentVoicesResponse, NaturalResourceSummary, PeacetimePressure, GovernmentFollowUpView, GovernmentAdvisorBriefView,
  ResourceQuote, SovereignDebtTranche, CountryInitialProfilePayload,
} from '../../../services/api';
import type { Trend, TrendTone } from '../accountTrend';
import type { CompletedProcess, NationalProcess } from '../nationDossier';
import type { StrategicBriefing } from '../strategicBriefing';
import type { DossierOpeningSnapshot } from '../nationalDossierLive';

/**
 * Bilancio ordinario canonico proiettato dal server: entrate primarie + ricavi
 * naturali, spese primarie + interessi. Ogni voce è opzionale: un campo
 * assente non vale zero.
 */
export interface OrdinaryBudgetFigures {
  primaryRevenue?: number;
  extraRevenue?: number;
  totalRevenue?: number;
  primaryExpenses?: number;
  interest?: number;
  totalExpenses?: number;
  monthlyBalance?: number;
}

export interface NationAccount {
  polityId?: string;
  provinces?: number;
  population?: number;
  gdp?: number;
  militaryPower?: number;
  factories?: number;
  ports?: number;
  universities?: number;
  forces?: number;
  mobilized?: number;
  monthlyRevenue?: number;
  monthlyExpenses?: number;
  monthlyBalance?: number;
  annualGrowthRate?: number;
  stability?: number;
  defenceBurdenPct?: number;
  /** Pressione fiscale applicata alla nazione, in % del PIL. */
  taxRatePct?: number;
  /** Debito pubblico lordo ereditato in % del PIL (dal registro reale). */
  debtBurdenPct?: number;
  /** Peso degli interessi sulle entrate annuali, calcolato dal motore (%). */
  debtServicePct?: number;
  /** Rapporto debito/PIL effettivo (titoli emessi + scoperto), calcolato dal motore. */
  debtRatioPct?: number;
  warEffort?: number;
  socialTension?: number;
  nominalGdpUsdBillions?: number;
  gdpPerCapitaUsd?: number;
  government?: string;
  /** Tesoreria e debito registrati nel punto storico (mld USD). */
  money?: number;
  debt?: number;
  /** Bilancio ordinario del mese proiettato dal server (presente quando il conto è composto). */
  ordinaryBudget?: OrdinaryBudgetFigures | null;
  /** Disponibilità derivata dal profilo del paese (non dagli oggetti di mappa). */
  capacityBase?: { factories?: number; ports?: number; universities?: number; forces?: number };
  /** Fonti leggibili del profilo di capacità (PIL, abitanti, costa). */
  capacitySources?: string;
}

/** Magazzino materiale del paese (shape di `MaterialEconomy.ResourceStock`). */
import type { MaterialBalanceRow } from '../materialBalance';

export interface NationResources {
  money?: number;
  food?: number;
  clothing?: number;
  weapons?: number;
  fuel?: number;
  research?: number;
  technologies?: string[];
  /** Riserve e magazzino delle risorse naturali dinamiche. */
  natural?: NaturalResourceSummary[];
  /** Quotazioni di mercato per le risorse possedute. */
  market?: ResourceQuote[];
  /** Debito pubblico **lordo** (titoli + scoperto), tetto di credito e spazio residuo (mld USD). */
  debt?: number;
  /** Lordo esplicito: stesso valore di `debt`, senza rinominare la colonna storica. */
  debtGross?: number;
  /** Debito **netto** della cassa positiva: lordo − liquidità (calcolato dal server). */
  debtNet?: number;
  /** Bilancio ordinario canonico del mese (voci primarie, extra, interessi). */
  budget?: OrdinaryBudgetFigures | null;
  creditLimit?: number;
  creditHeadroom?: number;
  /** Portafoglio del debito: titoli con tasso e scadenza. */
  debts?: SovereignDebtTranche[];
  /** Scoperto di cassa puro, distinto dai titoli emessi. */
  overdraft?: number;
  /** Interessi passivi annui sull'intero debito (mld). */
  annualInterest?: number;
  /** Scadenza media ponderata residua dei titoli (anni). */
  averageMaturityYears?: number;
  debtRatioPct?: number;
  /** Tasso di mercato oggi per una nuova emissione. */
  marketRatePct?: number;
  /** Capacità di stoccaggio e fabbisogno mensile del magazzino materiale. */
  capacity?: { food?: number; clothing?: number; weapons?: number; fuel?: number };
  needs?: { food?: number; clothing?: number; weapons?: number; fuel?: number };
  /**
   * Bilancio materiale del mese (MATERIEL-CLARITY): quanto si produce, quanto
   * si consuma, saldo e materiale perso al tetto. Derivato dal motore.
   */
  balance?: MaterialBalanceRow[] | null;
  /** Modificatori nazionali attivi (proposti dal modello, decadono nel tempo). */
  modifiers?: { stability?: number; socialTension?: number; warEffort?: number; revenueMultiplier?: number; growthModifier?: number };
}

export interface NationDockProps {
  governmentType: string;
  /**
   * H11 — Filoni del mondo che toccano questa nazione. Significato del preset
   * (standard H01), non un fatto del motore: nessuna cifra, subordinato allo
   * stato. Il dossier li mostra come contesto storico, non come dati.
   */
  storylines?: Array<{ id: string; title: string; domain: string; state: string; pressure: number; summary: string; trajectory?: string; parties: string[] }>;
  account?: NationAccount | null;
  /** Magazzino materiale pubblicato dal motore (legacy). */
  resources?: NationResources | null;
  /** Arsenale, risorse naturali e catalogo militare (legacy). */
  arms?: ArsenalResponse | null;
  /** Costruisce o importa equipaggiamento. */
  procure?: (mode: 'build' | 'buy', equipmentId: string, quantity?: number) => Promise<void>;
  // D-1 — le props operative (creazione reparti, azioni di reparto, ordini)
  // sono uscite dal dossier insieme alla sala operativa: vivono in
  // `ForcesPanel`. Il dossier non esegue più azioni.
  /**
   * MAP P4.1 — identità dello snapshot canonico, la stessa usata dal context
   * inspector della mappa: turno/data/revisione/ramo diversi invalidano la
   * preview PRIMA → DOPO aperta nella sala di governo.
   */
  snapshotKey?: string;
  /** Vende o compra una risorsa naturale sul mercato. */
  trade?: (mode: 'sell' | 'buy', resourceId: string, quantity: number) => Promise<void>;
  /** Serie storica dei conti del paese (dal più vecchio al più recente). */
  accountHistory?: HistoryPoint[];
  regions?: Region[];
  ongoingProcesses?: NationalProcess[];
  /** Progetti chiusi di recente, mostrati sotto «Completati». */
  completedProcesses?: CompletedProcess[];
  mandateDecisions?: Array<{ mandateId: string; kind: string; resourceId: string; minStock: string; availableStock: string; shortfall: string; asOfDate: string; status: string }>;
  /** M07 passo 2 — obblighi di manutenzione degli impianti (proiezione read-only). */
  maintenanceObligations?: Array<{ facilityId: string; typeId: string; typeName: string; regionId: string; operational: boolean; resourceId: string; baseUnits: string; periodDays: number; available: string; sufficient: boolean; shortfall: string }>;
  onAcknowledgeMandateDecision?: (mandateId: string, kind: string) => Promise<void>;
  /** Anime del governo e dettaglio del bilancio calcolati dal motore. */
  government?: GovernmentSnapshot | null;
  /** Voci delle anime del governo generate dall'LLM (per il turno corrente). */
  governmentVoices?: GovernmentVoicesResponse | null;
  governmentVoicesLoading?: boolean;
  governmentVoicesError?: string | null;
  /** Chiede al motore LLM di far parlare il consiglio (on-demand). */
  onLoadGovernmentVoices?: () => void;
  /** La nazione fa debito: emette titoli con tasso di mercato e scadenza. */
  onBorrowDebt?: (amountMld: number, termYears: number) => Promise<void>;
  /** Politica fiscale corrente (aliquota scelta, limiti ed effetti). */
  fiscalPolicy?: FiscalPolicyInfo | null;
  /** Cambia la pressione fiscale: il motore ricalcola tutto di conseguenza. */
  onSetFiscalPolicy?: (taxRatePct: number) => Promise<void>;
  fiscalPolicyBusy?: boolean;
  /**
   * V01 — le sfide di pace entrano ancora nel read model (la lista unica le
   * elenca) ma **non si risolvono più qui**: il dossier è un documento di
   * stato. Le risposte si danno nel pannello `questioni`, a cui questo
   * pulsante rimanda.
   */
  pressures?: PeacetimePressure[] | null;
  /** WS-GOV-SITUATIONS-LOOP P1.8 — i seguiti dovuti delle decisioni chiuse. */
  followUps?: GovernmentFollowUpView[] | null;
  /** WS-GOV-ADVISOR-HUB — il briefing del Primo Consulente. */
  brief?: GovernmentAdvisorBriefView | null;
  /** V01 — apre il pannello Questioni, dove le sfide si risolvono. */
  onOpenQuestions?: () => void;
  /** Crisi nazionale: rischi di rivolta, default, invasione ed epilogo. */
  crisis?: CrisisSnapshot | null;
  /** LW06.1 — briefing già derivato una sola volta in `GameScreen`. */
  briefing?: StrategicBriefing;
  /** GAMEPLAY-LONG — obiettivi persistenti delle potenze del teatro. */
  strategicAgenda?: { powers: PowerAgenda[] } | null;
  /** Polity della nazione giocata: serve a ordinare le strategie per rilevanza. */
  playerPolityId?: string | null;
  /** Registro strutturato degli impegni (trattati, promesse, ultimatum). */
  commitments?: { commitments: Commitment[]; attention: Commitment[] } | null;
  /** Data del mondo: serve a mostrare le scadenze, non a calcolarle. */
  today?: string;
  /**
   * Dossier Nazionale — baseline canonica del Turno 0 (`CountryInitialProfile`),
   * come persistita dal bootstrap. Sola lettura: serve al confronto
   * «attuale vs inizio». Assente nei salvataggi legacy.
   */
  initialProfile?: CountryInitialProfilePayload | null;
  /**
   * Dossier Nazionale — la baseline verificata: la riga di
   * `national_account_history` del giorno Mondo, turno 1. Quando c'è, il
   * profilo grezzo non partecipa al confronto (nessuna mescolanza di campi).
   */
  openingSnapshot?: DossierOpeningSnapshot | null;
}

/** Un punto dello storico: data di gioco e conto già pubblicato dal motore. */
export interface HistoryPoint {
  date: string;
  turn?: number;
  account: NationAccount;
}

/** Tono semantico di una cifra: colore e barra laterale della carta. */
export type Tone = 'positive' | 'negative' | 'warning' | 'neutral';


export interface MetricTrend {
  trend: Trend | null;
  /** Variazione formattata, es. «+0,12 mld». */
  deltaText: string;
  tone: TrendTone;
}
