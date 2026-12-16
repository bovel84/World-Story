/**
 * World Story — MilitaryService
 * =============================
 * Arsenale e produzione militare, estratti da `game-session.ts` (Fase 1).
 *
 * Il servizio **possiede le proprie cache** (`arsenals`, `productionOrders`,
 * `productionLoaded`), che prima vivevano in `GameSession` ma erano usate solo
 * dal gruppo militare. Tutto ciò che appartiene ad altri domini (conti nazionali,
 * scorte materiali, data/turno, modalità strict) arriva da un `MilitaryContext`
 * esplicito: nessun import circolare, nessuna logica duplicata.
 *
 * Determinismo: seed di produzione `${orderId}:${data del periodo}` (OP-OBJECTS
 * SEED-DETERMINISM). La data simulata è la coordinata del tiro, non il turno né
 * il numero di chiamate: un salto lungo e i suoi periodi brevi tirano gli stessi
 * dadi.
 */

import { shortId } from '../utils/short-id';
import { militaryPersistenceRepository, arsenalRepository, productionRepository, operationalObjectRepository } from '../repositories';
import { countryInitialProfiles } from '../repositories/country-initial-profile.repository';
import { creditHeadroom, creditLimit, debtOf, financePurchase, movementCost, payMovement, type ResourceStock } from '../core/simulation/MaterialEconomy';
import { advanceOrder, productionRate, productionRollSeed, type ProductionContext, type ProductionOrder } from '../core/simulation/MilitaryProduction';
import {
  arsenalCombatFactor, arsenalQualityIndex, arsenalStrength, combatAttrition, describeArsenal, describeEndowment,
  DOMAIN_INFO, equipmentById, equipmentStrength, EQUIPMENT_CATALOG, EQUIPMENT_CREW, naturalResourcesFor,
  procurementOption, type NationCapacity,
} from '../core/simulation/MilitaryIndustry';
import { addDays } from '../core/simulation/calendar';
import { planOrganization, type OrganizationOp } from '../core/simulation/ForceOrganization';
import type { ForceIntent, ForceOperation, ForceOrderPreview, ForceOrderRow } from '../core/simulation/ForceCommands';
import { displayPlaceName } from '../core/simulation/DisplayAliases';
import { movementDuration } from '../core/simulation/MilitaryMovement';
import type { WorldStateRegion, WorldStateOptions } from '../core/simulation/WorldStateEngine';
import {
  arsenalSeedUnits, equipmentCoverage, epochForDate, establishmentFor, individualWeaponShareFor,
  militaryManpower, militaryReadiness, readinessStatusFor, MILITARY_EPOCH_LABEL,
  type MilitaryEpoch, type ReadinessInput, type MilitaryReadiness, type ReadinessTone,
} from '../core/simulation/MilitaryDoctrine';
import {
  industrialCapacityOf, type IndustrialCapacity,
  type IndustrialMaintenanceInput, type IndustrialProjectInput,
} from '../core/simulation/IndustrialCapacity';
import {
  formationImpact, operatingPicture,
  type FormationImpact, type OperationalInput, type OperationalRegion, type OperatingObject, type OperatingPicture,
} from '../core/simulation/OperationalObjects';
import {
  aggregateArmyFromUnits,
  aggregateObjects, equipmentQuantity, equipmentTotals, isKnownEquipment,
  monthlyNeedsPerFormation, personnelOverlay, persistentObjects,
  rifleEquipmentId, rifleRequirement, transferCrewToShip, transferEquipment, transferMenToArmy,
  unitIdFor, unitNameFor, unitNumberOf, unitReadiness, unitStatusFromCoverage,
  unitEstablishmentPersonnel, unitRifleRequirement, releaseReadinessAnchor, settleReadinessAnchor,
  bootstrapEquipmentBlock, bootstrapEquipmentGroup,
  UNIT_ORDER_DEFAULT,
  type ArmyOperationalState, type MilitaryPersonnelState, type MilitaryUnitState,
  type WarFrontState,
} from '../core/simulation/OperationalState';
import type { OperationalStateStore } from './OperationalStateStore';
import { friendlyRegionPath, regionHops } from '../utils/region-path';
import { splitMaterialPeriod } from './NationStateService';
import { materialBalance } from './materialBalance';
import { effectiveMaterialNeeds, materialNeeds } from '../core/simulation/MaterialEconomy';
import type { NationalAccount } from '../core/simulation/WorldStateEngine';

/**
 * Tetto di sanità su una singola richiesta di costruzione/acquisto. Non è un
 * limite economico (quello lo fa cassa + credito): con le armi individuali
 * contate una per una, un riarmo completo supera il vecchio tetto di 1000.
 */
export const MAX_PROCUREMENT_QUANTITY = 200_000;

const nonNegative = (value: unknown): number => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};
const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Aria/droni e missili strategici: non sono dotazione organica di un reparto di terra. */
const isAirOrStrategicEquipment = (equipmentId: string): boolean => {
  const group = bootstrapEquipmentGroup(equipmentId);
  return group === 'airSupport' || group === 'missiles';
};

/**
 * Registro dei bollettini di produzione di **un salto di tempo**: le voci già
 * pubblicate non si ripetono e lo stato di lavorazione di ogni ordine è quello
 * lasciato dal periodo precedente. Condiviso da tutti i periodi materiali dello
 * stesso salto (OP-OBJECTS TIME-STEP: un anno fermo è **una** riga, non dodici).
 */
export interface ProductionNotices {
  seen: Set<string>;
  state: Map<string, string>;
}

/** Registro vuoto: una chiamata isolata non ha memoria dei periodi precedenti. */
export function createProductionNotices(): ProductionNotices {
  return { seen: new Set<string>(), state: new Map<string, string>() };
}

/**
 * Esito (o anteprima) di un'azione su un **reparto**: gli stessi numeri del
 * motore, in tabella PRIMA → DOPO, come l'anteprima di formazione. `blocked`
 * arriva dalle regole del motore (riserva, deposito, destinazione), mai dalla UI.
 */
export interface UnitActionImpact {
  applied: boolean;
  action: 'reinforce' | 'reequip' | 'transfer' | 'reassign' | 'reconstitute';
  unitId: string;
  unitName: string;
  armyId: string;
  armyName: string | null;
  blocked: boolean;
  blockedReason: string | null;
  rows: Array<{ label: string; before: number; after: number; unit: 'numero' | 'pct' | 'mld' | 'per_mese' | 'mesi'; tone: ReadinessTone }>;
  unit: MilitaryUnitState;
  regionName?: string | null;
  stock?: { food: number; fuel: number; money: number };
  /** P6 — dettaglio leggibile dell'ordine di trasferimento (anche in dry-run). */
  movement?: {
    path: string[];
    pathNames: string[];
    hops: number;
    daysPerHop: number;
    totalDays: number;
    estimatedArrivalDate: string;
  };
  note: string;
  why: string;
}

/** P1 Forze — esito dell’organizzazione libera (uomini, armi, reparti). */
export interface OrganizationImpact {
  applied: boolean;
  blocked: boolean;
  blockedReason: string | null;
  rows: UnitActionImpact['rows'];
  note: string;
  why: string;
  createdUnitId: string | null;
  removedUnitIds: string[];
  unit?: MilitaryUnitState | null;
  /** Costo e durata del motore: 0 e immediati per l'organizzazione. */
  costMld: number;
  timeDays: number;
  timing: string;
}

/** Dipendenze fornite da GameSession: stato che NON appartiene al dominio militare. */
export interface MilitaryContext {
  readonly gameId: string;
  currentTurn(): number;
  currentDate(): string;
  playerPolityId(): string;
  isStrictGame(): boolean;
  /** Conti nazionali con overlay dei modificatori (motore). */
  accounts(): Record<string, NationalAccount>;
  /** Conti iniziali della partita (per il seed dell'arsenale). */
  initialAccounts(): Record<string, NationalAccount>;
  resourceStock(polityId: string): ResourceStock;
  saveResourceStock(polityId: string, stock: ResourceStock): void;
  /** Cache-only: lo stock è già stato scritto dalla transazione militare. */
  adoptResourceStock(polityId: string, stock: ResourceStock): void;
  invalidateResourceStock(polityId: string): void;
  /** Data d'inizio dello scenario: fissa l'epoca militare della partita. */
  worldStartDate?(): string;
  worldStateOptions?(): WorldStateOptions;
  /** Progetti in corso del motore (per la capacità industriale). */
  ongoingProcesses?(): IndustrialProjectInput[];
  /** Termini di manutenzione degli impianti posseduti (per la capacità industriale). */
  maintenanceObligations?(): IndustrialMaintenanceInput[];
  /** Regioni della polity giocante (province, oggetti, costa): oggetti concreti. */
  playerRegions?(): OperationalRegion[];
  /**
   * Aggiunge un oggetto `army` al mondo e lo persiste. Ritorna dove è finito;
   * `null` se il mondo non è disponibile (partite non avviate nei test).
   */
  addArmyObject?(input: { armyId?: string | null; name: string; formations: number }):
    { regionId: string; regionName: string; name: string; armyId?: string | null } | null;
  /**
   * OP-OBJECTS PERSISTENT: stato proprio degli oggetti (impianti, navi, flotte,
   * cantieri, equipaggi; le armate vivono sugli oggetti della mappa). Il seed
   * lazy è dentro lo store: qui si legge solo lo stato corrente.
   */
  operationalObjects?(): OperationalStateStore;
  /**
   * MILITARY-UNITS PR2: fronti di guerra. Il fronte **deriva** le sue unità dal
   * loro `frontId`: la scheda del reparto mostra fronte e ordine, non un secondo
   * elenco di appartenenza.
   */
  warFronts?(): WarFrontState[];
  /** Province del mondo (nome leggibile) per il teatro dei fronti. */
  worldRegions?(): Array<{ id: string; name: string }>;
}

/**
 * Nota di costo dell'organizzazione: dice cosa fa davvero l'operazione (la
 * fusione non tocca riserva né deposito) e che è gratuita e immediata.
 */
function organizationCostNote(ops: OrganizationOp[]): string {
  const kinds = new Set(ops.map(op => op.op));
  const zero = 'Costo 0 · Effetto immediato all’esecuzione dell’atto.';
  if (kinds.has('mergeMany') || kinds.has('merge')) return `La fusione riorganizza i reparti esistenti: nessuna spesa, nessun nuovo arruolamento. ${zero}`;
  if (kinds.has('dissolve')) return `Lo scioglimento riporta uomini in riserva e pezzi in deposito: nessuna spesa. ${zero}`;
  if (kinds.has('split')) return `La divisione sposta uomini e pezzi dal reparto di partenza: nessuna spesa. ${zero}`;
  if (kinds.has('create')) return `Si spostano uomini dalla riserva e pezzi dal deposito, nulla si compra. ${zero}`;
  if (kinds.has('reallocate')) return `Si spostano uomini e pezzi tra reparti esistenti: nessuna spesa. ${zero}`;
  if (kinds.has('rename') || kinds.has('establishment')) return `Cambia solo l’anagrafica del reparto: nessuna spesa. ${zero}`;
  return `Nessuna spesa. ${zero}`;
}

/**
 * Nome da divisione per un reparto che supera la formazione d'epoca:
 * «5ª Brigata di fanteria» → «5ª Divisione di fanteria»; «1ª Brigata corazzata»
 * → «1ª Divisione corazzata»; un nome senza tipo resta com'è con «Divisione».
 */
export function divisionNameFor(name: string): string {
  const clean = String(name || '').trim();
  if (/\bdivisione\b/i.test(clean)) return clean;
  const swapped = clean.replace(/\b(brigata|reggimento|battaglione|gruppo)\b/i, match => {
    const lower = match.toLowerCase();
    return lower === 'brigata' ? 'Divisione' : lower === 'reggimento' ? 'Divisione' : lower === 'battaglione' ? 'Divisione' : 'Divisione';
  });
  if (swapped !== clean) return swapped;
  return /\d/.test(clean) ? clean.replace(/^(\S+)\s+/, '$1 Divisione ') : `Divisione ${clean}`;
}

/**
 * Il costo scritto nell'atto firmato vale solo se coincide con quello del
 * motore entro l'arrotondamento: un testo modificato a mano non abbassa il conto.
 */
function declaredCostOk(declared: number | undefined, computed: number): boolean {
  if (declared === undefined || !Number.isFinite(declared) || declared < 0) return false;
  return Math.abs(declared - computed) <= Math.max(0.002, computed * 0.01);
}

export class MilitaryService {
  /** Arsenale militare per polity (quantità per voce di catalogo). */
  private readonly arsenals = new Map<string, Record<string, number>>();
  /** Ordini di produzione con percentuale di completamento (giocatore). */
  private readonly productionOrders = new Map<string, ProductionOrder>();
  private productionLoaded = false;

  constructor(private readonly ctx: MilitaryContext) {}

  /**
   * Epoca militare della partita: dalla **data d'inizio dello scenario**, non
   * dalla data corrente — la dottrina di una nazione non si riscrive in un anno.
   */
  epoch(): MilitaryEpoch {
    // Un `worldStartDate` vuoto (save legacy o sessione prima del load) non deve
    // far scivolare l'epoca sul default `guerra_fredda`: si usa la data corrente.
    return epochForDate(this.ctx.worldStartDate?.() || this.ctx.currentDate());
  }

  /** Quadro industriale della nazione: ordini aperti + progetti + manutenzione. */
  industrialCapacity(polityId: string, known?: NationCapacity): IndustrialCapacity {
    const capacity = known ?? this.nationCapacity(polityId);
    // OP-OBJECTS PERSISTENT: se gli impianti reali esistono, la capacità è la
    // **loro** somma; `factories/ports/universities` restano fallback legacy.
    const store = this.operational();
    let facilities: Array<{ id: string; kind: string; capacity: number }> | undefined;
    if (store) {
      try {
        facilities = store.facilities().map(facility => ({
          id: facility.id, kind: facility.kind, capacity: facility.capacity,
        }));
      } catch (error) {
        console.warn('[MilitaryService] Impianti persistenti non disponibili:', error);
      }
    }
    return industrialCapacityOf({
      factories: capacity.factories,
      ports: capacity.ports,
      universities: capacity.universities,
      facilities,
      orders: this.playerProductionOrders(),
      projects: this.ctx.ongoingProcesses?.() || [],
      maintenance: this.ctx.maintenanceObligations?.() || [],
    });
  }

  /** Arsenale noto in cache senza seed né scritture (per i read model). */
  peekArsenal(polityId: string): Record<string, number> | undefined {
    return this.arsenals.get(polityId);
  }

  // ── OP-OBJECTS PERSISTENT: deposito, totale nazionale, uomini reali ────────

  /**
   * Fabbisogno materiale **efficace**: con gli oggetti persistenti il militare
   * arriva dalle armate e dalle navi reali (una sola contabilità); senza, resta
   * quello derivato dai reparti. Prontezza e autonomia leggono gli stessi numeri
   * del tick.
   */
  private effectiveNeeds(account?: NationalAccount) {
    const store = this.operational();
    if (!store) return materialNeeds(account);
    try {
      const overlay = store.materialFlow();
      return overlay ? effectiveMaterialNeeds(account, overlay) : materialNeeds(account);
    } catch {
      return materialNeeds(account);
    }
  }

  /** Store dello stato proprio degli oggetti, se la sessione lo fornisce. */
  private operational(): OperationalStateStore | null {
    try {
      return this.ctx.operationalObjects?.() ?? null;
    } catch (error) {
      console.warn('[MilitaryService] Stato degli oggetti non disponibile:', error);
      return null;
    }
  }

  /**
   * Store per il **piano di terra**, dove l'assenza e il guasto sono fatti
   * diversi: nessuno store è il percorso legacy (non c'è una partita
   * persistente da leggere); uno store che **fallisce** non è legacy e non si
   * ripiega su un piano che arma la terra con l'aviazione.
   */
  private operationalForPlan(): OperationalStateStore | null {
    try {
      return this.ctx.operationalObjects?.() ?? null;
    } catch (error) {
      console.warn('[MilitaryService] Stato degli oggetti non disponibile:', error);
      throw new Error('formation_blocked: lo stato delle forze non è leggibile adesso — non posso preparare il piano di terra. Riprova.');
    }
  }

  /**
   * Il piano di terra «solo terra» dipende dal **marcatore persistito**: se non
   * è leggibile non si indovina «legacy» (che riporterebbe l'aviazione nei
   * reparti). L'errore ha un codice pubblico che rotta e UI sanno mostrare.
   */
  private landOnlyForPlan(store: OperationalStateStore | null): boolean {
    if (!store) return false;
    try {
      return store.usesPlayerForcesBootstrap();
    } catch (error) {
      console.warn('[MilitaryService] Marcatore del bootstrap non leggibile:', error);
      throw new Error('formation_blocked: lo stato delle forze non è leggibile adesso — non posso escludere aria, missili e naviglio dal piano di terra. Riprova.');
    }
  }

  /** Fabbisogni mensili di un'armata: dal fabbisogno unitario del motore. */
  private needsForArmy(epoch: MilitaryEpoch, formations: number): { fuel: number; weapons: number; food: number } {
    const per = monthlyNeedsPerFormation(epoch);
    const units = Math.max(0, Math.round(nonNegative(formations)));
    return {
      fuel: round3(per.fuel * units),
      weapons: round3(per.weapons * units),
      food: round3(per.food * units),
    };
  }

  /** **Deposito**: pezzi in magazzino e non assegnati a un oggetto. */
  depotUnits(polityId: string): Record<string, number> {
    return this.arsenalUnits(polityId);
  }

  /**
   * **Totale nazionale** = deposito + equipaggiamento assegnato agli oggetti.
   * È questo che alimenta copertura, qualità e forza: quando un pezzo passa dal
   * deposito a un'armata il totale non cambia, cambia solo chi lo possiede.
   */
  nationalUnits(polityId: string): Record<string, number> {
    const store = this.operational();
    if (!store) return this.depotUnits(polityId);
    try {
      // Lazy ship materialization can debit the depot: read it AFTER the store.
      // Il giocatore ha armate e scafi suoi; per le altre polity (NPC) i pezzi
      // assegnati sono quelli dei loro reparti. In nessun caso si legge il solo
      // deposito: un paese con i mezzi in mano ai soldati non è disarmato.
      const isPlayer = String(polityId) === String(this.ctx.playerPolityId());
      // I reparti **distrutti** non sono più arsenale: l'equipaggiamento perduto
      // con la formazione non torna nel totale nazionale (stessa regola del
      // percorso del giocatore, dove l'aggregato conta solo i reparti attivi).
      const assigned = isPlayer
        ? store.assignedEquipment()
        : store.persistedUnits()
          .filter(unit => String(unit.polityId) === String(polityId) && unit.status !== 'destroyed')
          .reduce((bag, unit) => equipmentTotals(bag, unit.equipment || {}), {} as Record<string, number>);
      return equipmentTotals(this.depotUnits(polityId), assigned);
    } catch (error) {
      console.warn('[MilitaryService] Equipaggiamento assegnato non disponibile:', error);
      return this.depotUnits(polityId);
    }
  }

  /**
   * Manpower del motore con l'overlay dello **stock** di uomini: la dottrina dà
   * il bacino e il tetto, lo stato di partita dice chi è sotto le armi davvero.
   * Senza stato persistente resta la dottrina (partita legacy).
   */
  private manpowerOf(polityId: string, epoch: MilitaryEpoch): {
    doctrine: ReturnType<typeof militaryManpower>;
    manpower: ReturnType<typeof militaryManpower>;
    personnel: MilitaryPersonnelState | null;
  } {
    const account = this.ctx.accounts()[polityId];
    const initialMilitary = countryInitialProfiles.get(this.ctx.gameId, polityId)?.military;
    const store = this.operational();
    // Materialize once before reading counts: live personnel/units, including a
    // deliberately empty army, outrank the immutable country bootstrap profile.
    let personnel: MilitaryPersonnelState | null = null;
    try {
      personnel = store?.personnelForPolity(polityId) ?? null;
    } catch (error) {
      console.warn('[MilitaryService] Personale persistente non disponibile:', error);
    }
    const liveUnits = store?.persistedUnits().filter(unit => String(unit.polityId) === String(polityId));
    const isPlayer = String(polityId) === String(this.ctx.playerPolityId());
    const formations = (personnel && isPlayer) || liveUnits?.length
      ? (liveUnits ?? []).filter(unit => unit.status !== 'destroyed').length
      : account?.forces ?? 0;
    const doctrine = militaryManpower({
      population: Number(account?.population || 0),
      formations: Number(formations),
      mobilizedFormations: Number(account?.mobilized || 0),
      epoch,
    });
    if (!store) return { doctrine, manpower: doctrine, personnel: null };
    try {
      const manpower = personnel ? personnelOverlay(personnel, doctrine) : doctrine;
      // Formation size is structural, unlike the initial-date readiness override.
      // Counts and actual personnel still come exclusively from live state.
      if (initialMilitary && nonNegative(initialMilitary.averageFormationSize) > 0) {
        manpower.menPerFormation = Math.max(1, Math.round(initialMilitary.averageFormationSize));
      }
      return { doctrine, manpower, personnel };
    } catch (error) {
      console.warn('[MilitaryService] Personale persistente non disponibile:', error);
      return { doctrine, manpower: doctrine, personnel: null };
    }
  }

  /** Shared initial-date read model; reload/rewind cannot lose a RAM marker. */
  private readinessOf(polityId: string, input: ReadinessInput): MilitaryReadiness {
    const live = militaryReadiness(input);
    const profile = countryInitialProfiles.get(this.ctx.gameId, polityId);
    if (!profile || this.ctx.currentDate() !== profile.startDate) return live;
    const store = this.operational();
    // La stima del profilo è solo un ripiego storico: vale finché non esiste
    // una misura operativa affidabile. Appena dei reparti persistiti (con
    // uomini) esistono, la misura reale vince e il profilo resta baseline nel
    // Dossier (`military.initialReadinessPct`), non sostituisce lo stato.
    if (!store || !store.initialReadinessUnchanged()) return live;
    if (store.persistedUnits().some(unit => String(unit.polityId) === String(polityId)
      && unit.status !== 'destroyed' && Number(unit.personnel) > 0)) return live;
    const pct = (value: number) => Math.max(0, Math.min(100, Math.round(nonNegative(value))));
    const readinessPct = pct(profile.military.readinessPct);
    return {
      readinessPct,
      status: readinessStatusFor(readinessPct),
      drivers: [
        { tone: 'neutral', label: 'Prontezza iniziale del paese', detail: `Profilo alla data ${profile.startDate}; dopo l'avvio contano scorte e reparti reali.` },
        ...([
          ['Addestramento', profile.military.trainingPct],
          ['Qualità', profile.military.qualityPct],
          ['Logistica', profile.military.logisticsPct],
        ] as const).map(([label, value]) => ({
          tone: pct(value) >= 80 ? 'positive' as const : pct(value) >= 50 ? 'warning' as const : 'critical' as const,
          label: `${label} iniziale ${pct(value)}%`,
        })),
      ],
    };
  }

  /**
   * Quadro operativo: oggetti concreti (armate, impianti, cantieri, navi) e
   * catene produttive. Tutto derivato dai fatti del motore, nessuno stato nuovo.
   */
  getOperatingPicture(): OperatingPicture {
    const polityId = this.ctx.playerPolityId();
    const capacity = this.nationCapacity(polityId);
    // Copertura, qualità e forza si misurano sul **totale nazionale** (deposito +
    // assegnato): l'aggregato non cambia quando un pezzo viene assegnato.
    const units = this.nationalUnits(polityId);
    const account = this.ctx.accounts()[polityId];
    const stock = this.ctx.resourceStock(polityId);
    const needs = this.effectiveNeeds(account);
    const epoch = this.epoch();
    const { manpower, personnel } = this.manpowerOf(polityId, epoch);
    const coverage = equipmentCoverage({ units, manpower, epoch, ports: account?.ports });
    const industrial = this.industrialCapacity(polityId, capacity);
    const qualityIndex = arsenalQualityIndex(units);
    const readiness = this.readinessOf(polityId, {
      coverage,
      fuel: { stock: stock.fuel, need: needs.fuel },
      weapons: { stock: stock.weapons, need: needs.weapons },
      qualityIndex,
      manpower,
    });
    let balance: OperationalInput['balance'] = [];
    try {
      balance = materialBalance(stock, account, capacity.endowment);
    } catch (error) {
      console.warn('[MilitaryService] Bilancio materiale non disponibile per gli oggetti:', error);
    }
    // Attribuzioni dichiarate dei costi: la spesa militare mensile del motore e
    // il resto delle spese civili. Servono solo a ripartire per oggetto una voce
    // che il motore pubblica a livello nazionale.
    const militaryMonthlyMld = nonNegative(account?.nominalGdpUsdBillions) * nonNegative(account?.defenceBurdenPct) / 100 / 12;
    const civilMonthlyMld = Math.max(0, nonNegative(account?.monthlyExpenses) - militaryMonthlyMld);
    const orders = this.playerProductionOrders();
    // Oggetti reali dallo stato persistente (seed lazy compreso): le schede di
    // armate, impianti, navi, flotte e cantieri sono le loro, non quote
    // dell'aggregato. Senza store resta il percorso derivato del motore.
    const store = this.operational();
    let persistent: OperatingObject[] | undefined;
    let activity: number | undefined;
    if (store) {
      try {
        const snapshot = store.snapshot();
        const individual = coverage.find(row => row.category === 'individualWeapons');
        activity = industrial.blocked ? 0 : industrial.overflowFactor;
        // Lo **stesso** pass di allocazione del tick: la scheda mostra la
        // simulazione che modifica davvero lo stato del turno.
        const allocation = store.allocation();
        persistent = persistentObjects({
          polityId,
          date: this.ctx.currentDate(),
          epoch,
          armies: snapshot.armies,
          // P4 — il quadro operativo vede **tutte** le unità (il fronte deve
          // mostrare entrambe le parti). Il filtro per polity è sulle **schede
          // reparto**: quelle del giocatore sono le sue, le altre vivono nel
          // read model del fronte.
          units: snapshot.units,
          // MILITARY-UNITS PR2: i fronti sono oggetti del quadro; le loro unità
          // arrivano dal `frontId` dei reparti (una sola fonte).
          fronts: this.ctx.warFronts?.() ?? snapshot.fronts,
          facilities: snapshot.facilities,
          ships: snapshot.ships,
          fleets: snapshot.fleets,
          constructions: snapshot.constructions,
          personnel: personnel ?? snapshot.personnel,
          ordersById: Object.fromEntries(orders.map(order => [order.id, order])),
          readinessPct: readiness.readinessPct,
          individualCoveragePct: individual ? individual.coveragePct : 0,
          activity,
          blocked: industrial.blocked,
          stock: stock as unknown as Record<string, number>,
          endowment: capacity.endowment as unknown as Record<string, number>,
          civilMonthlyMld,
          militaryMonthlyMld,
          fuelMonths: needs.fuel > 0 ? stock.fuel / needs.fuel : null,
          // Chi decide se un'azione del reparto è eseguibile: riserva e deposito.
          availableReserve: manpower.availableReserve,
          depotUnits: this.depotUnits(polityId),
          regions: this.ctx.worldRegions?.() ?? (this.ctx.playerRegions?.() || []).map(region => ({ id: region.id, name: region.name })),
          allocation,
        });
      } catch (error) {
        console.warn('[MilitaryService] Oggetti persistenti non disponibili:', error);
      }
    }
    return operatingPicture({
      polityId,
      epoch,
      date: this.ctx.currentDate(),
      account: account as never,
      manpower,
      coverage,
      readiness,
      units,
      qualityIndex,
      stock,
      needs,
      balance,
      capacity: industrial,
      orders,
      projects: this.ctx.ongoingProcesses?.() || [],
      maintenance: this.ctx.maintenanceObligations?.() || [],
      regions: this.ctx.playerRegions?.() || [],
      endowment: capacity.endowment,
      technologies: stock.technologies,
      persistentObjects: persistent,
      // P1 Forze (E1): senza lo stock persistente la riconciliazione resta
      // dichiaratamente legacy (niente equipaggi navali sommati al totale).
      personnel: personnel ?? null,
    });
  }

  /**
   * Anteprima di creazione di reparti: `PRIMA → DOPO` con i numeri del motore,
   * nessuna scrittura. È la risposta a «quanto costa e che conseguenza ha?».
   */
  formationPreview(input: { formations?: number; armyId?: string | null; name?: string } = {}) {
    const polityId = this.ctx.playerPolityId();
    const account = this.ctx.accounts()[polityId];
    // Lo stato delle forze si carica **prima** di ogni calcolo che dipende dal
    // marcatore: un guasto non deve produrre un piano legado plausibile.
    const store = this.operationalForPlan();
    const landOnly = this.landOnlyForPlan(store);
    const stock = this.ctx.resourceStock(polityId);
    const regions = this.worldRegions();
    const target = this.formationTarget(input.armyId, input.name, regions);
    const epoch = this.epoch();
    const depot = this.depotUnits(polityId);
    const national = this.nationalUnits(polityId);
    const { manpower, personnel } = this.manpowerOf(polityId, epoch);
    // Armi individuali già in mano all'armata che riceve i reparti: il PRIMA →
    // DOPO mostra dove finiscono i pezzi (deposito che cala, armata che cresce).
    let assignedRifles = 0;
    if (store) {
      try {
        const armies = store.armies();
        const armyTarget = target.armyId
          ? armies.find(army => String(army.objectId || army.id) === String(target.armyId))
          : armies.find(army => !army.objectId) ?? null;
        assignedRifles = Number(armyTarget?.equipment?.['fucili'] || 0);
      } catch (error) {
        console.warn('[MilitaryService] Equipaggiamento dell\'armata non disponibile:', error);
      }
    }
    const impact = formationImpact({
      epoch,
      account,
      // Copertura sul totale nazionale; disponibilità del piano sul deposito.
      units: national,
      depot,
      personnel: personnel ?? undefined,
      assignedRifles,
      stock,
      qualityIndex: arsenalQualityIndex(national),
      regions,
      options: this.worldStateOptions(),
      targetRegionId: target.regionId,
      armyName: target.armyName,
      armyId: target.armyId,
      formations: input.formations,
      // Solo la partita nata col nuovo bootstrap del player: aerei, missili
      // strategici, droni e naviglio restano nel loro deposito. Storico/strict/
      // vecchi salvataggi intatti (nessun marcatore).
      landOnly,
    });
    // Anteprima degli **uomini**: la riserva è uno stock, quindi il piano può
    // essere bloccato anche quando i fucili ci sono ma i richiamabili no.
    const menToTransfer = impact.plan.men;
    const reserveAvailable = manpower.availableReserve;
    const reservesShort = menToTransfer > reserveAvailable;
    const blockedReason = impact.plan.blocked
      ? impact.plan.blockedReason
      : reservesShort
        ? `Riserva insufficiente: servono ${menToTransfer.toLocaleString('it-IT')} uomini richiamabili, ne restano ${Math.max(0, Math.floor(reserveAvailable)).toLocaleString('it-IT')}.`
        : null;
    return {
      ...impact,
      target,
      plan: { ...impact.plan, blocked: Boolean(blockedReason), blockedReason },
      reserves: {
        required: menToTransfer,
        available: Math.max(0, Math.floor(reserveAvailable)),
        missing: Math.max(0, menToTransfer - reserveAvailable),
      },
    };
  }

  /**
   * Crea davvero i reparti, in **transazione atomica**: verifica uomini e
   * equipaggiamento, paga il materiale, trasferisce uomini dalla riserva e
   * pezzi dal deposito all'armata, aggiorna lo stato persistente. Il «dopo» è
   * del motore: manpower, fabbisogni, copertura e conti si muovono perché è
   * cambiato il fatto (i reparti e chi possiede i pezzi), non perché lo dica la UI.
   */
  raiseFormation(input: { formations?: number; armyId?: string | null; name?: string; regionId?: string } = {}) {
    const polityId = this.ctx.playerPolityId();
    const account = this.ctx.accounts()[polityId];
    const epoch = this.epoch();
    const formations = Math.max(1, Math.round(Number(input.formations) || 1));
    const preview = this.formationPreview({ ...input, formations });
    if (preview.plan.blocked) throw new Error(`formation_blocked: ${preview.plan.blockedReason}`);

    const store = this.operational();
    const depot = this.depotUnits(polityId);
    const { doctrine, personnel } = this.manpowerOf(polityId, epoch);

    // 1. Uomini: dalla **riserva disponibile** ai reparti. Mai a debito.
    const personnelAfter = personnel
      ? transferMenToArmy(personnel, preview.plan.men, doctrine)
      : null;
    if (personnel && !personnelAfter) {
      throw new Error(`formation_blocked: riserva insufficiente — servono ${preview.plan.men.toLocaleString('it-IT')} uomini richiamabili.`);
    }

    // 2. Equipaggiamento: dal **deposito** all'armata (stesso totale nazionale).
    const targetArmyId = input.armyId ?? null;
    const snapshot = store ? store.snapshot() : null;
    // Copy identity before placement: the store snapshot itself is mutable.
    const beforeUnitIds = new Set(snapshot?.units.map(unit => unit.id) || []);
    const before = snapshot?.armies.find(army => targetArmyId && String(army.objectId || army.id) === String(targetArmyId)) ?? null;
    const transfer = transferEquipment({
      depot,
      assigned: before?.equipment ?? {},
      items: preview.plan.items.map(item => ({ equipmentId: item.equipmentId, quantity: item.consumed })),
    });
    if (!transfer) throw new Error('formation_blocked: equipaggiamento non disponibile nel deposito.');

    // 3. Denaro: cassa e credito, la stessa finanza del commercio di armi.
    const spentMld = preview.plan.initialCostMln / 1000;
    const financing = financePurchase(this.ctx.resourceStock(polityId), account, spentMld);
    if (!financing.ok) throw new Error('credit_exhausted: cassa e credito insufficienti per formare il reparto');
    const stockAfter: ResourceStock = {
      ...this.ctx.resourceStock(polityId),
      money: round3(this.ctx.resourceStock(polityId).money - spentMld),
    };

    // 4. Scritture: prima lo stato persistente, poi il mondo (l'ordine è quello
    //    che rende il fallimento parziale impossibile: nessuno stato a metà).
    this.saveArsenal(polityId, transfer.depot);
    this.ctx.saveResourceStock(polityId, stockAfter);
    if (personnelAfter) store?.savePersonnel(personnelAfter);
    const placed = this.ctx.addArmyObject?.({
      armyId: input.armyId ?? null,
      name: preview.target.armyName,
      formations,
    }) ?? null;

    // 5. Il reparto **esiste davvero** (MILITARY-UNITS): l'armata non è più un
    //    aggregato con un livello, è la somma dei suoi reparti. Il mondo ha già
    //    dichiarato un reparto in più (il livello dell'armata): se la
    //    materializzazione lazy l'ha creato **vuoto** (`forming`) è quello che
    //    riceve uomini e pezzi; altrimenti il reparto nasce qui. La somma
    //    dell'armata (uomini, pezzi, fabbisogni, reparti) si **deriva**, non si
    //    dichiara: una sola fonte di verità.
    let createdUnit: MilitaryUnitState | null = null;
    if (store) {
      const after = store.snapshot();
      const locatedId = placed?.armyId ?? input.armyId ?? null;
      const garrisonId = after.armies.find(item => !item.objectId)?.id ?? null;
      const targetArmy = locatedId
        ? after.armies.find(army => String(army.objectId || army.id) === String(locatedId)) ?? null
        : after.armies.find(army => army.id === garrisonId) ?? null;
      if (targetArmy) {
        const existing = after.units.filter(unit => String(unit.armyId) === String(targetArmy.id));
        // Map insertion can lazily seed units before this commit. They are
        // representations of THIS recruitment, not additional soldiers.
        const newSeeds = existing.filter(unit => !beforeUnitIds.has(unit.id));
        const pending = newSeeds[0] ?? null;
        const index = pending
          ? unitNumberOf(pending)
          : existing.reduce((max, unit) => Math.max(max, unitNumberOf(unit)), 0) + 1;
        const moved: Record<string, number> = {};
        for (const item of preview.plan.items) {
          if (item.consumed > 0) moved[item.equipmentId] = Math.round(item.consumed);
        }
        const rifles = equipmentQuantity(moved, rifleEquipmentId());
        const status = unitStatusFromCoverage({ assigned: rifles, required: rifleRequirement(epoch, 1) });
        // The projection follows the region the unit actually occupies, not the
        // optional legacy placement: a unit with a region must be on the map.
        const deployedRegionId = placed?.regionId || targetArmy.regionId || '';
        createdUnit = {
          id: pending?.id ?? unitIdFor(targetArmy.id, index),
          // P4 — la nazionalità è esplicita: i reparti creati dal giocatore sono
          // suoi anche se la provincia cambia proprietario.
          polityId: String(polityId),
          armyId: targetArmy.id,
          name: pending?.name ?? unitNameFor(epoch, index),
          personnel: preview.plan.men,
          establishmentPersonnel: preview.plan.men,
          equipment: moved,
          monthlyNeeds: this.needsForArmy(epoch, 1),
          readiness: 0,
          status,
          regionId: deployedRegionId,
          ...(deployedRegionId ? { mapDeployment: { regionId: deployedRegionId } } : {}),
          regionName: placed?.regionName ?? targetArmy.regionName,
          updatedDate: this.ctx.currentDate(),
          legacyDerived: false,
          order: UNIT_ORDER_DEFAULT,
          frontId: null,
        };
        const template = createdUnit;
        const split = (total: number, i: number) => Math.floor(total / formations) + (i < total % formations ? 1 : 0);
        const recruited = Array.from({ length: formations }, (_, i): MilitaryUnitState => {
          const equipment = Object.fromEntries(Object.entries(moved).map(([id, total]) => [id, split(total, i)]));
          const unit: MilitaryUnitState = { ...template,
            id: newSeeds[i]?.id ?? unitIdFor(targetArmy.id, index + i),
            name: newSeeds[i]?.name ?? unitNameFor(epoch, index + i),
            personnel: split(preview.plan.men, i),
            establishmentPersonnel: split(preview.plan.men, i),
            equipment,
          };
          unit.status = unitStatusFromCoverage({ assigned: equipmentQuantity(equipment, rifleEquipmentId()), required: unitRifleRequirement(unit, epoch) });
          return { ...unit, readiness: unitReadiness({ unit, epoch, date: this.ctx.currentDate() }) };
        });
        createdUnit = recruited[0];
        // Prima lo stato dell'armata (che ora è reale), poi i reparti che ne
        // sono la somma: `saveUnits` riallinea l'aggregato nella stessa scrittura.
        store.saveArmies(after.armies.map(army => (army.id === targetArmy.id
          ? { ...army, status: 'operational' as const, legacyDerived: false }
          : army)));
        const replaced = new Set(newSeeds.slice(0, formations).map(unit => unit.id));
        store.saveUnits([...after.units.filter(unit => !replaced.has(unit.id)), ...recruited]);
      }
    }

    return {
      applied: true,
      formations,
      name: placed?.name || preview.target.armyName,
      // The response must describe the unit that was actually created.
      regionId: createdUnit?.regionId ?? placed?.regionId ?? preview.target.regionId,
      regionName: createdUnit?.regionName ?? placed?.regionName ?? '',
      spentMln: Math.round(preview.plan.initialCostMln * 100) / 100,
      financedMln: Math.round(financing.debtUsed * 1000),
      men: preview.plan.men,
      // Il reparto creato: la UI lo mostra senza inventare nulla.
      unit: createdUnit,
      equipment: transfer.assigned,
      impact: preview,
    };
  }

  // ── MILITARY-UNITS: azioni sui reparti (P5) ──────────────────────────────

  /**
   * Stato e prontezza di un reparto ricalcolati dai fatti del motore: la
   * copertura d'armi individuali decide fra `forming`, `operational` e
   * `degraded` (stesse soglie di `armyStatusFromCoverage`). Ritirata e
   * distruzione sono fatti del mondo e non si toccano qui.
   */
  private refreshUnit(unit: MilitaryUnitState, epoch: MilitaryEpoch): MilitaryUnitState {
    // Una lettura non materializza stato, ma ogni ricalcolo di prontezza è il
    // punto in cui un'ancora già converguta (≥ 24 mesi) si stacca dalla riga.
    const settled = settleReadinessAnchor(unit, this.ctx.currentDate());
    const required = unitRifleRequirement(settled, epoch);
    const assigned = equipmentQuantity(settled.equipment, rifleEquipmentId());
    const status: MilitaryUnitState['status'] = settled.status === 'destroyed' || settled.status === 'retreating'
      ? settled.status
      : unitStatusFromCoverage({ assigned, required });
    const next = { ...settled, status };
    return { ...next, readiness: unitReadiness({ unit: next, epoch, date: this.ctx.currentDate() }) };
  }

  /**
   * Quota della dotazione d'organico ricevuta con un movimento di pezzi, per
   * l'ancora di prontezza: pezzi ricevuti ÷ fabbisogno del reparto per quel
   * mezzo, tetto 1. Il fabbisogno d'organico è quello della dottrina d'epoca
   * (`bootstrapEquipmentBlock`, gli stessi blocchi del bootstrap); le armi
   * individuali usano la quota d'epoca degli uomini (`unitRifleRequirement`).
   * Un mezzo che l'epoca **non prevede** (nessun fabbisogno dichiarato) ha
   * quota 0, non 1: il suo arrivo non è una dotazione d'organico e non deve
   * rilasciare l'ancora iniziale del paese.
   */
  private equipmentShare(unit: MilitaryUnitState, epoch: MilitaryEpoch, equipmentId: string, received: number): number {
    if (nonNegative(received) <= 0) return 0;
    const requirement = equipmentId === rifleEquipmentId()
      ? unitRifleRequirement(unit, epoch)
      : (bootstrapEquipmentBlock(epoch, equipmentId) ?? 0);
    if (requirement <= 0) return 0;
    return Math.min(1, nonNegative(received) / requirement);
  }

  /** Reparti (unità) persistenti del paese: la granularità sotto le armate. */
  militaryUnits(): MilitaryUnitState[] {
    const store = this.operational();
    if (!store) return [];
    try {
      return store.units();
    } catch (error) {
      console.warn('[MilitaryService] Reparti non disponibili:', error);
      return [];
    }
  }

  /**
   * P1 Forze — **organizzazione libera**: nuova divisione, rinomina, dividi,
   * fondi, sciogli, riassegna uomini/armi fra reparti della stessa provincia,
   * organico autorizzato. Il piano è puro (`planOrganization`); qui si
   * verificano armata e provincia, si ricalcola la prontezza e si persiste in
   * **una** transazione (personale + reparti + deposito).
   */
  organizeForces(input: OrganizationOp & { dryRun?: boolean }): OrganizationImpact {
    const polityId = String(this.ctx.playerPolityId());
    const epoch = this.epoch();
    const store = this.operational();
    if (!store) throw new Error('unit_unknown: stato degli oggetti non disponibile');
    const snapshot = input.dryRun ? store.previewSnapshot() : store.snapshot();
    const { manpower, personnel } = this.manpowerOf(polityId, epoch);
    const depot = this.depotUnits(polityId);
    const mine = snapshot.units.filter(unit => String(unit.polityId) === polityId);
    const others = snapshot.units.filter(unit => String(unit.polityId) !== polityId);
    const sum = (bag: Record<string, number>) => Object.values(bag).reduce((total, value) => total + (Number(value) || 0), 0);
    const before = {
      active: Math.round(personnel?.activePersonnel ?? manpower.activePersonnel),
      reserve: manpower.availableReserve,
      depot: sum(depot),
      units: mine.length,
    };

    // La nuova divisione nasce in una provincia controllata dal giocatore e
    // dentro un'armata esistente: nessun reparto in territorio altrui.
    let shell: MilitaryUnitState | null = null;
    if (input.op === 'create') {
      // Solo territorio controllato dal paese: nessuna divisione inventata in
      // una provincia straniera (la mappa resta la fonte della sovranità).
      const region = (this.ctx.playerRegions?.() || []).find(item => String(item.id) === String(input.regionId));
      if (!region) throw new Error('unit_forbidden: la nuova divisione può nascere solo in una provincia controllata dal paese');
      const army = snapshot.armies.find(item => String(item.regionId || '') === String(input.regionId))
        || snapshot.armies[0] || null;
      if (!army) throw new Error('unit_invalid: nessuna armata disponibile per la nuova divisione');
      shell = {
        id: '', polityId, armyId: army.id, name: 'Nuova divisione', personnel: 0, establishmentPersonnel: 0,
        equipment: {}, monthlyNeeds: this.needsForArmy(epoch, 1), readiness: 0, status: 'forming',
        regionId: String(input.regionId), regionName: String(region.name || army.regionName || ''),
        updatedDate: this.ctx.currentDate(), legacyDerived: false, order: UNIT_ORDER_DEFAULT,
        frontId: null,
      };
    }

    const plan = planOrganization(
      { units: mine, depot, reserve: manpower.availableReserve },
      input,
      {
        date: this.ctx.currentDate(),
        newUnitId: () => `pax-org-${crypto.randomUUID()}`,
        shell: shell || {
          id: '', polityId, armyId: '', name: '', personnel: 0, equipment: {},
          monthlyNeeds: { fuel: 0, weapons: 0, food: 0 }, readiness: 0, status: 'forming',
          regionId: null, regionName: null, updatedDate: this.ctx.currentDate(),
          legacyDerived: false, order: UNIT_ORDER_DEFAULT, frontId: null,
        },
      },
    );

    const rows: UnitActionImpact['rows'] = [];
    const push = (label: string, beforeValue: number, afterValue: number, unitOf: UnitActionImpact['rows'][number]['unit']) => {
      rows.push({ label, before: Math.round(beforeValue * 1000) / 1000, after: Math.round(afterValue * 1000) / 1000, unit: unitOf, tone: beforeValue === afterValue ? 'neutral' : 'positive' });
    };
    const reserveDelta = plan.reserve - manpower.availableReserve;
    const after = {
      active: Math.round(before.active - reserveDelta),
      reserve: plan.reserve,
      depot: sum(plan.depot),
      units: plan.units.length,
    };
    push('Uomini in armi', before.active, after.active, 'numero');
    push('Riserva addestrata', before.reserve, after.reserve, 'numero');
    push('Pezzi in deposito', before.depot, after.depot, 'numero');
    push('Reparti', before.units, after.units, 'numero');

    if (!plan.ok) {
      return {
        applied: false, blocked: true, blockedReason: plan.blockers.join(' '),
        rows, note: 'Nessuna modifica applicata.', why: 'L’operazione non è stata applicata: i totali restano quelli di prima.',
        createdUnitId: null, removedUnitIds: [],
        costMld: 0, timeDays: 0, timing: 'nessun effetto',
      };
    }

    // Prontezza derivata: i reparti nuovi non hanno una prontezza dichiarata.
    const refreshed = plan.units.map(unit => this.refreshUnit(unit, epoch));
    const nextPersonnel = personnel
      ? {
        ...personnel,
        activePersonnel: Math.max(0, Math.round(personnel.activePersonnel) - reserveDelta),
        trainedReserve: Math.max(
          Math.round(personnel.mobilizedPersonnel),
          Math.round(personnel.trainedReserve) + reserveDelta,
        ),
        updatedDate: this.ctx.currentDate(),
      }
      : null;
    const createdUnit = plan.createdUnitId ? refreshed.find(unit => String(unit.id) === String(plan.createdUnitId)) || null : null;

    if (!input.dryRun) {
      const allUnits = [...others, ...refreshed];
      try {
        if (nextPersonnel && reserveDelta !== 0) {
          militaryPersistenceRepository.reconstitute({
            gameId: this.ctx.gameId,
            polityId,
            personnel: nextPersonnel as unknown as Record<string, unknown>,
            units: allUnits.map(unit => ({ id: unit.id, data: unit as unknown as Record<string, unknown> })),
            arsenal: plan.depot,
            turn: this.ctx.currentTurn(),
            date: this.ctx.currentDate(),
          });
          store.adoptPersisted({ personnel: nextPersonnel, units: allUnits });
          this.arsenals.set(polityId, plan.depot);
        } else {
          store.saveUnits(allUnits);
        }
      } catch (error) {
        store.invalidate();
        this.arsenals.delete(polityId);
        throw error;
      }
    }

    return {
      applied: !input.dryRun,
      blocked: false,
      blockedReason: null,
      rows,
      note: plan.notes.join(' '),
      why: 'Uomini e pezzi si spostano fra riserva, reparti e deposito: nessuno viene creato dal nulla e il totale nazionale resta la somma delle sue parti.',
      createdUnitId: createdUnit?.id ?? null,
      removedUnitIds: plan.removedUnitIds,
      unit: createdUnit,
      // Costo e durata del motore: l'organizzazione riusa uomini e pezzi già
      // esistenti, non compra nulla e si applica subito.
      costMld: 0,
      timeDays: 0,
      timing: 'effetto immediato',
    };
  }

  // ── P0 Consigliere di guerra: ordini di forza dalla chat ─────────────────
  /** Provincia per nome dichiarato dal Presidente; solo territorio controllato. */
  private forceRegion(place?: string): { id: string; name: string } | null {
    const regions = this.ctx.playerRegions?.() || [];
    if (!place) {
      const army = this.operational()?.snapshot().armies[0];
      if (!army?.regionId) return null;
      return { id: String(army.regionId), name: String(army.regionName || '') };
    }
    // P2 — Il dataset resta canonico (Milan/Turin), ma il Presidente scrive
    // Milano/Torino: l'alias di presentazione vale anche in chat.
    const canonical = (value: string) => String(displayPlaceName(value) ?? value).trim().toLowerCase();
    const needle = canonical(place);
    const exact = regions.find(region => canonical(String(region.name || '')) === needle);
    if (exact) return { id: String(exact.id), name: String(displayPlaceName(exact.name) ?? exact.name ?? '') };
    const partial = regions.filter(region => canonical(String(region.name || '')).includes(needle));
    return partial.length === 1
      ? { id: String(partial[0].id), name: String(displayPlaceName(partial[0].name) ?? partial[0].name ?? '') }
      : null;
  }

  /** Reparto per nome (anche parziale) o id; solo reparti del giocatore. */
  private forceUnit(ref?: string): MilitaryUnitState | null {
    let units = this.militaryUnits().filter(unit => String(unit.polityId) === String(this.ctx.playerPolityId()));
    if (!ref) return units.length === 1 ? units[0] : null;
    // «Nome · Provincia»: omonimi distinti dalla sede (testo dell'atto firmato).
    let name = ref.trim();
    const located = /^(.*?)\s+·\s+(.+)$/.exec(name);
    if (located) {
      const place = located[2].trim().toLowerCase();
      const here = units.filter(unit => String(displayPlaceName(unit.regionName) ?? unit.regionName ?? '').toLowerCase() === place
        || String(unit.regionName ?? '').toLowerCase() === place);
      if (here.length > 0) { units = here; name = located[1].trim(); }
    }
    const needle = name.toLowerCase();
    const byId = units.find(unit => String(unit.id).toLowerCase() === needle);
    if (byId) return byId;
    const exact = units.find(unit => String(unit.name || '').toLowerCase() === needle);
    if (exact) return exact;
    // Corrispondenza a parole intere: «1ª Brigata» trova «1ª Brigata
    // corazzata» ma non «11ª Brigata»; un nome ambiguo non sceglie a caso.
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const whole = (haystack: string, word: string) => word.length > 0
      && new RegExp(`(^|\\s)${escape(word)}(?=\\s|$)`).test(haystack);
    const partial = units.filter(unit => {
      const name = String(unit.name || '').toLowerCase();
      return whole(name, needle) || whole(needle, name);
    });
    return partial.length === 1 ? partial[0] : null;
  }

  /**
   * «fucili», «carri», «aerei» → id di catalogo. Se il paese ha già quel
   * materiale in deposito o nei reparti si usa **quello**, altrimenti la voce
   * base della famiglia: nessun pezzo viene inventato.
   */
  private forceEquipmentId(name: string): string {
    const family: Record<string, string[]> = {
      fucili: [rifleEquipmentId()],
      carri: ['carri_3', 'carri_4'],
      apc: ['apc'],
      artiglieria: ['artiglieria'],
      mlrs: ['mlrs'],
      missili: ['missili_corto', 'sam_corto', 'sam_lungo'],
      aerei: ['caccia_3', 'caccia_4', 'caccia_5'],
      droni: ['droni_ricognizione', 'droni_attacco'],
      navi: ['pattugliatori', 'corvette', 'fregate'],
    };
    const ids = family[name.toLowerCase()] || [name];
    const polityId = String(this.ctx.playerPolityId());
    const depot = this.depotUnits(polityId);
    const assigned = this.nationalUnits(polityId);
    const owned = (id: string) => (Number(depot[id]) || 0) + (Number(assigned[id]) || 0);
    const withStock = ids.filter(id => owned(id) > 0).sort((a, b) => owned(b) - owned(a));
    if (withStock.length > 0) return withStock[0];
    const known = ids.find(id => equipmentById(id));
    return known || ids[0];
  }

  private forceTitle(kind: ForceIntent['kind']): string {
    return {
      state: 'Stato delle forze',
      create: 'Nuova formazione',
      mergeAll: 'Concentramento delle forze',
      merge: 'Fusione di due reparti',
      mergeMany: 'Fusione di reparti',
      split: 'Divisione di un reparto',
      dissolve: 'Scioglimento di un reparto',
      rename: 'Rinomina di un reparto',
      move: 'Movimento di un reparto',
      produce: 'Produzione o importazione',
      reinforce: 'Rinforzo di un reparto',
      recall: 'Richiamo dal bacino',
    }[kind];
  }

  /** Anteprima dell'intento: nessuna scrittura, solo numeri del motore. */
  previewForceIntent(intent: ForceIntent, options: { focusUnitId?: string | null } = {}): ForceOrderPreview {
    const polityId = String(this.ctx.playerPolityId());
    const epoch = this.epoch();
    const store = this.operational();
    const snapshot = store ? store.snapshot() : null;
    const mine = (snapshot?.units || []).filter(unit => String(unit.polityId) === polityId);
    const { manpower, personnel } = this.manpowerOf(polityId, epoch);
    const depot = this.depotUnits(polityId);
    const focus = options.focusUnitId ? mine.find(unit => String(unit.id) === String(options.focusUnitId)) : null;
    const preview: ForceOrderPreview = {
      kind: intent.kind, title: this.forceTitle(intent.kind), summary: '',
      operations: [], rows: [], blockers: [], notes: [], suggested: null, costMld: null, timeDays: null,
      focusUnitId: null, focusUnitName: null,
    };
    const blocked = (reason: string): ForceOrderPreview => ({ ...preview, blockers: [reason], summary: reason });
    const finish = (patch: Partial<ForceOrderPreview>): ForceOrderPreview => ({ ...preview, ...patch });

    if (intent.kind === 'state') {
      return finish({ summary: 'Domanda di stato: nessun ordine da eseguire.' });
    }

    if (intent.kind === 'recall') {
      const underArms = Math.round(personnel?.activePersonnel ?? manpower.activePersonnel) + Math.round(personnel?.shipCrew ?? 0);
      const reserve = Math.round(personnel?.trainedReserve ?? manpower.reservePersonnel);
      const pool = Math.round(manpower.totalMilitaryPool);
      const untrained = Math.max(0, pool - underArms - reserve);
      // Il tetto di richiamo simultaneo è un limite del motore, non dell'interfaccia.
      const headroom = Math.max(0, Math.round(manpower.mobilizationHeadroom));
      const wanted = Math.max(0, Math.round(intent.men));
      const applied = Math.min(wanted, untrained, headroom);
      const account = this.ctx.accounts()[polityId];
      const costPerMan = underArms > 0
        ? (account.defenceBurdenPct / 100) * account.gdp / 12 / underArms
        : 0;
      // Il costo dichiarato nell'atto firmato è quello addebitato: chat, Tavola
      // e tesoreria leggono lo stesso numero (vale solo se la quantità è quella).
      const computed = Math.round(applied * costPerMan * 1000) / 1000;
      const cost = declaredCostOk(intent.costMld, computed) && applied === wanted ? Math.round(intent.costMld! * 1000) / 1000 : computed;
      if (wanted <= 0) return blocked('Indica quanti uomini richiamare: nessun numero inventato.');
      if (untrained <= 0) return blocked('Bacino esaurito: non restano uomini non addestrati da richiamare.');
      const treasury = Math.round(Number(this.ctx.resourceStock(polityId).money || 0) * 1000) / 1000;
      const operations: ForceOperation[] = [{ op: 'recall', men: applied, costMld: cost }];
      return finish({
        operations,
        costMld: cost,
        timeDays: 0,
        summary: applied < wanted
          ? `Richiamo richiesto ${wanted.toLocaleString('it-IT')}: il bacino ne consente ${applied.toLocaleString('it-IT')}.`
          : `Richiamo di ${applied.toLocaleString('it-IT')} uomini dal bacino in riserva.`,
        rows: [
          { label: 'Uomini in armi', before: underArms, after: underArms, unit: 'numero' },
          { label: 'Riserva addestrata', before: reserve, after: reserve + applied, unit: 'numero' },
          { label: 'Bacino non addestrato', before: untrained, after: untrained - applied, unit: 'numero' },
          { label: 'Costo del richiamo', before: 0, after: cost, unit: 'mld' },
          { label: 'Tesoreria', before: treasury, after: Math.round((treasury - cost) * 1000) / 1000, unit: 'mld' },
        ],
        notes: ['Un mese di spesa di difesa per uomo in armi: il costo è calcolato sui conti del paese, non inventato. Effetto immediato all’esecuzione dell’atto, nessuna attesa di addestramento.', 'Il richiamo non mette uomini in armi: li rende disponibili in riserva. Entrano nei reparti con «Organizza forze» o con un rinforzo.', applied < wanted ? 'La correzione richiama esattamente quanto resta nel bacino.' : 'Nessun reparto nuovo: la riserva cresce e il bacino scende.'],
        suggested: applied < wanted ? operations : null,
      });
    }

    if (intent.kind === 'produce') {
      const equipmentId = this.forceEquipmentId(intent.equipment);
      const equipment = equipmentById(equipmentId);
      if (!equipment) return blocked(`«${intent.equipment}» non è nel catalogo degli armamenti.`);
      const capacity = this.nationCapacity(polityId);
      const option = procurementOption(equipment, capacity);
      const quantity = Math.max(1, Math.round(intent.quantity));
      const unitMln = intent.mode === 'buy' ? option.buyCostMln : option.buildCostMln;
      const cost = Math.round(unitMln * quantity) / 1000;
      const can = intent.mode === 'buy' ? option.canBuy : option.canBuild;
      const operations: ForceOperation[] = [{ op: 'produce', mode: intent.mode, equipmentId, quantity }];
      if (!can) {
        return finish({
          operations: [],
          costMld: cost,
          blockers: [`${equipment.name}: ${option.reasons.join('; ') || 'capacità insufficiente'}`],
          suggested: null,
          summary: `Non è possibile ${intent.mode === 'buy' ? 'importare' : 'produrre'} ${quantity.toLocaleString('it-IT')} × ${equipment.name}.`,
        });
      }
      return finish({
        operations, costMld: cost, timeDays: intent.mode === 'buy' ? 0 : null,
        summary: `${intent.mode === 'buy' ? 'Importazione immediata' : 'Ordine di produzione'} di ${quantity.toLocaleString('it-IT')} × ${equipment.name}.`,
        rows: [
          { label: 'Spesa', before: 0, after: cost, unit: 'mld' },
        ],
        notes: [intent.mode === 'buy'
          ? 'L’acquisto all’estero consegna subito: effetto immediato, entra in deposito.'
          : 'Effetto dal prossimo ciclo mensile: la produzione avanza mese per mese e in Forze l’ordine resta «in produzione» fino alla consegna.'],
        suggested: null,
      });
    }

    if (intent.kind === 'move') {
      const unit = this.forceUnit(intent.unit) || focus;
      if (!unit) return blocked(`Reparto «${intent.unit || 'indicato'}» non trovato: servono il nome esatto o l’ultimo reparto toccato.`);
      const region = this.forceRegion(intent.place);
      if (!region) return blocked(`La provincia «${intent.place}» non è sotto il controllo del paese.`);
      const outcome = this.unitAction({ action: 'transfer', unitId: unit.id, regionId: region.id, dryRun: true });
      const operations: ForceOperation[] = [];
      for (const item of intent.equipment) {
        const equipmentId = this.forceEquipmentId(item.name);
        operations.push({ op: 'reequip', unitId: unit.id, equipmentId, quantity: Math.max(1, Math.round(item.quantity)) });
      }
      operations.push({ op: 'move', unitId: unit.id, regionId: region.id });
      const moveRows = outcome.rows as ForceOrderRow[];
      const duration = moveRows.find(row => row.label === 'Durata stimata');
      const cash = moveRows.find(row => row.label === 'Cassa');
      return finish({
        operations: outcome.blocked ? [] : operations,
        rows: moveRows,
        blockers: outcome.blocked ? [outcome.blockedReason || 'Movimento non possibile.'] : [],
        notes: [outcome.note || '', 'La partenza è immediata; il reparto arriva quando trascorre il tempo di marcia (in Forze: «in marcia»).'],
        costMld: cash ? Math.max(0, Math.round((cash.before - cash.after) * 1000) / 1000) : 0,
        timeDays: duration ? Math.round(duration.after) : 0,
        summary: outcome.blocked ? `«${unit.name}» non può partire.` : `«${unit.name}» verso ${region.name}${intent.equipment.length > 0 ? `, con ${intent.equipment.map(item => `${item.quantity.toLocaleString('it-IT')} ${item.name}`).join(' e ')} dal deposito` : ''}: ordine di marcia.`,
        focusUnitId: String(unit.id), focusUnitName: unit.name,
      });
    }

    if (intent.kind === 'rename') {
      const unit = this.forceUnit(intent.from) || focus;
      if (!unit) return blocked('Indica il reparto da rinominare: «Rinomina «5ª Divisione di fanteria» in «Divisione Alpina»».');
      const name = intent.into.replace(/[.]+$/, '').trim();
      if (!name) return blocked('Indica il nuovo nome del reparto.');
      return finish({
        operations: [{ op: 'rename', unitId: unit.id, name }],
        rows: [{ label: 'Nome del reparto', before: 0, after: 0, unit: 'numero' }],
        notes: [`Il reparto «${unit.name}» prende il nome «${name}». Nessuna spesa: effetto immediato.`],
        summary: `«${unit.name}» rinominata «${name}».`,
        costMld: 0, timeDays: 0,
        focusUnitId: String(unit.id), focusUnitName: name,
      });
    }

    if (intent.kind === 'reinforce') {
      const unit = this.forceUnit(intent.unit) || focus;
      if (!unit) return blocked(`Reparto «${intent.unit || 'indicato'}» non trovato: servono il nome esatto o l’ultimo reparto toccato.`);
      const men = Math.max(0, Math.round(intent.men || 0));
      const outcome = this.unitAction({ action: 'reinforce', unitId: unit.id, ...(men > 0 ? { men } : {}), dryRun: true });
      const operations: ForceOperation[] = men > 0 ? [{ op: 'reinforce', unitId: unit.id, men }] : [];
      return finish({
        operations: outcome.blocked ? [] : operations,
        rows: outcome.rows as ForceOrderRow[],
        blockers: outcome.blocked ? [outcome.blockedReason || 'Rinforzo non possibile.'] : [],
        notes: [outcome.note || ''],
        summary: outcome.blocked ? `«${unit.name}» non può essere rinforzato.` : `Rinforzo di «${unit.name}».`,
        focusUnitId: String(unit.id), focusUnitName: unit.name,
      });
    }

    // Operazioni di organizzazione: piano puro, poi (alla conferma) scrittura.
    const organizationOps: OrganizationOp[] = [];
    if (intent.kind === 'create') {
      const region = this.forceRegion(intent.place);
      if (!region) return blocked(intent.place
        ? `La provincia «${intent.place}» non è sotto il controllo del paese.`
        : 'Indica una provincia controllata: la nuova divisione nasce solo in territorio del paese.');
      const equipment: Record<string, number> = {};
      for (const item of intent.equipment) {
        const id = this.forceEquipmentId(item.name);
        equipment[id] = (equipment[id] || 0) + Math.max(1, Math.round(item.quantity));
      }
      organizationOps.push({ op: 'create', men: Math.max(0, Math.round(intent.men)), equipment, ...(intent.name ? { name: intent.name } : {}), regionId: region.id });
      preview.summary = `Nuova formazione a ${region.name}.`;
    } else if (intent.kind === 'mergeAll' || intent.kind === 'merge' || intent.kind === 'mergeMany') {
      // Fusione: UNA sola operazione `mergeMany`, la stessa del pulsante
      // «Fondi selezionati» in Forze. Nomi reali, uomini sommati.
      let members: MilitaryUnitState[] = [];
      let target: MilitaryUnitState | null = null;
      if (intent.kind === 'mergeAll') {
        const land = mine.filter(unit => !unit.movement && !unit.frontId && unit.status !== 'destroyed');
        if (land.length < 2) return blocked(land.length === 0 ? 'Nessun reparto terrestre disponibile.' : 'C’è un solo reparto: non c’è nulla da concentrare.');
        target = [...land].sort((a, b) => (b.personnel || 0) - (a.personnel || 0))[0];
        members = land;
      } else {
        const refs = intent.kind === 'merge' ? [intent.from] : intent.units;
        const missing: string[] = [];
        for (const ref of refs) {
          const unit = (ref ? this.forceUnit(ref) : null) || (intent.kind === 'merge' && !ref ? focus : null);
          if (!unit) missing.push(ref || 'reparto non indicato');
          else if (!members.some(item => String(item.id) === String(unit.id))) members.push(unit);
        }
        const intoRef = intent.into;
        if (intoRef) {
          target = this.forceUnit(intoRef);
          if (!target) missing.push(intoRef);
        } else {
          target = members[0] ?? null;
        }
        if (missing.length > 0) {
          const names = mine.map(unit => `«${unit.name}»`).slice(0, 14).join(', ');
          return blocked(`Reparto non trovato o ambiguo: ${missing.map(item => `«${item}»`).join(', ')}. Reparti esistenti: ${names || 'nessuno'}.`);
        }
        if (target && !members.some(item => String(item.id) === String(target!.id))) members = [target, ...members];
        if (members.length < 2 || !target) return blocked('Servono almeno due reparti diversi da fondere.');
      }
      organizationOps.push({ op: 'mergeMany', unitIds: members.map(unit => String(unit.id)), intoUnitId: String(target!.id) });
      const totalMen = members.reduce((sum, unit) => sum + Math.round(unit.personnel || 0), 0);
      // Concentrazione totale: se il risultato supera la formazione d'epoca il
      // reparto è una divisione, non una brigata. Il nome è proposto ed è
      // modificabile nell'atto prima della firma.
      const threshold = Math.max(1, Math.round(Number(manpower.menPerFormation) || 0));
      const proposed = intent.kind === 'mergeAll' && totalMen >= threshold
        ? divisionNameFor(target!.name)
        : null;
      if (proposed && proposed.toLowerCase() !== String(target!.name).toLowerCase()) {
        organizationOps.push({ op: 'rename', unitId: String(target!.id), name: proposed });
      }
      preview.focusUnitId = String(target!.id);
      preview.focusUnitName = proposed ?? target!.name;
      preview.summary = `${members.length} reparti confluiscono in «${target!.name}»: ${members.map(unit => `«${unit.name}» ${Math.round(unit.personnel || 0).toLocaleString('it-IT')}`).join(' + ')} = ${totalMen.toLocaleString('it-IT')} uomini.`
        + (proposed && proposed !== target!.name ? ` Con ${totalMen.toLocaleString('it-IT')} uomini è una divisione: nome proposto «${proposed}», modificabile nell’atto.` : '');
    } else if (intent.kind === 'split') {
      const unit = this.forceUnit(intent.unit) || focus;
      if (!unit) return blocked('Indica il reparto da dividere: «Dividi la 1ª Brigata in due».');
      if ((intent.parts ?? 2) !== 2) return blocked('Per ora la divisione è in due parti: indica «in due».');
      const equipment: Record<string, number> = {};
      if (intent.equipment.length > 0) {
        for (const item of intent.equipment) {
          const id = this.forceEquipmentId(item.name);
          equipment[id] = (equipment[id] || 0) + Math.max(1, Math.round(item.quantity));
        }
      } else {
        for (const [id, quantity] of Object.entries(unit.equipment || {})) {
          const half = Math.floor((Number(quantity) || 0) / 2);
          if (half > 0) equipment[id] = half;
        }
      }
      const men = intent.men !== undefined ? Math.max(0, Math.round(intent.men)) : Math.floor((unit.personnel || 0) / 2);
      organizationOps.push({ op: 'split', unitId: unit.id, men, equipment, name: `${unit.name} (distaccamento)` });
      preview.focusUnitId = String(unit.id);
      preview.focusUnitName = unit.name;
      preview.summary = `«${unit.name}» divisa in due: ${men.toLocaleString('it-IT')} uomini al distaccamento.`;
    } else if (intent.kind === 'dissolve') {
      const unit = this.forceUnit(intent.unit) || focus;
      if (!unit) return blocked('Indica il reparto da sciogliere: «Sciogli la 2ª Brigata».');
      organizationOps.push({ op: 'dissolve', unitId: unit.id });
      preview.focusUnitId = String(unit.id);
      preview.focusUnitName = unit.name;
      preview.summary = `«${unit.name}» sciolta: uomini in riserva, pezzi in deposito.`;
    }

    if (organizationOps.length === 0) return blocked('Ordine non riconosciuto: indica reparto, uomini e provincia.');

    // Folding puro: ogni passo parte dal risultato del precedente.
    let state = { units: mine, depot, reserve: manpower.availableReserve };
    const before = { units: mine.length, depot: Object.values(depot).reduce((a, b) => a + (Number(b) || 0), 0), reserve: manpower.availableReserve };
    const notes: string[] = [];
    const blockers: string[] = [];
    for (const op of organizationOps) {
      const plan = planOrganization(state, op, {
        date: this.ctx.currentDate(),
        newUnitId: () => `pax-org-${crypto.randomUUID()}`,
        shell: this.forceShell(polityId),
      });
      if (!plan.ok) { blockers.push(...plan.blockers); break; }
      state = { units: plan.units, depot: plan.depot, reserve: plan.reserve };
      notes.push(...plan.notes);
      if (plan.createdUnitId) {
        const created = plan.units.find(unit => unit.id === plan.createdUnitId);
        preview.focusUnitId = String(plan.createdUnitId);
        preview.focusUnitName = created?.name ?? null;
      }
    }
    if (intent.kind === 'create' && preview.focusUnitId) {
      const created = state.units.find(unit => String(unit.id) === String(preview.focusUnitId));
      const region = this.forceRegion(intent.place);
      if (created) preview.summary = `Nuova formazione «${created.name}» a ${region?.name ?? intent.place ?? 'provincia'}.`;
    }
    const after = { units: state.units.length, depot: Object.values(state.depot).reduce((a, b) => a + (Number(b) || 0), 0), reserve: state.reserve };
    const rows: ForceOrderRow[] = [
      { label: 'Riserva addestrata', before: before.reserve, after: after.reserve, unit: 'numero' },
      { label: 'Pezzi in deposito', before: before.depot, after: after.depot, unit: 'numero' },
      { label: 'Reparti', before: before.units, after: after.units, unit: 'numero' },
    ];
    const mergeOp = organizationOps.find(op => op.op === 'mergeMany');
    if (mergeOp && mergeOp.op === 'mergeMany') {
      const targetBefore = mine.find(unit => String(unit.id) === String(mergeOp.intoUnitId));
      const targetAfter = state.units.find(unit => String(unit.id) === String(mergeOp.intoUnitId));
      if (targetBefore) {
        rows.push({ label: `Uomini in «${targetBefore.name}»`, before: Math.round(targetBefore.personnel || 0), after: Math.round(targetAfter?.personnel ?? targetBefore.personnel ?? 0), unit: 'numero' });
      }
    }

    if (blockers.length > 0) {
      const create = organizationOps[0].op === 'create' ? organizationOps[0] : null;
      let suggested: ForceOperation[] | null = null;
      if (create) {
        const men = Math.min(create.men, before.reserve);
        const corrected: Record<string, number> = {};
        for (const [id, quantity] of Object.entries(create.equipment || {})) {
          const available = Math.min(quantity, Number(depot[id]) || 0);
          if (available > 0) corrected[id] = available;
        }
        if (men > 0 || Object.keys(corrected).length > 0) {
          suggested = [{ ...create, men, equipment: corrected }];
        } else if (men === 0) {
          suggested = [{ ...create, men, equipment: {} }];
        }
      }
      return finish({ rows, blockers, notes, suggested, summary: blockers.join(' '), operations: [] });
    }

    return finish({
      operations: organizationOps as ForceOperation[],
      rows,
      notes: [...notes, organizationCostNote(organizationOps)],
      summary: preview.summary,
      costMld: 0, timeDays: 0,
    });
  }

  /** Testo italiano dell'ordine confermato: è ciò che il Presidente firma. */
  forceOperationsText(operations: ForceOperation[]): string {
    const label = (id: string) => equipmentById(id)?.name || id;
    const regionName = (id: string) => {
      const raw = (this.ctx.playerRegions?.() || []).find(region => String(region.id) === String(id))?.name;
      return displayPlaceName(raw) ?? raw ?? id;
    };
    // Nome leggibile e univoco: un omonimo porta la sede («… · Milano»).
    const all = this.militaryUnits().filter(unit => String(unit.polityId) === String(this.ctx.playerPolityId()));
    const unitName = (id: string) => {
      const unit = all.find(item => String(item.id) === String(id));
      if (!unit) return id;
      const twins = all.filter(item => String(item.name).toLowerCase() === String(unit.name).toLowerCase());
      const place = displayPlaceName(unit.regionName) ?? unit.regionName;
      return twins.length > 1 && place ? `${unit.name} · ${place}` : unit.name;
    };
    const lines: string[] = [];
    for (const operation of operations) {
      if (operation.op === 'create') {
        const pieces = Object.entries(operation.equipment)
          .map(([id, quantity]) => `${Math.round(quantity).toLocaleString('it-IT')} ${label(id)}`)
          .join(' e ');
        lines.push(operation.name ? `Crea «${operation.name}» a ${regionName(operation.regionId)} con ${Math.round(operation.men).toLocaleString('it-IT')} uomini${pieces ? ` e ${pieces}` : ''}.` : `Crea una formazione a ${regionName(operation.regionId)} con ${Math.round(operation.men).toLocaleString('it-IT')} uomini${pieces ? ` e ${pieces}` : ''}.`);
      } else if (operation.op === 'merge') {
        lines.push(`Fondi «${unitName(operation.fromUnitId)}» nella «${unitName(operation.intoUnitId)}».`);
      } else if (operation.op === 'mergeMany') {
        const sources = operation.unitIds.filter(id => String(id) !== String(operation.intoUnitId)).map(id => `«${unitName(id)}»`);
        const list = sources.length > 1 ? `${sources.slice(0, -1).join(', ')} e ${sources.at(-1)}` : sources[0];
        lines.push(`Fondi ${list} nella «${unitName(operation.intoUnitId)}».`);
      } else if (operation.op === 'split') {
        lines.push(`Dividi «${unitName(operation.unitId)}» in due con ${Math.round(operation.men).toLocaleString('it-IT')} uomini.`);
      } else if (operation.op === 'dissolve') {
        lines.push(`Sciogli «${unitName(operation.unitId)}».`);
      } else if (operation.op === 'rename') {
        lines.push(`Rinomina «${unitName(operation.unitId)}» in «${operation.name}».`);
      } else if (operation.op === 'move') {
        lines.push(`Sposta «${unitName(operation.unitId)}» a ${regionName(operation.regionId)}.`);
      } else if (operation.op === 'reinforce') {
        lines.push(`Rinforza «${unitName(operation.unitId)}» con ${Math.round(operation.men).toLocaleString('it-IT')} uomini.`);
      } else if (operation.op === 'reequip') {
        lines.push(`Assegna ${Math.round(operation.quantity).toLocaleString('it-IT')} ${label(operation.equipmentId)} a «${unitName(operation.unitId)}».`);
      } else if (operation.op === 'produce') {
        lines.push(`${operation.mode === 'buy' ? 'Importa' : 'Produci'} ${Math.round(operation.quantity).toLocaleString('it-IT')} ${label(operation.equipmentId)}.`);
      } else if (operation.op === 'recall') {
        lines.push(`Richiama ${Math.round(operation.men).toLocaleString('it-IT')} uomini dal bacino${operation.costMld !== undefined ? ` (costo ${operation.costMld.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld, effetto immediato)` : ''}.`);
      }
    }
    return lines.join(' ');
  }

  /** Il guscio di un reparto nuovo: armata e provincia reali, nessun numero. */
  private forceShell(polityId: string): MilitaryUnitState {
    const snapshot = this.operational()?.snapshot();
    const army = snapshot?.armies[0] || null;
    return {
      id: '', polityId, armyId: army?.id || '', name: 'Nuova divisione', personnel: 0,
      establishmentPersonnel: 0, equipment: {}, monthlyNeeds: { fuel: 0, weapons: 0, food: 0 },
      readiness: 0, status: 'forming', regionId: army?.regionId ?? null, regionName: army?.regionName ?? null,
      updatedDate: this.ctx.currentDate(), legacyDerived: false, order: UNIT_ORDER_DEFAULT, frontId: null,
    };
  }

  /** Esegue il payload confermato: una ricevuta per operazione, mai a metà silenziosa. */
  executeForceOperations(operations: ForceOperation[]): {
    applied: boolean; blocked: boolean; blockedReason: string | null;
    rows: ForceOrderRow[]; notes: string[]; receipts: string[];
    focusUnitId: string | null; focusUnitName: string | null;
  } {
    const rows: ForceOrderRow[] = [];
    const notes: string[] = [];
    const receipts: string[] = [];
    let focusUnitId: string | null = null;
    let focusUnitName: string | null = null;
    for (const operation of operations) {
      if (operation.op === 'recall') {
        const outcome = this.recallReserves(operation.men, operation.costMld);
        rows.push(...outcome.rows as ForceOrderRow[]);
        notes.push(...outcome.notes);
        if (outcome.blocked) return { applied: receipts.length > 0, blocked: true, blockedReason: outcome.blockedReason ?? 'Richiamo non applicato.', rows, notes, receipts, focusUnitId, focusUnitName };
        receipts.push(outcome.note);
        continue;
      }
      if (operation.op === 'move') {
        const outcome = this.unitAction({ action: 'transfer', unitId: operation.unitId, regionId: operation.regionId });
        rows.push(...outcome.rows as ForceOrderRow[]);
        if (outcome.blocked) return { applied: receipts.length > 0, blocked: true, blockedReason: outcome.blockedReason ?? 'Movimento non applicato.', rows, notes, receipts, focusUnitId, focusUnitName };
        focusUnitId = operation.unitId;
        receipts.push(outcome.note);
        continue;
      }
      if (operation.op === 'reinforce') {
        const outcome = this.unitAction({ action: 'reinforce', unitId: operation.unitId, men: operation.men });
        rows.push(...outcome.rows as ForceOrderRow[]);
        if (outcome.blocked) return { applied: receipts.length > 0, blocked: true, blockedReason: outcome.blockedReason ?? 'Rinforzo non applicato.', rows, notes, receipts, focusUnitId, focusUnitName };
        focusUnitId = operation.unitId;
        receipts.push(outcome.note);
        continue;
      }
      if (operation.op === 'reequip') {
        const outcome = this.unitAction({ action: 'reequip', unitId: operation.unitId, equipmentId: operation.equipmentId, quantity: operation.quantity });
        rows.push(...outcome.rows as ForceOrderRow[]);
        if (outcome.blocked) return { applied: receipts.length > 0, blocked: true, blockedReason: outcome.blockedReason ?? 'Assegnazione non applicata.', rows, notes, receipts, focusUnitId, focusUnitName };
        focusUnitId = operation.unitId;
        receipts.push(outcome.note);
        continue;
      }
      if (operation.op === 'produce') {
        const result = this.procureEquipment(operation.mode, operation.equipmentId, operation.quantity);
        notes.push(`${result.name}: ${result.quantity.toLocaleString('it-IT')} ${result.mode === 'buy' ? 'importati' : 'in lavorazione'}.`);
        receipts.push(`${result.quantity.toLocaleString('it-IT')} × ${result.name}`);
        continue;
      }
      const outcome = this.organizeForces(operation as OrganizationOp);
      rows.push(...(outcome.rows as ForceOrderRow[]));
      notes.push(outcome.note);
      if (outcome.blocked) return { applied: receipts.length > 0, blocked: true, blockedReason: outcome.blockedReason ?? 'Organizzazione non applicata.', rows, notes, receipts, focusUnitId, focusUnitName };
      if (outcome.createdUnitId) {
        focusUnitId = outcome.createdUnitId;
        focusUnitName = outcome.unit?.name ?? null;
      } else if (operation.op === 'rename') {
        focusUnitId = operation.unitId;
        focusUnitName = operation.name;
      } else if ('intoUnitId' in operation) {
        focusUnitId = operation.intoUnitId;
        focusUnitName = this.forceUnit(operation.intoUnitId)?.name ?? null;
      }
      receipts.push(outcome.note);
    }
    return { applied: true, blocked: false, blockedReason: null, rows, notes, receipts, focusUnitId, focusUnitName };
  }

  /**
   * Richiamo dal bacino in riserva: cresce la riserva addestrata, scende il
   * bacino non addestrato. Costo: **un mese** di spesa di difesa per uomo in
   * armi (conti del paese), nessun prezzo inventato. Scrittura unica.
   */
  recallReserves(men: number, declaredCostMld?: number) {
    const polityId = String(this.ctx.playerPolityId());
    const epoch = this.epoch();
    const store = this.operational();
    if (!store) throw new Error('unit_unknown: stato degli oggetti non disponibile');
    const { manpower, personnel } = this.manpowerOf(polityId, epoch);
    const underArms = Math.round(personnel?.activePersonnel ?? manpower.activePersonnel) + Math.round(personnel?.shipCrew ?? 0);
    const reserve = Math.round(personnel?.trainedReserve ?? manpower.reservePersonnel);
    const pool = Math.round(manpower.totalMilitaryPool);
    const untrained = Math.max(0, pool - underArms - reserve);
    const headroom = Math.max(0, Math.round(manpower.mobilizationHeadroom));
    const wanted = Math.max(0, Math.round(men));
    const applied = Math.min(wanted, untrained, headroom);
    const rows: ForceOrderRow[] = [
      { label: 'Uomini in armi', before: underArms, after: underArms, unit: 'numero' },
      { label: 'Riserva addestrata', before: reserve, after: reserve + applied, unit: 'numero' },
      { label: 'Bacino non addestrato', before: untrained, after: untrained - applied, unit: 'numero' },
    ];
    if (wanted <= 0 || applied <= 0) {
      return {
        applied: false, blocked: true, blockedReason: untrained <= 0 ? 'Bacino esaurito: non restano uomini da richiamare.' : 'Nessun uomo richiamato.',
        rows, notes: ['Il richiamo non crea uomini: prende solo chi è già nel bacino.'], note: '',
      };
    }
    const account = this.ctx.accounts()[polityId];
    const costPerMan = underArms > 0 ? (account.defenceBurdenPct / 100) * account.gdp / 12 / underArms : 0;
    const computedCost = Math.round(applied * costPerMan * 1000) / 1000;
    const cost = declaredCostOk(declaredCostMld, computedCost) && applied === wanted
      ? Math.max(0, Math.round(declaredCostMld! * 1000) / 1000)
      : computedCost;
    const treasuryBefore = Math.round(Number(this.ctx.resourceStock(polityId).money || 0) * 1000) / 1000;
    const financing = financePurchase(this.ctx.resourceStock(polityId), account, cost);
    if (!financing.ok) {
      return { applied: false, blocked: true, blockedReason: 'Cassa e credito insufficienti per il richiamo: nessun uomo è stato aggiunto.', rows, notes: [], note: '' };
    }
    const nextPersonnel = {
      ...(personnel || { activePersonnel: 0, trainedReserve: 0, mobilizedPersonnel: 0, shipCrew: 0, updatedDate: this.ctx.currentDate() }),
      trainedReserve: reserve + applied,
      updatedDate: this.ctx.currentDate(),
    };
    try {
      militaryPersistenceRepository.reconstitute({
        gameId: this.ctx.gameId,
        polityId,
        personnel: nextPersonnel as unknown as Record<string, unknown>,
        units: this.militaryUnits().map(unit => ({ id: unit.id, data: unit as unknown as Record<string, unknown> })),
        arsenal: this.arsenalUnits(polityId),
        turn: this.ctx.currentTurn(),
        date: this.ctx.currentDate(),
      });
      store.adoptPersisted({ personnel: nextPersonnel, units: this.militaryUnits() });
      this.ctx.saveResourceStock(polityId, { ...this.ctx.resourceStock(polityId), money: Math.round((this.ctx.resourceStock(polityId).money - cost) * 1000) / 1000 });
      this.arsenals.delete(polityId);
    } catch (error) {
      store.invalidate();
      this.arsenals.delete(polityId);
      throw error;
    }
    rows.push({ label: 'Costo del richiamo', before: 0, after: cost, unit: 'mld' });
    rows.push({ label: 'Tesoreria', before: treasuryBefore, after: Math.round(Number(this.ctx.resourceStock(polityId).money || 0) * 1000) / 1000, unit: 'mld' });
    const adjusted = applied < wanted ? ` Il bacino ne consente ${applied.toLocaleString('it-IT')}: richiesti ${wanted.toLocaleString('it-IT')}.` : '';
    return {
      applied: true, blocked: false, blockedReason: null, rows,
      notes: [`Richiamati ${applied.toLocaleString('it-IT')} uomini: riserva ${reserve.toLocaleString('it-IT')} → ${(reserve + applied).toLocaleString('it-IT')}.${adjusted}`, 'Un mese di spesa di difesa per uomo in armi; nessun reparto creato.', 'Gli uomini in armi restano invariati finché non entrano in un reparto.'],
      note: `Richiamati ${applied.toLocaleString('it-IT')} uomini dal bacino in riserva.${adjusted}`,
    };
  }

  /**
   * Azione su un reparto: **Trasferisci · Rinforza · Riequipaggia · Cambia
   * armata**. Con `dryRun` è l'anteprima PRIMA → DOPO (nessuna scrittura); senza
   * è l'azione vera: usa gli stessi passi del motore (riserva addestrata,
   * deposito, costo di movimento del material flow) e l'aggregato dell'armata,
   * che è **la somma** dei suoi reparti, viene riallineato in una scrittura sola.
   */
  unitAction(input: {
    action: 'reinforce' | 'reequip' | 'transfer' | 'reassign' | 'reconstitute';
    unitId: string;
    men?: number;
    equipmentId?: string;
    quantity?: number;
    regionId?: string;
    armyId?: string;
    dryRun?: boolean;
  }): UnitActionImpact {
    const polityId = this.ctx.playerPolityId();
    const epoch = this.epoch();
    const store = this.operational();
    if (!store) throw new Error('unit_unknown: stato degli oggetti non disponibile');
    const snapshot = input.dryRun ? store.previewSnapshot() : store.snapshot();
    // Un marcatore illeggibile non è un salvataggio vecchio: si ferma l'azione
    // con il messaggio pubblico già usato per lo stato non disponibile.
    let landOnly: boolean;
    try {
      landOnly = store.usesPlayerForcesBootstrap();
    } catch (error) {
      console.warn('[MilitaryService] Marcatore del bootstrap non leggibile:', error);
      throw new Error('unit_unknown: stato degli oggetti non disponibile');
    }
    const unit = snapshot.units.find(item => String(item.id) === String(input.unitId));
    if (!unit) throw new Error(`unit_unknown: reparto «${input.unitId}» inesistente`);
    // P4.1 — `polityId` è l'authority: le mutation player-facing non possono
    // operare sui reparti NPC, nemmeno in anteprima (`dryRun`).
    if (String(unit.polityId) !== String(polityId)) {
      throw new Error('unit_forbidden: il reparto non appartiene alla polity del giocatore');
    }
    const army = snapshot.armies.find(item => String(item.id) === String(unit.armyId)) ?? null;
    const { doctrine, manpower, personnel } = this.manpowerOf(polityId, epoch);
    const rows: UnitActionImpact['rows'] = [];
    const toneFor = (value: number, unitOf: UnitActionImpact['rows'][number]['unit'], good: number, warn: number): ReadinessTone => (
      unitOf !== 'pct' ? 'neutral' : value >= good ? 'positive' : value >= warn ? 'warning' : 'critical'
    );
    const push = (label: string, before: number, after: number, unitOf: UnitActionImpact['rows'][number]['unit'], good = 0, warn = 0) => {
      rows.push({ label, before: round3(before), after: round3(after), unit: unitOf, tone: toneFor(after, unitOf, good, warn) });
    };
    let personnelAfter: MilitaryPersonnelState | null = null;
    let movementImpact: UnitActionImpact['movement'];
    const blocked = (blockedReason: string, note: string, why: string): UnitActionImpact => ({
      applied: false,
      action: input.action,
      unitId: unit.id,
      unitName: unit.name,
      armyId: unit.armyId,
      armyName: army?.name ?? null,
      blocked: true,
      blockedReason,
      rows,
      unit,
      regionName: unit.regionName,
      note,
      why,
    });
    const finish = (next: MilitaryUnitState, nextUnits: MilitaryUnitState[], note: string, why: string, stock?: ResourceStock): UnitActionImpact => {
      if (!input.dryRun) {
        if (movementImpact && stock) {
          // P6 — pagamento e ordine di marcia sono un solo fatto: nessun costo
          // senza movimento e nessun movimento gratuito dopo reload/retry.
          militaryPersistenceRepository.persistMovement({
            gameId: this.ctx.gameId,
            units: nextUnits.map(item => ({ id: item.id, data: item as unknown as Record<string, unknown> })),
            resource: {
              polityId,
              stock: stock as unknown as Record<string, unknown>,
              turn: this.ctx.currentTurn(),
              date: this.ctx.currentDate(),
            },
          });
          try {
            store.adoptPersisted({ units: nextUnits });
            this.ctx.adoptResourceStock(polityId, stock);
          } catch (error) {
            store.invalidate();
            this.ctx.invalidateResourceStock(polityId);
            console.warn('[MilitaryService] Refresh derivato del trasferimento non applicato (commit già persistito):', error);
          }
        } else {
          if (personnelAfter) store.savePersonnel(personnelAfter);
          if (stock) this.ctx.saveResourceStock(polityId, stock);
          store.saveUnits(nextUnits);
        }
      }
      return {
        applied: !input.dryRun,
        action: input.action,
        unitId: next.id,
        unitName: next.name,
        armyId: next.armyId,
        armyName: snapshot.armies.find(item => String(item.id) === String(next.armyId))?.name ?? army?.name ?? null,
        blocked: false,
        blockedReason: null,
        rows,
        unit: next,
        regionName: next.regionName,
        stock: stock ? { food: stock.food, fuel: stock.fuel, money: stock.money } : undefined,
        ...(movementImpact ? { movement: movementImpact } : {}),
        note,
        why,
      };
    };

    // P6 — una marcia è un ordine persistente unico. Finché non termina, il
    // reparto non riceve trasferimenti, rinforzi, pezzi o cambi d'armata.
    if (unit.movement) {
      return blocked(
        `Il reparto è in trasferimento verso ${unit.movement.targetRegionName || unit.movement.targetRegionId}: completa prima la marcia.`,
        'Nessuna azione applicata.',
        'Il trasferimento strategico usa lo stesso reparto persistente; durante la marcia la sua logistica non viene modificata.',
      );
    }

    if (input.action === 'reinforce') {
      const menPerFormation = unitEstablishmentPersonnel(unit, epoch);
      const available = Math.max(0, Math.floor(manpower.availableReserve));
      // P1 Forze — organico 0 = **organico libero**: il reparto cresce con la
      // riserva e non c'è un tetto rigido che dica «già completo» sopra i suoi uomini.
      const uncapped = unit.establishmentPersonnel === 0;
      const missing = uncapped ? available : Math.max(0, menPerFormation - Math.round(nonNegative(unit.personnel)));
      const wanted = input.men === undefined
        ? (uncapped ? Math.min(available, menPerFormation) : Math.min(missing, available))
        : Math.max(0, Math.round(Number(input.men) || 0));
      if (!uncapped && missing <= 0) return blocked(`Organico già completo: ${menPerFormation.toLocaleString('it-IT')} uomini per reparto.`, 'Nessun uomo da aggiungere.', 'Il reparto ha già l\'organico autorizzato. Puoi cambiarlo da «Organizza forze».');
      if (wanted <= 0) return blocked('Nessun uomo disponibile: la riserva addestrata è esaurita.', 'Nessun uomo da aggiungere.', 'Gli uomini arrivano solo dalla riserva addestrata (`transferMenToArmy`).');
      if (wanted > available) return blocked(`Riserva insufficiente: servono ${wanted.toLocaleString('it-IT')} uomini richiamabili, ne restano ${available.toLocaleString('it-IT')}.`, 'Nessun uomo trasferito.', 'Gli uomini arrivano solo dalla riserva addestrata (`transferMenToArmy`).');
      if (!uncapped && wanted > missing) return blocked(`Organico autorizzato: mancano solo ${missing.toLocaleString('it-IT')} uomini.`, 'Nessun uomo trasferito.', 'I rinforzi non superano l\'organico autorizzato del reparto. Puoi alzarlo da «Organizza forze».');
      const nextPersonnel = personnel ? transferMenToArmy(personnel, wanted, doctrine) : null;
      if (personnel && !nextPersonnel) return blocked('Riserva insufficiente: nessun uomo richiamabile.', 'Nessun uomo trasferito.', 'Gli uomini arrivano solo dalla riserva addestrata (`transferMenToArmy`).');
      personnelAfter = nextPersonnel;
      const next = this.refreshUnit({ ...unit, personnel: Math.round(nonNegative(unit.personnel)) + wanted, updatedDate: this.ctx.currentDate() }, epoch);
      push('Uomini del reparto', unit.personnel, next.personnel, 'numero');
      push('Organico', menPerFormation > 0 ? nonNegative(unit.personnel) / menPerFormation * 100 : 100, menPerFormation > 0 ? next.personnel / menPerFormation * 100 : 100, 'pct', 95, 60);
      push('Riserva addestrata', manpower.availableReserve, Math.max(0, manpower.availableReserve - wanted), 'numero');
      push('Prontezza', unit.readiness * 100, next.readiness * 100, 'pct', 80, 60);
      return finish(next, snapshot.units.map(item => (item.id === unit.id ? next : item)), `Rinforzato «${next.name}»: ${wanted.toLocaleString('it-IT')} uomini dalla riserva.`, 'Gli uomini passano dalla riserva addestrata al reparto: nessuno viene creato dal nulla.');
    }

    if (input.action === 'reequip') {
      const equipmentId = (input.equipmentId || rifleEquipmentId()).trim();
      if (!isKnownEquipment(equipmentId)) throw new Error(`equipment_unknown: «${equipmentId}» non è nel catalogo`);
      if (landOnly && isAirOrStrategicEquipment(equipmentId)) {
        return blocked(
          'Aeromobili e missili strategici restano nel loro deposito: non sono dotazione di un reparto di terra.',
          'Nessun pezzo trasferito.',
          'La partita è nata col bootstrap del player: l’aria resta in Aeronautica e i missili nel deposito esistente.',
        );
      }
      const isIndividual = equipmentId === rifleEquipmentId();
      const required = isIndividual ? unitRifleRequirement(unit, epoch) : null;
      const assigned = equipmentQuantity(unit.equipment, equipmentId);
      const depot = this.depotUnits(polityId);
      const inDepot = equipmentQuantity(depot, equipmentId);
      if (required === null && input.quantity === undefined) throw new Error(`unit_invalid: quantity obbligatoria per «${equipmentId}»`);
      const missing = required === null
        ? Math.max(0, Math.round(Number(input.quantity) || 0))
        : Math.max(0, required - assigned);
      const wanted = Math.min(missing, inDepot);
      const label = equipmentById(equipmentId)?.name || equipmentId;
      if (missing <= 0) return blocked(`Dotazione già completa: ${assigned.toLocaleString('it-IT')} pezzi assegnati.`, 'Nessun pezzo trasferito.', 'La dotazione del reparto è già quella d\'epoca.');
      if (wanted <= 0) return blocked(`Deposito senza «${label}»: non c\'è nulla da assegnare.`, 'Nessun pezzo trasferito.', 'I pezzi si costruiscono o si comprano: il deposito è ciò che esiste davvero.');
      const transfer = transferEquipment({ depot, assigned: unit.equipment, items: [{ equipmentId, quantity: wanted }] });
      if (!transfer) return blocked('Deposito insufficiente per il trasferimento.', 'Nessun pezzo trasferito.', 'Il deposito è ciò che esiste davvero.');
      // Il reparto ha cambiato dotazione: l'ancora iniziale del bootstrap si
      // sposta verso 1 **in proporzione** ai pezzi ricevuti (`share` della
      // dotazione d'organico). Nessun pezzo mosso ⇒ ancora invariata.
      const next = this.refreshUnit({
        ...releaseReadinessAnchor(unit, this.equipmentShare(unit, epoch, equipmentId, wanted)),
        equipment: transfer.assigned, updatedDate: this.ctx.currentDate(),
      }, epoch);
      push(`${label} del reparto`, assigned, equipmentQuantity(transfer.assigned, equipmentId), 'numero');
      if (required !== null) push('Copertura armi individuali', required > 0 ? assigned / required * 100 : 100, required > 0 ? equipmentQuantity(transfer.assigned, equipmentId) / required * 100 : 100, 'pct', 95, 80);
      push(`Deposito · ${label}`, inDepot, equipmentQuantity(transfer.depot, equipmentId), 'numero');
      push('Prontezza', unit.readiness * 100, next.readiness * 100, 'pct', 80, 60);
      const partial = wanted < missing ? ` (parziale: mancano ancora ${(missing - wanted).toLocaleString('it-IT')} pezzi)` : '';
      const outcome = finish(next, snapshot.units.map(item => (item.id === unit.id ? next : item)), `Assegnati ${wanted.toLocaleString('it-IT')} × ${label} a «${next.name}»${partial}.`, 'Il pezzo passa dal deposito al reparto: deposito + assegnato resta il totale nazionale.');
      if (!input.dryRun) this.saveArsenal(polityId, transfer.depot);
      return outcome;
    }

    if (input.action === 'reconstitute') {
      // PR3 — **ricostituzione** di un reparto: gli uomini dalla riserva
      // addestrata (`transferMenToArmy`) e i fucili dal deposito
      // (`transferEquipment`), in **una sola** azione. Nessun motore nuovo e
      // nessuna seconda economia: è l'orchestrazione delle due primitive che
      // esistono già, con la contabilità conservata (riserva ↓ = reparto ↑,
      // deposito ↓ = assegnato ↑).
      const front = unit.frontId ? snapshot.fronts.find(item => String(item.id) === String(unit.frontId)) : null;
      const engaged = Boolean(front && String(front.status) !== 'closed');
      const inReserve = (unit.order ?? UNIT_ORDER_DEFAULT) === 'reserve';
      if (unit.status === 'destroyed') {
        return blocked(
          "Reparto distrutto: l'identità è storia. Per una nuova forza serve una nuova formazione (`raiseFormation`). ",
          'Nessuna ricostituzione.',
          'Un reparto distrutto non torna con lo stesso id.',
        );
      }
      // Sul fronte non si ricostituisce un reparto schierato: o è fuori dal
      // fronte, o è in riserva. I rinforzi già ammessi dal modello restano.
      if (engaged && !inReserve) {
        return blocked(
          `Il reparto è schierato sul ${front?.name ?? 'fronte'}: la ricostituzione completa si fa fuori dal fronte (o in riserva).`,
          'Nessuna ricostituzione.',
          'Sul fronte valgono le regole del fronte: `reinforce` e `reequip` restano disponibili con le loro regole.',
        );
      }
      const menPerFormation = unitEstablishmentPersonnel(unit, epoch);
      const missingMen = Math.max(0, menPerFormation - Math.round(nonNegative(unit.personnel)));
      const availableMen = Math.max(0, Math.floor(manpower.availableReserve));
      const men = Math.min(missingMen, availableMen);
      const equipmentId = (input.equipmentId || rifleEquipmentId()).trim();
      if (!isKnownEquipment(equipmentId)) throw new Error(`equipment_unknown: «${equipmentId}» non è nel catalogo`);
      if (landOnly && isAirOrStrategicEquipment(equipmentId)) {
        return blocked(
          'Aeromobili e missili strategici restano nel loro deposito: non sono dotazione di un reparto di terra.',
          'Nessuna ricostituzione.',
          'La partita è nata col bootstrap del player: l’aria resta in Aeronautica e i missili nel deposito esistente.',
        );
      }
      const isIndividual = equipmentId === rifleEquipmentId();
      const required = isIndividual ? unitRifleRequirement(unit, epoch) : null;
      const assigned = equipmentQuantity(unit.equipment, equipmentId);
      const depot = this.depotUnits(polityId);
      const inDepot = equipmentQuantity(depot, equipmentId);
      if (required === null && input.quantity === undefined) throw new Error(`unit_invalid: quantity obbligatoria per «${equipmentId}»`);
      const missingPieces = required === null
        ? Math.max(0, Math.round(Number(input.quantity) || 0))
        : Math.max(0, required - assigned);
      const pieces = Math.min(missingPieces, inDepot);
      if (missingMen <= 0 && missingPieces <= 0) {
        return blocked("Reparto già completo: organico e dotazione sono quelli d'epoca.", 'Nessuna ricostituzione.', "Non c'è nulla da ricostituire.");
      }
      if (men <= 0 && pieces <= 0) {
        return blocked(
          availableMen <= 0 && inDepot <= 0
            ? "Né riserva addestrata né deposito: non c'è nulla da assegnare."
            : "Non c'è nulla da assegnare con le scorte disponibili.",
          'Nessuna ricostituzione.',
          'Uomini dalla riserva addestrata, pezzi dal deposito: nessuno dei due viene creato dal nulla.',
        );
      }
      let menApplied = 0;
      let piecesApplied = 0;
      if (men > 0 && personnel) {
        const transferred = transferMenToArmy(personnel, men, doctrine);
        if (transferred) {
          menApplied = men;
          personnelAfter = transferred;
        }
      }
      let nextEquipment = unit.equipment || {};
      let nextDepot = depot;
      if (pieces > 0) {
        const transfer = transferEquipment({ depot, assigned: nextEquipment, items: [{ equipmentId, quantity: pieces }] });
        if (transfer) {
          piecesApplied = pieces;
          nextEquipment = transfer.assigned;
          nextDepot = transfer.depot;
        }
      }
      if (menApplied <= 0 && piecesApplied <= 0) {
        return blocked('Ricostituzione non applicabile: riserva e deposito non hanno nulla da trasferire.', 'Nessuna ricostituzione.', 'Le primitive esistenti non hanno trovato nulla da spostare: nessun aggiornamento a metà.');
      }
      const label = equipmentById(equipmentId)?.name || equipmentId;
      if (menApplied > 0) {
        push('Uomini del reparto', unit.personnel, Math.round(nonNegative(unit.personnel)) + menApplied, 'numero');
        push('Organico', menPerFormation > 0 ? nonNegative(unit.personnel) / menPerFormation * 100 : 100, menPerFormation > 0 ? (Math.round(nonNegative(unit.personnel)) + menApplied) / menPerFormation * 100 : 100, 'pct', 95, 60);
        push('Riserva addestrata', manpower.availableReserve, Math.max(0, manpower.availableReserve - menApplied), 'numero');
      }
      if (piecesApplied > 0) {
        push(`${label} del reparto`, assigned, equipmentQuantity(nextEquipment, equipmentId), 'numero');
        if (required !== null) push('Copertura armi individuali', required > 0 ? assigned / required * 100 : 100, required > 0 ? equipmentQuantity(nextEquipment, equipmentId) / required * 100 : 100, 'pct', 95, 80);
        push(`Deposito · ${label}`, inDepot, equipmentQuantity(nextDepot, equipmentId), 'numero');
      }
      // L'ancora si sposta solo per i **pezzi** ricevuti: i soli uomini non
      // cambiano la dotazione del reparto (e una ricostituzione che non muove
      // pezzi non deve rilasciare il tetto del bootstrap).
      const next = this.refreshUnit({
        ...releaseReadinessAnchor(unit, this.equipmentShare(unit, epoch, equipmentId, piecesApplied)),
        personnel: Math.round(nonNegative(unit.personnel)) + menApplied,
        equipment: nextEquipment,
        updatedDate: this.ctx.currentDate(),
      }, epoch);
      push('Prontezza', unit.readiness * 100, next.readiness * 100, 'pct', 80, 60);
      const nextUnits = snapshot.units.map(item => (item.id === unit.id ? next : item));
      const nextPersonnel = personnelAfter ?? personnel;
      const note = `Ricostituito «${next.name}»: ${menApplied.toLocaleString('it-IT')} uomini dalla riserva e ${piecesApplied.toLocaleString('it-IT')} × ${label} dal deposito.`;
      const why = 'Uomini e pezzi passano dalle scorte nazionali al reparto: nulla viene creato (riserva ↓ = reparto ↑, deposito ↓ = assegnato ↑). Riserva, reparti e deposito si scrivono in una sola transazione; le viste derivate si aggiornano dopo il commit e non possono far fallire un\'azione già persistita.';
      if (input.dryRun) {
        // Anteprima: nessuna scrittura, nessuna cache (né strumenti né arsenale).
        return {
          applied: false,
          action: input.action,
          unitId: next.id,
          unitName: next.name,
          armyId: next.armyId,
          armyName: snapshot.armies.find(item => String(item.id) === String(next.armyId))?.name ?? army?.name ?? null,
          blocked: false,
          blockedReason: null,
          rows,
          unit: next,
          regionName: next.regionName,
          note,
          why,
        };
      }
      // **Validazione atomica e persistenza atomica**: le tre authority canoniche
      // (riserva, reparti, arsenale) si scrivono in una sola transazione strict.
      // Un errore qui fa rollback e **rilancia**: nessuna cache viene toccata, il
      // chiamante non può credere riuscita una scrittura parziale.
      militaryPersistenceRepository.reconstitute({
        gameId: this.ctx.gameId,
        polityId,
        ...(nextPersonnel ? { personnel: nextPersonnel as unknown as Record<string, unknown> } : {}),
        units: nextUnits.map(item => ({ id: item.id, data: item as unknown as Record<string, unknown> })),
        arsenal: nextDepot,
        turn: this.ctx.currentTurn(),
        date: this.ctx.currentDate(),
      });
      // Solo **dopo** il commit riuscito: cache canonica dello store, aggregato
      // delle armate (derivato: la somma dei reparti appena persistiti) e cache
      // del deposito. `commit canonico + refresh derivato best-effort`: queste
      // operazioni non sono la verità (il database lo è) e **non possono**
      // trasformare un'azione applicata in un errore API — se falliscono, la
      // prossima lettura rilegge dal database e riconcilia il derivato.
      try {
        store.adoptPersisted({ ...(nextPersonnel ? { personnel: nextPersonnel } : {}), units: nextUnits });
        // Il deposito è già nel database dal commit: qui si allinea la cache.
        this.arsenals.set(polityId, nextDepot);
      } catch (error) {
        // Il **commit è avvenuto**: qui si è rotto solo il derivato (armate,
        // oggetti regione, cache). Per non servire cache **miste** (RAM nuova a
        // metà, arsenale vecchio) si invalidano le due cache: la prossima lettura
        // rilegge dal database, che è l'authority.
        //
        //   COMMIT FALLITO                     → rollback · throw · nessun `applied`
        //   REFRESH DERIVATO FALLITO (post-commit) → niente rollback · cache
        //                                            invalidate · `applied: true`
        store.invalidate();
        this.arsenals.delete(polityId);
        console.warn('[MilitaryService] Refresh derivato della ricostituzione non applicato (commit già persistito):', error);
      }
      return {
        applied: true,
        action: input.action,
        unitId: next.id,
        unitName: next.name,
        armyId: next.armyId,
        armyName: snapshot.armies.find(item => String(item.id) === String(next.armyId))?.name ?? army?.name ?? null,
        blocked: false,
        blockedReason: null,
        rows,
        unit: next,
        regionName: next.regionName,
        note,
        why,
      };
    }

    if (input.action === 'transfer') {
      if (unit.status === 'destroyed') {
        return blocked('Reparto distrutto: non può ricevere ordini di trasferimento.', 'Nessuno spostamento.', 'Un reparto distrutto resta una riga storica e non viene rimesso in movimento.');
      }
      if (unit.status === 'retreating') {
        return blocked('Reparto in ritirata: deve completare il rally prima di un trasferimento strategico.', 'Nessuno spostamento.', 'Ritirata da combattimento e trasferimento volontario restano due percorsi distinti.');
      }
      const regions = this.ctx.playerRegions?.() || [];
      const target = input.regionId ? regions.find(region => String(region.id) === String(input.regionId)) : undefined;
      if (!target) throw new Error(`region_unknown: «${input.regionId ?? ''}» non è una regione del paese`);
      if (String(unit.regionId || '') === String(target.id)) return blocked(`Il reparto è già in ${target.name}.`, 'Nessuno spostamento.', 'Un reparto si sposta in un\'altra regione, non dentro la propria.');
      // MILITARY/WARFRONT INTEGRITY P1-3: il movimento ha una **geografia**.
      // Il percorso passa solo per province controllate dal paese (i `borders`
      // reali della mappa, nessun secondo grafo): senza percorso non c'è
      // trasferimento, e la distanza (numero di tratte) entra nel costo.
      const owner = polityId;
      const path = friendlyRegionPath({
        fromRegionId: String(unit.regionId || ''),
        toRegionId: String(target.id),
        owner,
        regions: regions.map(region => ({ id: String(region.id), owner: region.owner ?? owner, borders: region.borders ?? [] })),
      });
      if (!path) {
        return blocked(
          `Nessun percorso territoriale controllato fra ${unit.regionName || 'la regione di partenza'} e ${target.name}.`,
          'Nessuno spostamento.',
          'Il reparto si muove via terra solo attraverso province del paese: un percorso che attraversa territorio ostile non esiste.',
        );
      }
      const hops = regionHops(path);
      const before = this.ctx.resourceStock(polityId);
      const cost = movementCost(before, hops);
      const payment = payMovement(before, cost);
      const duration = movementDuration({
        hops,
        motorized: cost.motorized,
        advancedLogistics: before.technologies.includes('logistica_avanzata'),
      });
      const estimatedArrivalDate = addDays(this.ctx.currentDate(), duration.totalDays);
      const pathNames = path.map(regionId => regions.find(region => String(region.id) === String(regionId))?.name || regionId);
      movementImpact = {
        path: [...path],
        pathNames,
        hops,
        daysPerHop: duration.daysPerHop,
        totalDays: duration.totalDays,
        estimatedArrivalDate,
      };
      // L'identità e la posizione fisica non cambiano all'ordine: cambia solo lo
      // stato persistente di marcia. Il costo viene pagato qui, una volta sola.
      const next: MilitaryUnitState = {
        ...unit,
        frontId: null,
        mapDeployment: { regionId: path[0] },
        movement: {
          path: [...path],
          targetRegionId: String(target.id),
          targetRegionName: target.name || null,
          startedDate: this.ctx.currentDate(),
          pathIndex: 0,
          daysPerHop: duration.daysPerHop,
          remainingDaysToNextHop: duration.daysPerHop,
          totalHops: hops,
          estimatedArrivalDate,
          motorized: cost.motorized,
          lastAdvancedDate: null,
        },
        updatedDate: this.ctx.currentDate(),
      };
      push('Distanza (tratte)', 0, hops, 'numero');
      push('Giorni per tratta', 0, duration.daysPerHop, 'numero');
      push('Durata stimata', 0, duration.totalDays, 'numero');
      push('Cibo (scorte)', before.food, payment.stock.food, 'numero');
      push('Carburante (scorte)', before.fuel, payment.stock.fuel, 'numero');
      push('Cassa', before.money, payment.stock.money, 'mld');
      const why = `${cost.motorized ? 'Movimento meccanizzato' : 'Movimento appiedato'}: percorso e costo vengono dai motori esistenti (\`friendlyRegionPath\`, \`movementCost\`, \`payMovement\`). Il costo è pagato una sola volta all'ordine; il reparto raggiunge una provincia soltanto quando trascorre il relativo tempo di marcia.`;
      const shortage = payment.covered ? '' : ` Scorte insufficienti: ${payment.shortages.join('; ')}.`;
      const note = `«${next.name}» inizia il trasferimento da ${unit.regionName || pathNames[0]} verso ${target.name}: ${hops} ${hops === 1 ? 'tratta' : 'tratte'}, arrivo stimato ${estimatedArrivalDate}.${shortage}`;
      return finish(next, snapshot.units.map(item => (item.id === unit.id ? next : item)), note, why, payment.stock);
    }

    const targetArmy = input.armyId
      ? snapshot.armies.find(item => String(item.id) === String(input.armyId))
      : undefined;
    if (!targetArmy) throw new Error(`army_unknown: «${input.armyId ?? ''}» non è un\'armata dello stato`);
    if (String(targetArmy.id) === String(unit.armyId)) return blocked(`Il reparto è già in ${targetArmy.name}.`, 'Nessuno spostamento.', 'Un reparto appartiene a una sola armata.');
    // MILITARY/WARFRONT INTEGRITY P1-1: **l'id del reparto è immutabile**.
    // `reassign` è un cambio di catena di comando, non un movimento: cambia solo
    // `armyId`. Posizione, nome, uomini, pezzi, ordine e fronte restano quelli
    // del reparto; `unitIdFor` si usa solo alla nascita di un reparto nuovo.
    const next = {
      ...unit,
      armyId: targetArmy.id,
      updatedDate: this.ctx.currentDate(),
    };
    const nextUnits = snapshot.units.map(item => (item.id === unit.id ? next : item));
    const sumOf = (armyId: string) => aggregateArmyFromUnits(
      snapshot.armies.find(item => String(item.id) === String(armyId)) ?? targetArmy,
      nextUnits.filter(item => String(item.armyId) === String(armyId)),
    );
    const from = sumOf(unit.armyId);
    const to = sumOf(targetArmy.id);
    push(`Reparti · ${army?.name || 'armata di partenza'}`, army?.formations ?? 0, from.formations, 'numero');
    push(`Uomini · ${army?.name || 'armata di partenza'}`, army?.personnel ?? 0, from.personnel, 'numero');
    push(`Reparti · ${targetArmy.name}`, targetArmy.formations, to.formations, 'numero');
    push(`Uomini · ${targetArmy.name}`, targetArmy.personnel, to.personnel, 'numero');
    // P1-2: nessun reparto «in formazione» inventato dal livello della mappa.
    // L'armata di partenza resta la **somma** dei suoi reparti persistiti, e il
    // numero dichiarato dall'oggetto della mappa non li rigenera.
    const note = `«${next.name}» passa a ${targetArmy.name}. Il reparto mantiene il suo id, la sua posizione e i suoi uomini: le due armate restano la somma dei loro reparti.`;
    return finish(next, nextUnits, note, 'Uomini, pezzi e fabbisogni seguono il reparto: le due armate sono la somma dei loro reparti.');
  }

  /** Regioni del mondo (per gli oggetti concreti e per il «dopo» del motore). */
  private worldRegions(): WorldStateRegion[] {
    const polityId = this.ctx.playerPolityId();
    // I fatti della provincia (popolazione, PIL, potenza militare) sono quelli
    // veri: la proiezione del motore deve vedere la stessa nazione, con i
    // reparti in più, non una nazione impoverita.
    return (this.ctx.playerRegions?.() || []).map(region => ({
      id: region.id,
      owner: polityId,
      population: region.population || 0,
      gdp: region.gdp || 0,
      militaryPower: region.militaryPower || 0,
      coastal: region.coastal,
      objects: region.objects,
    }));
  }

  /**
   * Dove finisce il nuovo reparto: l'armata scelta o la prima provincia della
   * nazione; il nome di un'armata nuova segue la numerazione di quelle in campo.
   */
  private formationTarget(
    armyId: string | null | undefined,
    name: string | undefined,
    regions: Array<{ id: string; name?: string; objects?: OperationalRegion['objects'] }>,
  ): { regionId: string; regionName: string; armyName: string; armyId: string | null } {
    const objects = regions.flatMap(region => (region.objects || [])
      .filter(object => object.type === 'army' || object.type === 'battalion')
      .map(object => ({ region, object })));
    const existing = armyId ? objects.find(item => String(item.object.id) === String(armyId)) : undefined;
    if (existing) {
      return {
        regionId: existing.region.id,
        regionName: existing.region.name || '',
        armyName: String(existing.object.name || 'Armata'),
        armyId: String(existing.object.id),
      };
    }
    const fallback = regions[0];
    return {
      regionId: fallback?.id || '',
      regionName: fallback?.name || '',
      armyName: name?.trim() || `${objects.length + 1}ª Armata`,
      armyId: null,
    };
  }

  /** Opzioni del motore per la proiezione dei conti (epoca dello scenario). */
  private worldStateOptions(): WorldStateOptions {
    if (this.ctx.worldStateOptions) return this.ctx.worldStateOptions();
    const start = this.ctx.worldStartDate?.() || this.ctx.currentDate();
    return { modernFacts: start.startsWith('2024-'), startDate: start,
      initialProfiles: countryInitialProfiles.list(this.ctx.gameId) };
  }

  /** Arsenale della polity: cache → DB → seed dal suo esercito di partenza. */
  arsenalUnits(polityId: string): Record<string, number> {
    const cached = this.arsenals.get(polityId);
    if (cached) return cached;
    try {
      const stored = arsenalRepository.get(this.ctx.gameId, polityId);
      if (stored) {
        this.arsenals.set(polityId, stored.units);
        return stored.units;
      }
    } catch (error) {
      console.warn('[GameSession] Lettura arsenale non disponibile:', error);
    }
    const account = this.ctx.initialAccounts()[polityId];
    const forces = Math.max(0, account?.forces || 0);
    const mobilized = Math.max(0, account?.mobilized || 0);
    // Dotazione di partenza dalla **dottrina d'epoca**: armi individuali per i
    // reparti (più il sovrappiù dei richiamati) e mezzi di mobilità solo se
    // l'epoca li prevede — un mondo del 1815 non nasce con i corazzati.
    const profile = countryInitialProfiles.get(this.ctx.gameId, polityId);
    // Missing depot ≠ permission to refill an already-live army from initial
    // facts. An empty persisted depot above is also authoritative.
    const hasLiveMilitary = operationalObjectRepository.list(this.ctx.gameId).some(row =>
      (row.kind === 'personnel' && String(row.id) === String(polityId))
      || (row.kind === 'unit' && String(row.data.polityId) === String(polityId))
      || (row.kind === 'ship' && String(polityId) === String(this.ctx.playerPolityId())),
    );
    const units = hasLiveMilitary ? {} : profile
      ? Object.fromEntries(Object.entries(profile.military.equipmentProfile)
        .filter(([id, quantity]) => equipmentById(id) && nonNegative(quantity) > 0)
        .map(([id, quantity]) => [id, Math.round(nonNegative(quantity))]))
      : arsenalSeedUnits(this.epoch(), forces, mobilized);
    this.saveArsenal(polityId, units);
    return units;
  }

  /** Allinea la cache a un deposito già persistito con una transazione esterna. */
  adoptArsenal(polityId: string, units: Record<string, number>): void {
    this.arsenals.set(String(polityId), { ...units });
  }

  /** Restore/rewind: il DB è cambiato, nessun arsenale RAM del futuro sopravvive. */
  invalidateArsenalCache(): void {
    this.arsenals.clear();
  }

  /**
   * Attrito sull'arsenale **nazionale** della polity: reparti + deposito.
   *
   * La conquista di una provincia consuma equipaggiamento del vincitore; dopo
   * il bootstrap del paese i pezzi stanno (anche) nei reparti, quindi leggere
   * il solo deposito renderebbe l'attrito gratuito. La stessa
   * `combatAttrition` di catalogo è applicata ai reparti della polity (una sola
   * authority: `OperationalStateStore.attritUnits`, ordine stabile per id) e poi
   * al deposito: nessun pezzo inventato e nessun reparto di un'altra polity
   * toccato. Restituisce i pezzi perduti.
   *
   * Ordine dei due passaggi: **prima i reparti**, poi il deposito. La prima
   * lettura dello store può seminare il paese e riscrivere il deposito
   * (`saveDepotUnits`): misurare il deposito prima del seed perderebbe l'attrito
   * appena applicato.
   */
  applyArsenalAttrition(polityId: string, intensity: number): number {
    const store = this.operational();
    let lost = 0;
    if (store) {
      try {
        lost += store.attritUnits({ polityId, intensity, date: this.ctx.currentDate() }).lost;
      } catch (error) {
        console.warn('[MilitaryService] Attrito sui reparti non applicato:', error);
      }
    }
    const depot = this.depotUnits(polityId);
    const fromDepot = combatAttrition(depot, intensity);
    if (fromDepot.lost > 0) this.saveArsenal(polityId, fromDepot.units);
    return lost + fromDepot.lost;
  }

  saveArsenal(polityId: string, units: Record<string, number>): void {
    this.arsenals.set(polityId, units);
    try {
      arsenalRepository.upsert(this.ctx.gameId, polityId, units, this.ctx.currentTurn(), this.ctx.currentDate());
    } catch (error) {
      console.warn('[GameSession] Impossibile salvare l’arsenale:', error);
    }
  }

  /**
   * Capacità industriale e tecnologica di una polity. `account` è il conto del
   * **periodo** che si sta lavorando: in un salto lungo lo snapshot corrente è
   * il conto dell'ultimo mese e non quello del mese che si chiude.
   */
  private nationCapacity(polityId = this.ctx.playerPolityId(), account?: NationalAccount): NationCapacity {
    const current = account ?? this.ctx.accounts()[polityId];
    const stock = this.ctx.resourceStock(polityId);
    return {
      factories: Math.max(0, current?.factories || 0),
      ports: Math.max(0, current?.ports || 0),
      universities: Math.max(0, current?.universities || 0),
      technologies: stock.technologies,
      money: stock.money,
      weapons: stock.weapons,
      credit: creditHeadroom(stock, current),
      endowment: naturalResourcesFor(polityId),
    };
  }

  /**
   * Arsenale, risorse naturali, capacità industriale e catalogo completo con la
   * fattibilità di costruzione/acquisto per ogni voce.
   */
  getArsenal() {
    const polityId = this.ctx.playerPolityId();
    const capacity = this.nationCapacity(polityId);
    // `units` resta il **totale nazionale** (compatibilità con la UI e con i
    // consumatori): deposito + assegnato agli oggetti. Le due parti sono
    // esposte separatamente (`stockpile`, `assigned`).
    const units = this.nationalUnits(polityId);
    const stockpile = this.depotUnits(polityId);
    const assigned = this.operational()?.assignedEquipment() ?? {};
    const account = this.ctx.accounts()[polityId];
    const combatFactor = arsenalCombatFactor(units, Number(account?.forces || 0) + Number(account?.mobilized || 0));
    const endowment = capacity.endowment;
    const lines = describeArsenal(units).map(line => ({
      id: line.equipment.id,
      name: line.equipment.name,
      domain: line.equipment.domain,
      domainLabel: DOMAIN_INFO[line.equipment.domain].label,
      category: line.equipment.category,
      quality: line.equipment.quality,
      tier: line.equipment.tier,
      quantity: line.quantity,
      // Che cos'è: scheda descrittiva statica + contributo alla forza.
      role: line.equipment.role,
      description: line.equipment.description,
      specs: line.equipment.specs,
      strength: equipmentStrength(line.equipment.id, line.quantity),
    }));
    const totalStrength = arsenalStrength(units);
    const enrichedLines = lines.map(line => ({
      ...line,
      // Quanto pesa questa voce sul totale: rende leggibile il «×37».
      sharePct: totalStrength > 0 ? Math.round((line.strength / totalStrength) * 1000) / 10 : 0,
    }));
    const catalog = EQUIPMENT_CATALOG.map(equipment => {
      const option = procurementOption(equipment, capacity);
      return {
        ...equipment,
        canBuild: option.canBuild,
        canBuy: option.canBuy,
        buildCostMln: option.buildCostMln,
        buyCostMln: option.buyCostMln,
        resourceFactor: option.resourceFactor,
        reasons: option.reasons,
      };
    });
    const stock = this.ctx.resourceStock(polityId);
    const needs = this.effectiveNeeds(account);
    const epoch = this.epoch();
    const { manpower } = this.manpowerOf(polityId, epoch);
    const coverage = equipmentCoverage({
      units,
      manpower,
      epoch,
      // I porti sono geografia: senza sbocco al mare la categoria navale non
      // entra nel fabbisogno. Dato assente ≠ zero: il filtro scatta solo su 0.
      ports: account?.ports,
    });
    const readiness = this.readinessOf(polityId, {
      coverage,
      fuel: { stock: stock.fuel, need: needs.fuel },
      weapons: { stock: stock.weapons, need: needs.weapons },
      qualityIndex: arsenalQualityIndex(units),
      manpower,
    });
    const industrial = this.industrialCapacity(polityId, capacity);
    return {
      polityId,
      units,
      /** Deposito: pezzi in magazzino, non assegnati ad alcun oggetto. */
      stockpile,
      /** Equipaggiamento assegnato alle armate e alle navi. */
      assigned,
      strength: totalStrength,
      qualityIndex: arsenalQualityIndex(units),
      combatFactor,
      baseMilitaryPower: Math.round(Number(account?.militaryPower || 0)),
      effectiveMilitaryPower: Math.round(Number(account?.militaryPower || 0) * combatFactor * 10) / 10,
      lines: enrichedLines,
      /** Legenda dei domini: cosa sono e quanto pesano nella forza. */
      domains: (Object.keys(DOMAIN_INFO) as Array<keyof typeof DOMAIN_INFO>)
        .map(domain => ({ domain, ...DOMAIN_INFO[domain] })),
      naturalResources: endowment,
      naturalResourcesText: describeEndowment(endowment),
      // Dottrina militare strutturale: epoca, uomini, dotazioni, prontezza,
      // capacità industriale. **Regole del motore**: la UI le mostra soltanto.
      epoch,
      epochLabel: MILITARY_EPOCH_LABEL[epoch],
      establishment: establishmentFor(epoch).map(entry => ({
        category: entry.id,
        label: entry.label,
        // Le categorie a quota di personale (armi individuali) non hanno una
        // dotazione «per reparto»: la UI mostra la quota d'epoca del personale.
        perFormation: entry.perFormation ?? null,
        perMobilized: entry.perMobilized ?? entry.perFormation ?? null,
        personnelSharePct: entry.demand?.kind === 'personnel_share'
          ? Math.round(individualWeaponShareFor(epoch) * 1000) / 10
          : null,
        demand: entry.demand?.kind ?? 'per_formation',
        weight: entry.weight,
        source: entry.source,
        basis: entry.basis,
      })),
      manpower,
      /** Reparti in forma strutturata: la UI li organizza senza leggere testo. */
      unitDetails: this.militaryUnits()
        .filter(unit => String(unit.polityId) === String(polityId))
        .map(unit => ({
          id: unit.id, name: unit.name, armyId: unit.armyId, personnel: unit.personnel,
          establishmentPersonnel: unit.establishmentPersonnel ?? null, equipment: unit.equipment,
          regionId: unit.regionId, regionName: unit.regionName, status: unit.status,
          order: unit.order ?? UNIT_ORDER_DEFAULT, frontId: unit.frontId ?? null,
          moving: Boolean(unit.movement),
        })),
      /** Uomini per dominio: terra (attivi), marina (equipaggi), aria (equipaggi di volo). */
      personnel: {
        land: Math.round(this.operational()?.personnel().activePersonnel ?? manpower.activePersonnel),
        navy: Math.round(this.operational()?.personnel().shipCrew ?? 0),
        air: 0,
      },
      coverage,
      readiness,
      industrialCapacity: industrial,
      // OP-OBJECTS: la sala di governo. Oggetti concreti e catene, derivati dai
      // fatti del motore. Un solo fetch con l'arsenale: nessuna chiamata extra.
      objects: this.getOperatingPicture(),
      debt: Math.round(debtOf(this.ctx.resourceStock(polityId)) * 100) / 100,
      creditLimit: creditLimit(account),
      production: this.getProduction(industrial.overflowFactor),
      capacity: {
        factories: capacity.factories,
        ports: capacity.ports,
        universities: capacity.universities,
        money: capacity.money,
        weapons: capacity.weapons,
        credit: capacity.credit || 0,
        technologies: capacity.technologies,
      },
      catalog,
    };
  }

  /**
   * Costruisce (`build`) o importa (`buy`) equipaggiamento militare.
   *
   * - L'**acquisto** all'estero è immediato: consegna subito, pagando il
   *   sovrapprezzo.
   * - La **costruzione** apre un ordine con percentuale di completamento: si
   *   paga all'avvio, la consegna arriva a lavori finiti e può subire ritardi o
   *   difetti.
   * - Se la cassa non basta si va **a debito** entro il tetto di credito
   *   (60% del PIL nominale); oltre il tetto la spesa è rifiutata.
   */
  procureEquipment(mode: 'build' | 'buy', equipmentId: string, quantity = 1) {
    const polityId = this.ctx.playerPolityId();
    const equipment = equipmentById(equipmentId);
    if (!equipment) throw new Error(`equipment_unknown: ${equipmentId}`);
    const qty = Math.max(1, Math.floor(Number(quantity) || 1));
    // Il tetto è una guardia di sanità: con la scala **unitaria** delle armi
    // individuali un riarmo completo può superare di slancio il vecchio tetto
    // di mille «lotti»; cassa e credito restano il vero limite economico.
    if (qty > MAX_PROCUREMENT_QUANTITY) throw new Error('equipment_quantity_invalid');
    if (mode !== 'build' && mode !== 'buy') throw new Error('procurement_mode_invalid');
    const account = this.ctx.accounts()[polityId];
    const capacity = this.nationCapacity(polityId);
    const option = procurementOption(equipment, capacity);
    // Senza **nessun** impianto non si costruisce nulla: meglio rifiutare
    // l'ordine che aprirlo e lasciarlo fermo per sempre.
    if (mode === 'build' && this.industrialCapacity(polityId, capacity).total === 0) {
      throw new Error('build_unavailable: nessuna capacità industriale disponibile (nessuna fabbrica, porto o ateneo)');
    }
    if (mode === 'build' && !option.canBuild) {
      if (option.reasons.some(reason => reason.includes('credito'))) {
        throw new Error('credit_exhausted: cassa e credito insufficienti (debito al limite)');
      }
      throw new Error(`build_unavailable: ${option.reasons.join('; ') || 'capacità insufficienti'}`);
    }
    if (mode === 'buy' && !option.canBuy) {
      throw new Error('credit_exhausted: cassa e credito insufficienti (debito al limite)');
    }
    const unitCostMln = mode === 'build' ? option.buildCostMln : option.buyCostMln;
    const spentMln = unitCostMln * qty;
    const spentMld = spentMln / 1000;
    const stock = this.ctx.resourceStock(polityId);
    const financing = financePurchase(stock, account, spentMld);
    if (!financing.ok) throw new Error('credit_exhausted: debito al limite del tetto');
    const nextStock: ResourceStock = {
      ...stock,
      money: Math.round((stock.money - spentMld) * 1000) / 1000,
      weapons: mode === 'build' ? Math.max(0, stock.weapons - equipment.weaponsCost * qty) : stock.weapons,
    };
    this.ctx.saveResourceStock(polityId, nextStock);
    const financedMln = Math.round(financing.debtUsed * 1000);
    const debtMld = debtOf(nextStock);

    if (mode === 'buy') {
      const units = { ...this.arsenalUnits(polityId) };
      units[equipmentId] = (units[equipmentId] || 0) + qty;
      this.saveArsenal(polityId, units);
      // OP-OBJECTS PERSISTENT: un acquisto immediato è una consegna in
      // magazzino... ma uno **scafo** comprato entra in servizio come nave reale,
      // con il suo equipaggio. Il totale nazionale non cambia: lo scafo esce dal
      // deposito e vive nella nave.
      if (equipment.domain === 'mare') {
        this.putShipsInService({ equipmentId, name: equipment.name, quantity: qty, depot: units });
      }
      const national = this.nationalUnits(polityId);
      return {
        mode, equipmentId, name: equipment.name, quantity: qty, spentMln,
        financedMln, debtMld, complete: true, units: national, strength: arsenalStrength(national),
      };
    }

    const order = this.startProductionOrder(equipmentId, qty, spentMln);
    const units = this.nationalUnits(polityId);
    return {
      mode, equipmentId, name: equipment.name, quantity: qty, spentMln,
      financedMln, debtMld, complete: false, units, strength: arsenalStrength(units), order,
    };
  }

  /** Libera l'impianto che aveva in lavorazione l'ordine (fine corsa). */
  private releaseFacility(order: ProductionOrder): void {
    const store = this.operational();
    if (!store || !order.facilityId) return;
    try {
      const facilities = store.facilities().map(facility => facility.id === order.facilityId
        ? { ...facility, activeOrders: facility.activeOrders.filter(id => id !== order.id) }
        : facility);
      store.saveFacilities(facilities);
    } catch (error) {
      console.warn('[MilitaryService] Rilascio impianto non riuscito:', error);
    }
  }

  /**
   * Mette in servizio gli scafi appena consegnati: nasce una **nave** con il suo
   * equipaggio (uomini presi dalla riserva) e lo scafo esce dal deposito. Se la
   * riserva non basta, la nave resta senza equipaggio e il bollettino lo dice.
   */
  private putShipsInService(input: {
    equipmentId: string;
    name: string;
    quantity: number;
    depot: Record<string, number>;
  }): string[] {
    const store = this.operational();
    const order = { equipmentId: input.equipmentId, name: input.name } as ProductionOrder;
    const delivered = Math.max(0, Math.round(nonNegative(input.quantity)));
    const depotAfterDeposit = input.depot;
    if (!store || delivered <= 0) return [];
    const bulletins: string[] = [];
    const polityId = this.ctx.playerPolityId();
    const epoch = this.epoch();
    const { doctrine, personnel } = this.manpowerOf(polityId, epoch);
    const equipment = equipmentById(order.equipmentId);
    try {
      const snapshot = store.snapshot();
      const crewPerShip = Math.max(0, Math.round(nonNegative(EQUIPMENT_CREW[order.equipmentId])));
      const existing = snapshot.ships.filter(ship => ship.equipmentId === order.equipmentId).length;
      const ships = [...snapshot.ships];
      const fleets = [...snapshot.fleets];
      let fleet = fleets.find(item => item.name.includes(equipment?.category || '')) ?? null;
      if (!fleet) {
        fleet = {
          id: `fleet-${polityId}-${fleets.length + 1}`,
          name: `${fleets.length + 1}ª Flotta — ${equipment?.category || 'navale'}`,
          shipIds: [],
          createdDate: this.ctx.currentDate(),
          legacyDerived: false,
        };
        fleets.push(fleet);
      }
      const fleetId = fleet.id;
      const newShips: typeof ships = [];
      for (let i = 0; i < delivered; i += 1) {
        const index = existing + i + 1;
        const ship = {
          id: `ship-${polityId}-${order.equipmentId}-${index}`,
          name: delivered > 1 ? `${equipment?.name || order.name} ${index}ª` : (equipment?.name || order.name),
          equipmentId: order.equipmentId,
          fleetId,
          crew: crewPerShip,
          monthlyFuel: round3(Math.max(0.02, crewPerShip * 0.004)),
          ammunition: {} as Record<string, number>,
          status: 'operational' as const,
          portId: null,
          regionId: null,
          createdDate: this.ctx.currentDate(),
          legacyDerived: false,
        };
        newShips.push(ship);
        ships.push(ship);
      }
      // Gli scafi escono dal **deposito**: deposito + assegnato = totale nazionale.
      const depot = { ...depotAfterDeposit };
      const hulls = nonNegative(depot[order.equipmentId]);
      if (hulls <= delivered) delete depot[order.equipmentId];
      else depot[order.equipmentId] = hulls - delivered;
      let personnelAfter = personnel;
      if (personnel) {
        const crewTotal = crewPerShip * delivered;
        const next = crewTotal > 0 ? transferCrewToShip(personnel, crewTotal, doctrine) : { ...personnel };
        if (next) {
          personnelAfter = next;
        } else {
          for (const ship of newShips) ship.crew = 0;
          bulletins.push(`⚠️ ${delivered} × ${equipment?.name || order.name} in servizio senza equipaggio: la riserva addestrata non ha ${crewTotal.toLocaleString('it-IT')} marinai disponibili.`);
        }
      }
      store.saveShips(ships);
      store.saveFleets(fleets.map(item => item.id === fleetId
        ? { ...item, shipIds: [...item.shipIds, ...newShips.map(ship => ship.id)] }
        : item));
      if (personnelAfter) store.savePersonnel(personnelAfter);
      this.saveArsenal(polityId, depot);
      bulletins.push(`⚓ ${delivered} × ${equipment?.name || order.name} in servizio nella ${fleet.name}.`);
    } catch (error) {
      console.warn('[MilitaryService] Messa in servizio delle navi non riuscita:', error);
      bulletins.push('⚠️ Scafi consegnati al deposito: messa in servizio non riuscita.');
    }
    return bulletins;
  }

  /**
   * Contesto produttivo di un periodo. `account` è il conto nazionale di **quel**
   * periodo: senza di esso si ripiegava sullo snapshot corrente, cioè — nei salti
   * lunghi — sul conto dell'ultimo mese invece che su quello del mese lavorato
   * (instabilità, tensione e infrastrutture sono quelle del periodo).
   */
  private productionContext(account?: NationalAccount): ProductionContext {
    const current = account ?? this.ctx.accounts()[this.ctx.playerPolityId()];
    const stock = this.ctx.resourceStock(this.ctx.playerPolityId());
    return {
      factories: Math.max(0, current?.factories || 0),
      ports: Math.max(0, current?.ports || 0),
      universities: Math.max(0, current?.universities || 0),
      stability: Number(current?.stability ?? 50),
      socialTension: Number(current?.socialTension ?? 0),
      technologies: stock.technologies,
    };
  }

  /** Apre un ordine di produzione: il costo è già stato pagato all'avvio. */
  private startProductionOrder(equipmentId: string, quantity: number, spentMln: number): ProductionOrder {
    const equipment = equipmentById(equipmentId)!;
    const id = `ord-${shortId(8)}`;
    const order: ProductionOrder = {
      id,
      equipmentId,
      name: equipment.name,
      domain: equipment.domain,
      quantity,
      progress: 0,
      spentMln,
      startedTurn: this.ctx.currentTurn(),
      startedDate: this.ctx.currentDate(),
      status: 'in_progress',
      note: '',
      qualityLoss: 0,
      updatedDate: this.ctx.currentDate(),
      // L'ordine è assegnato **a un impianto reale**, in modo deterministico:
      // non è più una rotazione decisa a ogni lettura della scheda.
      facilityId: this.assignFacilityFor(equipment.domain, id),
    };
    this.saveProductionOrder(order);
    return order;
  }

  /**
   * Impianto a cui assegnare una nuova lavorazione: navale ⇒ cantiere, terra ⇒
   * fabbrica, ricerca ⇒ ateneo. Deterministico (id più basso con meno lavoro).
   */
  private assignFacilityFor(domain: string, orderId: string): string | null {
    const store = this.operational();
    if (!store) return null;
    try {
      const facilities = store.facilities();
      const pool = facilities.filter(facility => domain === 'mare'
        ? facility.kind === 'shipyard'
        : facility.kind !== 'shipyard' && facility.kind !== 'mine' && facility.kind !== 'research_center');
      const candidates = pool.length > 0 ? pool : facilities.filter(facility => facility.kind !== 'mine');
      if (candidates.length === 0) return null;
      const sorted = [...candidates].sort((a, b) =>
        (a.activeOrders.length - b.activeOrders.length) || String(a.id).localeCompare(String(b.id)));
      const chosen = sorted[0];
      const next = facilities.map(facility => facility.id === chosen.id
        ? { ...facility, activeOrders: [...facility.activeOrders, orderId] }
        : facility);
      store.saveFacilities(next);
      return chosen.id;
    } catch (error) {
      console.warn('[MilitaryService] Assegnazione impianto non riuscita:', error);
      return null;
    }
  }

  /** Ordini di produzione del giocatore, per API e dossier. */
  getProduction(overflowFactor = 1) {
    const context = this.productionContext();
    const orders = this.playerProductionOrders()
      .slice()
      .sort((a, b) => {
        const rank = (order: ProductionOrder) => order.status === 'in_progress' ? 0 : 1;
        return rank(a) - rank(b) || a.startedTurn - b.startedTurn;
      })
      .map(order => this.withOrderEta(order, context, overflowFactor));
    return { orders, inProgress: orders.filter(order => order.status === 'in_progress').length };
  }

  /**
   * Data di consegna prevista dal ritmo reale della linea: si ricalcola a ogni
   * lettura, così un imprevisto sposta la data invece di nasconderla. Se
   * l'impianto che ospita l'ordine è fermo o senza materiali, la consegna è
   * **sospesa** (`null`): una data inventata sarebbe peggio di nessuna data.
   */
  private withOrderEta(order: ProductionOrder, context: ProductionContext, overflowFactor = 1): ProductionOrder {
    if (order.status !== 'in_progress') return order;
    const equipment = equipmentById(order.equipmentId);
    const factor = this.facilityMaterialFactor(order);
    const rate = equipment ? productionRate(equipment, context) * overflowFactor * factor : 0;
    if (rate <= 0) return { ...order, expectedDate: null };
    const months = Math.max(0, (100 - order.progress) / rate);
    return { ...order, expectedDate: addDays(this.ctx.currentDate(), Math.round(months * 30)) };
  }

  /**
   * Fattore **materiale** dell'impianto che ospita l'ordine (0…1): capacità
   * della linea × disponibilità reale dei materiali. Un ordine senza impianto
   * (partita legacy) o senza store non ha vincoli oggettuali: fattore 1.
   */
  private facilityMaterialFactor(order: ProductionOrder, factors?: Record<string, number>): number {
    if (!order.facilityId) return 1;
    // Se il periodo porta con sé il **passaggio di allocazione** (tick del
    // mondo) si usa quello: ricalcolarlo dopo il prelievo dei materiali
    // leggerebbe un silo già vuoto e l'ordine si fermerebbe mentre l'impianto
    // ha appena lavorato a pieno regime (OP-OBJECTS TIME-STEP).
    const declared = factors?.[order.facilityId];
    if (typeof declared === 'number' && Number.isFinite(declared)) {
      return Math.max(0, Math.min(1, declared));
    }
    const store = this.operational();
    if (!store) return 1;
    try {
      return Math.max(0, Math.min(1, store.facilityFactor(order.facilityId)));
    } catch {
      return 1;
    }
  }

  private playerProductionOrders(): ProductionOrder[] {
    if (!this.productionLoaded) {
      try {
        for (const order of productionRepository.list(this.ctx.gameId)) this.productionOrders.set(order.id, order);
      } catch (error) {
        console.warn('[GameSession] Lettura ordini di produzione non disponibile:', error);
      }
      this.productionLoaded = true;
    }
    return [...this.productionOrders.values()];
  }

  private saveProductionOrder(order: ProductionOrder): void {
    this.productionOrders.set(order.id, order);
    try {
      productionRepository.upsert(this.ctx.gameId, order);
    } catch (error) {
      console.warn('[GameSession] Impossibile salvare l’ordine di produzione:', error);
    }
  }

  /** Avanza gli ordini di produzione del giocatore e consegna a lavori finiti. */
  advanceProduction(
    days: number, account?: NationalAccount, factors?: Record<string, number>, notices?: ProductionNotices,
    temporal?: { stepDate?: string },
  ): string[] {
    if (this.ctx.isStrictGame() || days <= 0) return [];
    const polityId = this.ctx.playerPolityId();
    const bulletins: string[] = [];
    // Deduplica: un anno di sospensione non produce dodici messaggi identici.
    // `notices` è condiviso da tutti i periodi dello stesso salto: senza di esso
    // ogni periodo aprirebbe il proprio registro e il messaggio tornerebbe.
    const report = notices ?? createProductionNotices();
    const seen = report.seen;
    const state = report.state;
    const push = (line: string) => {
      if (seen.has(line)) return;
      seen.add(line);
      bulletins.push(line);
    };
    // OP-OBJECTS TIME-STEP: gli ordini avanzano a **periodi materiali**, come il
    // magazzino. Il fattore dell'impianto (capacità × materiali) si ricalcola a
    // ogni periodo: non è il fattore del primo giorno moltiplicato per sei mesi.
    const steps = splitMaterialPeriod(days);
    // Data dell'ultimo giorno del blocco dichiarata dal chiamante (il tick
    // materiale passa la data del periodo). I periodi interni sono i giorni che
    // la precedono, quindi `advanceProduction(90)` e tre chiamate da 30 giorni
    // vedono le **stesse** date — e gli stessi tiri.
    const endDate = temporal?.stepDate ?? this.ctx.currentDate();
    let elapsed = 0;
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      elapsed += step;
      const stepDate = steps.length === 1 ? endDate : addDays(endDate, elapsed - days);
      const orders = this.playerProductionOrders().filter(order => order.status === 'in_progress');
      if (orders.length === 0) continue;
      const context = this.productionContext(account);
      // Capacità industriale del periodo: se la domanda supera le linee
      // disponibili, il lavoro avanza più lentamente per tutti (stesso fattore
      // per ogni ordine aperto in quel periodo).
      const capacity = this.industrialCapacity(polityId, this.nationCapacity(polityId, account));
      if (capacity.blocked) {
        // Nessuna linea e lavoro da fare: non si avanza di un punto e non si
        // inventa un ritmo del 25%. Gli ordini restano aperti, in attesa.
        push('🏭 Produzione bloccata: nessuna capacità industriale disponibile — nessuna linea di lavorazione. Le consegne restano ferme finché non si costruiscono impianti.');
        break;
      }
      const months = (step / 30) * capacity.overflowFactor;
      if (capacity.saturated) {
        push(`🏭 Industria satura: ${capacity.demand} linee richieste su ${capacity.total} disponibili — la produzione avanza al ${Math.round(capacity.overflowFactor * 100)}% del ritmo.`);
      }
      for (const order of orders) {
        // L'impianto che ospita l'ordine deve essere operativo **e** avere i
        // materiali: se il fattore è zero la lavorazione non avanza di un punto.
        // Nel primo periodo si riusa il passaggio di allocazione del tick.
        const materialFactor = this.facilityMaterialFactor(order, index === 0 ? factors : undefined);
        const working = materialFactor > 0 ? 'attiva' : 'sospesa';
        const previous = state.get(order.id);
        state.set(order.id, working);
        // Il messaggio di sospensione compare al **cambio di stato**: dodici
        // periodi fermi restano una riga sola.
        if (working === 'sospesa') {
          if (previous !== 'sospesa') {
            push(`🏭 ${order.name}: lavorazione sospesa — l'impianto assegnato è fermo o senza materiali. La consegna prevista è sospesa.`);
          }
          continue;
        }
        // OP-OBJECTS SEED-DETERMINISM: il tiro dipende dalla **data** del
        // periodo, non dal turno (che dentro un salto non cambia) né dal numero
        // di chiamate: sei mesi tirano sei dadi diversi, e un salto unico tira
        // gli stessi dadi di sei turni separati.
        const seed = productionRollSeed({ orderId: order.id, date: stepDate });
        const result = advanceOrder(order, context, months * materialFactor, seed);
        if (result.completed) {
          const units = { ...this.arsenalUnits(polityId) };
          units[order.equipmentId] = (units[order.equipmentId] || 0) + result.delivered;
          this.saveArsenal(polityId, units);
          this.releaseFacility(order);
          productionRepository.remove(this.ctx.gameId, order.id);
          this.productionOrders.delete(order.id);
          const defect = result.order.qualityLoss > 0 ? ` (${Math.round(result.order.qualityLoss)}% difettose)` : '';
          push(`🏭 Produzione completata: ${result.delivered}/${order.quantity} × ${order.name}${defect}.`);
          // OP-OBJECTS PERSISTENT: gli scafi consegnati **entrano in servizio** come
          // navi reali, con il loro equipaggio preso dalla riserva addestrata.
          if (equipmentById(order.equipmentId)?.domain === 'mare' && result.delivered > 0) {
            for (const line of this.putShipsInService({
              equipmentId: order.equipmentId, name: order.name, quantity: result.delivered, depot: units,
            })) push(line);
          }
        } else if (result.failed) {
          this.releaseFacility(order);
          productionRepository.remove(this.ctx.gameId, order.id);
          this.productionOrders.delete(order.id);
          push(`⚠️ Produzione fallita: ${order.name} — ${result.order.note}.`);
        } else {
          // `updatedDate` segue il periodo vissuto: la data non si inventa, è
          // quella del substep appena lavorato.
          const stamped = result.order.updatedDate === stepDate
            ? result.order
            : { ...result.order, updatedDate: stepDate };
          this.saveProductionOrder(stamped);
          if (result.setbackPct > 0) {
            push(`⚠️ ${order.name}: imprevisto in produzione, avanzamento ${Math.round(result.order.progress)}% (−${result.setbackPct}%).`);
          }
        }
      }
    }
    return bulletins;
  }
}
