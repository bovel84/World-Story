/**
 * MG05 µ3 — L'agenda legge lo stato VERO della partita
 * ===================================================
 * `GovernmentAgenda.ts` è puro: trasforma fatti in scelte. Questo modulo
 * raccoglie i fatti — deficit dei cantieri, fazioni, bilancio, debito, opere —
 * dallo stato della partita, e li consegna all'agenda.
 *
 * Tre vincoli, che sono il punto:
 *
 *  - **I deficit dei cantieri sono misurati, non raccontati.** Si guarda ogni
 *    progetto che ha un contesto operativo e si confronta la distinta della fase
 *    attiva con ciò che il detentore ha davvero: la stessa aritmetica di
 *    `ProjectWorks.consumePhaseInputs`, letta senza consumare. Un cantiere che
 *    non è bloccato non produce una voce.
 *  - **Le cifre che il motore non ha non si inventano.** Se il bilancio o il
 *    debito non sono disponibili, la voce non si crea: meglio un'agenda più
 *    corta che un numero plausibile.
 *  - **Sola lettura.** Nessuna funzione qui prenota, spende o costruisce. È
 *    l'invariante MG-I1: il Governo propone, la bozza passa per la coda.
 */

import db from '../database';
import { parseInteger } from '../domain/quantities';
import { ledgerUnitId } from '../services/StrictEffectProducerService';
import { listStrictProjects } from '../repositories/project-runtime.repository';
import { getReservationAvailability } from '../services/ReservationService';
import { buildAgenda, type AgendaDeficit, type AgendaFaction, type GovernmentAgenda } from '../core/government/GovernmentAgenda';
import { composeCabinet, type CabinetSession } from '../core/government/Cabinet';
import { governmentSalienceInput } from '../core/government/GovernmentSalienceSnapshot';
import type { VerifiedWorldSnapshot } from '../core/government/VerifiedWorldSnapshot';
import { totalFundsFor } from '../core/feasibility/WorkPlan';
import { resolveWorkHolders } from './WorkHolders';
import { readAvailability } from './FeasibilityReadings';
import type { AvailabilityReadings } from '../core/feasibility/Availability';
import { governmentSnapshot } from '../core/simulation/GovernmentFactions';
import { loadSimulationCatalog } from '../scenario/loader';
import { scenarioDirectoryForGame } from '../scenario/package-binding';
import path from 'path';
import type { SimulationCatalog } from '../scenario/types';

/** L'id dell'effetto di consumo di una fase: la stessa derivazione di
 *  `ProjectWorks`, così le due letture non possono divergere. */
function consumeEffectIdFor(projectId: string, phaseId: string): string {
  return `cs_${projectId.slice('prj_'.length).slice(0, 12)}_${phaseId}`;
}

/** Il saldo di un detentore, senza sottrarre le riserve: quanto C'È. */
function holdingOf(branchId: string, kind: 'money' | 'material', unitId: string, holder: string): bigint {
  const rows = db.prepare(
    'SELECT to_ref, from_ref, delta FROM ledger_entries WHERE branch_id = ? AND kind = ? AND unit_id = ? AND (to_ref = ? OR from_ref = ?)',
  ).all(branchId, kind, unitId, holder, holder) as { to_ref: string | null; from_ref: string | null; delta: string }[];
  let total = 0n;
  for (const row of rows) total += row.to_ref === holder ? parseInteger(row.delta, 'delta') : -parseInteger(row.delta, 'delta');
  return total;
}

export interface AgendaReadingInput {
  readonly gameId: string;
  readonly branchId: string | null;
  readonly playerPolityId: string;
  /** La fotografia del governo, già calcolata dalla sessione. */
  readonly government: ReturnType<typeof governmentSnapshot>;
  readonly catalog: SimulationCatalog | null;
}

/**
 * I deficit che BLOCCANO un cantiere, misurati sul ledger.
 *
 * Si guarda la fase attiva di ogni progetto con contesto: la distinta è quella
 * del piano, la disponibilità è quella del detentore **senza** sottrarre la
 * riserva del progetto (che è sua, e sta per spenderla). Un progetto che ha
 * tutto non produce una voce.
 */
export function blockedDeficits(input: AgendaReadingInput): readonly AgendaDeficit[] {
  const { branchId, catalog } = input;
  if (!branchId || !catalog) return [];
  const deficits: AgendaDeficit[] = [];

  for (const project of listStrictProjects(input.gameId, branchId)) {
    const work = catalog.works?.find(item => item.id === project.workId);
    if (!work) continue;

    // Si guarda la fase in corso E quella che sta per partire. Guardare solo
    // l'attiva sarebbe troppo tardi: la fase attiva ha già consumato la sua
    // distinta, quindi il suo fabbisogno risulta coperto anche quando il
    // cantiere si fermerà alla fase successiva — misurato: un cantiere con la
    // prima fase in corso e l'acciaio esaurito non produceva alcuna voce. Il
    // Governo deve vedere il problema PRIMA che il cantiere si fermi.
    const completed = new Set(project.state.phases.filter(phase => phase.status === 'completed').map(phase => phase.id));
    const candidates = work.phases.filter(phase => {
      const state = project.state.phases.find(candidate => candidate.id === phase.id);
      if (!state) return false;
      if (state.status === 'completed' || state.status === 'cancelled') return false;
      // Attiva o bloccata: è ora. Pianificata con le dipendenze soddisfatte: è
      // il passo che segue, e il suo fabbisogno riguarda il Governo adesso.
      if (state.status === 'active' || state.status === 'blocked') return true;
      return state.status === 'planned' && phase.dependencyIds.every(dep => completed.has(dep));
    });

    for (const declaration of candidates) {
    // Una fase che ha GIÀ consumato la sua distinta non ha un deficit: il suo
    // materiale l'ha preso. Riportarlo sarebbe un problema inventato — e
    // nasconderebbe quello vero, della fase che deve ancora partire.
    const alreadyConsumed = db.prepare(
      'SELECT COUNT(*) AS n FROM ledger_entries WHERE branch_id = ? AND effect_id = ?',
    ).get(branchId, consumeEffectIdFor(project.projectId, declaration.id)) as { n: number };
    if (alreadyConsumed.n > 0) continue;

    for (const material of declaration.inputs) {
      const unitId = ledgerUnitId(material.resourceId);
      const held = holdingOf(branchId, 'material', unitId, project.context.materialActorId);
      const required = parseInteger(material.baseUnits, 'required');
      if (required > held) {
        const resource = catalog.resources.find(r => r.id === material.resourceId);
        deficits.push({
          code: 'MATERIAL_SHORTAGE',
          id: material.resourceId,
          required: required.toString(),
          available: held.toString(),
          missing: (required - held).toString(),
          unit: resource?.unit.symbol ?? '',
        });
      }
    }

    if (declaration.funds) {
      const unitId = ledgerUnitId(declaration.funds.currencyId);
      const held = holdingOf(branchId, 'money', unitId, project.context.payerActorId);
      const required = parseInteger(declaration.funds.minorUnits, 'required');
      if (required > held) {
        deficits.push({
          code: 'INSUFFICIENT_CASH',
          id: declaration.funds.currencyId,
          required: required.toString(),
          available: held.toString(),
          missing: (required - held).toString(),
          unit: 'unità minime',
        });
      }
    }
    }
  }
  return deficits;
}

/**
 * Le opere del catalogo, con ciò che manca al paese per costruirle.
 *
 * Per ogni risorsa della distinta si confronta il fabbisogno TOTALE dell'opera
 * con ciò che il migliore detentore del paese ha davvero: è la stessa regola del
 * deficit — il totale per unità, non la differenza di una fase.
 */
export function buildableWorks(input: AgendaReadingInput): readonly { workId: string; name: string; missing: readonly string[] }[] {
  const { branchId, catalog } = input;
  if (!catalog) return [];
  if (!branchId) return (catalog.works ?? []).map(work => ({ workId: work.id, name: work.name, missing: ['stato economico non disponibile'] }));

  const readingsByActor = new Map<string, AvailabilityReadings>();
  const readFor = (actorId: string): AvailabilityReadings => {
    let cached = readingsByActor.get(actorId);
    if (!cached) { cached = readAvailability(branchId, actorId, catalog); readingsByActor.set(actorId, cached); }
    return cached;
  };
  return (catalog.works ?? []).map(work => {
    // Same holders, bill and free availability as preflight; do not borrow a
    // private actor's cash or combine materials from incompatible holders.
    const holders = resolveWorkHolders(catalog, branchId, input.playerPolityId, work, readFor);
    const missing = holders.missingMaterials.map(item => {
      const resource = catalog.resources.find(r => r.id === item.resourceId);
      return `${resource?.name ?? item.resourceId} (mancano ${item.missing} ${resource?.unit.symbol ?? ''})`.trim();
    });
    if (!holders.materialActorId && !missing.length) missing.push(holders.note ?? 'detentore dei materiali non disponibile');
    const funds = totalFundsFor(work);
    if (funds && !holders.payerActorId) missing.push('tesoreria non disponibile');
    else if (funds) {
      const availability = getReservationAvailability(branchId, {
        kind: 'money', unitId: ledgerUnitId(funds.currencyId), holderRef: holders.payerActorId,
      });
      const shortfall = parseInteger(funds.minorUnits, 'fondi') - parseInteger(availability.available, 'cassa libera');
      if (shortfall > 0n) missing.push(`fondi (mancano ${shortfall} unità minime ${funds.currencyId})`);
    }
    return { workId: work.id, name: work.name, missing };
  });
}

/**
 * L'agenda completa, dal vero stato della partita.
 *
 * Restituisce `null` quando il binding del catalogo manca: senza catalogo non si
 * sa cosa si può costruire né quanto costa, e un'agenda senza quelle voci
 * sarebbe una proposta a metà spacciata per completa.
 */
export function readGovernmentAgenda(input: {
  gameId: string;
  branchId: string | null;
  playerPolityId: string;
  government: ReturnType<typeof governmentSnapshot>;
  /** Canonical snapshot, supplied server-side; history alone cannot seed present assets. */
  snapshot?: VerifiedWorldSnapshot;
  /**
   * Conto nazionale di compatibilità, usato solo senza snapshot verificato
   * nello scope corrente. L’assenza di un conto non cancella fatti operativi
   * verificati; le cifre di supporto ignote non vengono inventate.
   */
  account?: {
    monthlyBalance?: unknown;
    nominalGdpUsdBillions?: unknown;
    debtServicePct?: unknown;
    debtRatioPct?: unknown;
    debtBurdenPct?: unknown;
    defenceBurdenPct?: unknown;
    forces?: unknown;
    mobilized?: unknown;
    // WS-GOVOFFICE-05 — le grandezze che alimentano il peso delle due sedie
    // nuove. Sono già nel `NationalAccount`; qui si limitano a essere dichiarate.
    universities?: unknown;
    population?: unknown;
    stability?: unknown;
    socialTension?: unknown;
  } | null;
}): GovernmentAgenda {
  const catalog = (() => {
    const row = db.prepare('SELECT template_id FROM worlds WHERE id = (SELECT world_id FROM games WHERE id = ?)')
      .get(input.gameId) as { template_id?: string } | undefined;
    const templateId = row?.template_id;
    if (!templateId) return null;
    return loadSimulationCatalog(scenarioDirectoryForGame(input.gameId)).catalog;
  })();

  const factions: AgendaFaction[] = input.government.factions.map(faction => ({
    id: faction.id,
    name: faction.name,
    powerPct: faction.powerPct,
    satisfaction: faction.satisfaction,
    stance: faction.stance,
    demandTitle: faction.demand.title,
    demandDetail: faction.demand.detail,
    urgency: faction.demand.urgency,
  }));

  const reading: AgendaReadingInput = {
    gameId: input.gameId,
    branchId: input.branchId,
    playerPolityId: input.playerPolityId,
    government: input.government,
    catalog,
  };

  // Scope is mandatory: a snapshot from another branch/polity cannot supply
  // either current facts or comparison context. Never round before salience.
  const snapshot = input.snapshot;
  const canonical = snapshot && snapshot.gameId === input.gameId && snapshot.branchId === input.branchId
    && snapshot.polityId === input.playerPolityId ? governmentSalienceInput(snapshot) : undefined;
  const finite = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const account = input.account;
  const gdp = finite(account?.nominalGdpUsdBillions);
  const balance = finite(account?.monthlyBalance);
  const cashFlow = canonical ? canonical.cashFlow
    : balance !== undefined && gdp !== undefined && gdp > 0 ? {
      balancePct: balance / gdp * 100, balance: String(balance), unit: 'mld', revenuePct: NaN,
    } : undefined;
  const debt = canonical ? canonical.debt : {
    ratioPct: finite(account?.debtRatioPct) ?? finite(account?.debtBurdenPct) ?? input.government.debt.ratioPct,
    servicePct: finite(account?.debtServicePct) ?? input.government.debt.servicePct,
  };
  const defence = canonical ? canonical.defence : account ? {
    burdenPct: finite(account.defenceBurdenPct) ?? NaN, forces: finite(account.forces) ?? NaN,
    mobilized: finite(account.mobilized) ?? NaN, factionSatisfaction: null,
  } : undefined;
  // Known social stress is sufficient. Sector shares only support the voice;
  // missing shares stay unknown, while a known zero remains an honest estimate.
  const socialTension = finite(account?.socialTension);
  const stability = finite(account?.stability);
  const education = canonical ? canonical.education : socialTension !== undefined ? {
    universities: finite(account?.universities), socialTension,
  } : undefined;
  const health = canonical ? canonical.health : stability !== undefined ? {
    population: finite(account?.population), stability,
  } : undefined;

  // La fazione che incarna i militari, per la nota della Guerra. Si cerca per
  // nome: la fotografia non pubblica un ruolo, solo l'identità della fazione.
  const military = input.government.factions.find(faction => /militar|forze armate|esercito|comandi/i.test(faction.name));

  return buildAgenda({
    salience: canonical?.salience,
    deficits: blockedDeficits(reading),
    factions,
    budget: canonical?.budget ?? {
      balance: String(input.government.budget.balance),
      unit: 'mld',
      effectiveTaxRatePct: input.government.budget.effectiveTaxRatePct,
    },
    debt,
    reserves: [],
    buildable: buildableWorks(reading),
    currencyId: catalog?.manifest.currency.id ?? '',
    cashFlow,
    ...(defence ? { defence: { ...defence, factionSatisfaction: finite(military?.satisfaction) ?? null } } : {}),
    ...(education ? { education: { ...education, burdenPct: finite(input.government.budget?.educationBurdenPct) } } : {}),
    ...(health ? { health: { ...health, socialBurdenPct: finite(input.government.budget?.socialBurdenPct) } } : {}),
  });
}

export { getReservationAvailability };

/**
 * P02 — La seduta del gabinetto, dal vero stato della partita.
 *
 * L'agenda è i fatti; la seduta è chi li porta in consiglio. Il gabinetto non
 * aggiunge numeri: distribuisce per competenza le voci dell'agenda, e le sedie
 * senza voci **tacciono**. Leggere la seduta non muta nulla.
 */
export function readCabinetSession(input: {
  gameId: string;
  branchId: string | null;
  playerPolityId: string;
  government: ReturnType<typeof governmentSnapshot>;
  /** P04 — il conto nazionale, per le sedie che riferiscono la condizione. */
  account?: Parameters<typeof readGovernmentAgenda>[0]['account'];
  snapshot?: VerifiedWorldSnapshot;
}): CabinetSession {
  const agenda = readGovernmentAgenda(input);
  const session = composeCabinet(agenda);

  // P03 — La dichiarazione d'opera, risolta dal SERVER per ogni voce che
  // riguarda una costruzione. Serve perché l'ordine nato da quella voce porti
  // ciò che il motore pretende (`workId` e detentori): senza, la bozza è prosa
  // e il motore non ne ricava un cantiere — misurato: l'ordine del Governo non
  // passava i requisiti. I detentori li risolve il motore, non il client.
  if (!input.branchId) return session;
  const catalog = (() => {
    const row = db.prepare('SELECT template_id FROM worlds WHERE id = (SELECT world_id FROM games WHERE id = ?)')
      .get(input.gameId) as { template_id?: string } | undefined;
    return row?.template_id
      ? loadSimulationCatalog(scenarioDirectoryForGame(input.gameId)).catalog
      : null;
  })();
  if (!catalog) return session;

  const addresses = session.addresses.map(address => ({
    ...address,
    items: address.items.map(item => {
      if (!item.work) return item;
      const work = catalog.works?.find(candidate => candidate.id === item.work!.workId);
      if (!work) return item;
      const holders = resolveWorkHolders(catalog, input.branchId, input.playerPolityId, work);
      return {
        ...item,
        declaration: {
          workId: work.id,
          payerActorId: holders.payerActorId,
          // `null` quando nessun attore della nazione copre la distinta: una
          // dichiarazione senza detentore non è registrabile, e il client lo
          // riceve come assenza, non come stringa vuota.
          materialActorId: holders.materialActorId,
          funded: holders.materialActorId !== null,
          ...(holders.missingMaterials.length > 0 ? { missingMaterials: holders.missingMaterials } : {}),
        },
      };
    }),
  }));

  return { ...session, addresses };
}

export type { CabinetSession };
