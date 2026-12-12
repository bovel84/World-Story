/**
 * World Story — P1 Forze: bootstrap credibile del giocatore
 * =======================================================
 * Funzioni **pure** per il solo bootstrap **non-strict del giocatore**. Non
 * toccano il percorso NPC, i mondi strict (i cui inventari authored possiedono
 * già l'inizializzazione) né i salvataggi già materializzati: quelli restano su
 * `equipBootstrapForces` e sulle regole di sempre. Un mondo `authored` in
 * economia legacy non ha un inventario militare separato: passa da qui e
 * conserva conteggi, uomini e deposito con la stessa invariante.
 *
 * Tre responsabilità, tutte deterministiche:
 *
 *  1. **Profili di terra distinti**: uomini, organico autorizzato, mezzi e
 *     prontezza non sono più la copia uniforme dello stesso reparto. I totali
 *     del profilo (uomini, pezzi, prontezza media ponderata) restano esatti,
 *     con arrotondamenti a maggior resto e ordine stabile degli id.
 *  2. **Aria e missili fuori dal carico di terra**: gli aeromobili (catalogo
 *     `aria`/`droni`) e i missili strategici del catalogo (`domain: missili`)
 *     restano nel **deposito esistente**. Non vengono copiati, scartati o
 *     fittati a terra. Nessun nuovo silo, squadriglia o persona viene creato.
 *  3. **Sedi plausibili dal seed**: capitale, alias italiani conosciuti e
 *     popolazione, poi potenza e id. La provincia sbagliata presente nello
 *     scenario viene evitata **in lettura/scrittura di partita**, senza
 *     modificare il file dello scenario.
 *
 * Le etichette dei profili sono regole dichiarate di questa simulazione, non
 * dati storici: servono a rendere i reparti diversi e verificabili, non a
 * descrivere un ordine di battaglia reale.
 */
import type { MilitaryEpoch } from './MilitaryDoctrine';
import { hasPlaceAlias } from './DisplayAliases';
import {
  ARMOURED_BRIGADE_TANKS,
  bootstrapEquipmentGroup,
  bootstrapGroupBlock,
  equipmentQuantity,
  rifleEquipmentId,
  transferEquipment,
  unitManoeuvreQualifier,
  unitManoeuvreType,
  unitNameFor,
  unitNumberOf,
  unitReadiness,
  unitRifleRequirement,
  unitStatusFromCoverage,
  type ArmyOperationalState,
  type MilitaryUnitState,
  type SeedRegion,
} from './OperationalState';

export type PlayerBootstrapScope = 'player';

export interface PlayerForcesBootstrapInput {
  /** Reparti **appena materializzati** (equipaggiamento vuoto) del player. */
  units: readonly MilitaryUnitState[];
  epoch: MilitaryEpoch;
  /** Deposito esistente: qui vivono anche gli aerei e i missili strategici. */
  depot: Record<string, number>;
  /** Province possedute dal giocatore (già filtrate per proprietario). */
  regions?: readonly SeedRegion[];
  /**
   * Codice paese/ISO del giocatore: serve a decidere se un alias italiano è
   * pertinente. Non si deduce dal nome della provincia.
   */
  countryId?: string;
  /** Prontezza dichiarata dal profilo in scala 0…1; assente = nessuna ancora. */
  readinessTarget?: number;
  /**
   * Stato dichiarato dall'armata di origine, per id. I reparti appena
   * materializzati nascono `forming` perché non hanno ancora fucili: dopo
   * l'assegnazione lo stato va ricalcolato sulla **dichiarazione dell'armata**,
   * come nel bootstrap storico, non sulla fotografia pre-assegnazione.
   */
  declaredStatusById?: Readonly<Record<string, ArmyOperationalState['status']>>;
  /** Data del bootstrap: inizio della convergenza dell'ancora. */
  date?: string;
  /**
   * Scope esplicito: solo il bootstrap del giocatore usa questo modulo.
   * Obbligatorio perché NPC, strict e salvataggi materializzati non devono
   * poter imboccare per errore le regole nuove.
   */
  scope: PlayerBootstrapScope;
}

export interface PlayerForcesBootstrapResult {
  units: MilitaryUnitState[];
  depot: Record<string, number>;
}

const nonNegative = (value: unknown): number => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

/**
 * Profilo di ripartizione dichiarato (non un dato storico): dà ai reparti
 * uomini, organico autorizzato e mezzi **diversi** senza sorteggi. L'ordine è
 * stabile rispetto all'id del reparto, quindi due bootstrap identici danno lo
 * stesso risultato.
 */
const DISTRIBUTION_LADDER = [1.08, 0.94, 1.04, 0.98, 1.10, 0.92, 1.06, 1.00] as const;

const personnelWeight = (index: number): number =>
  DISTRIBUTION_LADDER[index % DISTRIBUTION_LADDER.length];
const establishmentWeight = (index: number): number =>
  DISTRIBUTION_LADDER[(index + 3) % DISTRIBUTION_LADDER.length];
const equipmentWeight = (index: number): number =>
  0.85 + 0.05 * ((index * 3) % 7);

/**
 * Riparto intero a **maggior resto**: la somma è esattamente `total`, nessun
 * numero casuale e nessun pareggio ambiguo (a parità di resto vince l'indice).
 */
function allocateWeighted(total: number, weights: readonly number[]): number[] {
  const count = weights.length;
  const target = Math.max(0, Math.round(nonNegative(total)));
  if (count === 0) return [];
  if (target === 0) return new Array(count).fill(0);
  const safe = weights.map(weight => Math.max(0, Number.isFinite(weight) ? weight : 0));
  const sum = safe.reduce((acc, value) => acc + value, 0);
  if (sum <= 0) return new Array(count).fill(0);
  const exact = safe.map(weight => target * weight / sum);
  const values = exact.map(value => Math.floor(value));
  let remaining = target - values.reduce((acc, value) => acc + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let slot = 0; remaining > 0 && slot < order.length; slot += 1) {
    values[order[slot].index] += 1;
    remaining -= 1;
  }
  return values;
}

/**
 * Riparto **proporzionale** a pesi reali (gli uomini): i valori restano
 * frazionari, ma la somma è **esattamente** il totale dichiarato. La correzione
 * di virgola mobile va sull'ultimo reparto con uomini, quindi nessun totale
 * cambia; i valori non vengono quantizzati a 3 decimali perché il totale
 * canonico è già conservato e la quantizzazione sposterebbe di una milliunità
 * i confronti sui totali arrotondati (vedi `military-warfront-integrity` #35).
 */
function allocateProportional(total: number, weights: readonly number[]): number[] {
  const count = weights.length;
  if (count === 0) return [];
  const safeTotal = Math.max(0, Number.isFinite(total) ? total : 0);
  const safe = weights.map(weight => Math.max(0, Number.isFinite(weight) ? weight : 0));
  const sum = safe.reduce((acc, value) => acc + value, 0);
  if (sum <= 0) return new Array(count).fill(0);
  const values = safe.map(weight => safeTotal * weight / sum);
  const last = [...safe.keys()].reverse().find(index => safe[index] > 0) ?? count - 1;
  values[last] += safeTotal - values.reduce((acc, value) => acc + value, 0);
  return values;
}

/** Se il totale basta, nessun reparto nasce a zero uomini. */
function ensurePositive(values: number[], total: number): number[] {
  if (total < values.length) return values;
  const zero = values.findIndex(value => value <= 0);
  if (zero < 0) return values;
  const donor = values.reduce((best, value, index) => (value > values[best] ? index : best), 0);
  if (values[donor] <= 1) return values;
  values[donor] -= 1;
  values[zero] += 1;
  return ensurePositive(values, total);
}

/** Aeromobili del catalogo: dominio `aria` o droni non navali. */
export function isAirClassEquipment(equipmentId: string): boolean {
  return bootstrapEquipmentGroup(equipmentId) === 'airSupport';
}

/**
 * Missili **strategici** del catalogo (`domain: missili`): non sono dotazione
 * organica di una formazione di terra. L'artiglieria e i lanciarazzi restano
 * invece artiglieria (categoria del catalogo, non dominio missili).
 */
export function isStrategicMissileEquipment(equipmentId: string): boolean {
  return bootstrapEquipmentGroup(equipmentId) === 'missiles';
}

/**
 * Sedi del bootstrap: capitale verificata dal seed, poi popolazione, poi alias
 * italiano (solo per regioni del paese del giocatore, letto da un codice/ISO,
 * non dal nome), potenza dichiarata e infine id. L'ordinamento è totale e
 * stabile; non inventa nomi né modifica le regioni.
 */
export function rankBootstrapRegions(regions: readonly SeedRegion[], countryId?: string): SeedRegion[] {
  const normalizedCountry = (value?: string | null): string => String(value ?? '').trim().toUpperCase();
  const isItaly = (value?: string | null): boolean => {
    const code = normalizedCountry(value);
    return code === 'ITA' || code === 'IT' || code === 'ITALY';
  };
  // `countryId` assente = lettura neutra: nessun alias viene applicato per nome.
  const aliasesAllowed = isItaly(countryId);
  const rank = (region: SeedRegion): [number, number, number, number, string] => [
    region.isCapital ? 1 : 0,
    Math.max(0, Number(region.population) || 0),
    aliasesAllowed && isItaly(region.country) && hasPlaceAlias(region.name) ? 1 : 0,
    Math.max(0, Number(region.militaryPower) || 0),
    String(region.id),
  ];
  return [...regions].sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    for (let index = 0; index < 4; index += 1) {
      if (left[index] !== right[index]) return Number(right[index]) - Number(left[index]);
    }
    return String(left[4]).localeCompare(String(right[4]));
  });
}

/**
 * Sedi assegnate **solo** ai reparti senza una provincia canonica verificata:
 * una per posto, in ordine di priorità del seed. I reparti di un'armata
 * mappata tengono la loro provincia.
 */
function placementFor(
  units: readonly MilitaryUnitState[],
  regions: readonly SeedRegion[],
  countryId?: string,
): Map<string, SeedRegion> {
  const verified = new Set(regions.map(region => String(region.id)));
  const homeless = units.filter(unit => !unit.regionId || !verified.has(String(unit.regionId)));
  const ranked = rankBootstrapRegions(regions, countryId);
  const placement = new Map<string, SeedRegion>();
  if (ranked.length === 0) return placement;
  homeless.forEach((unit, index) => placement.set(String(unit.id), ranked[index % ranked.length]));
  return placement;
}

export function bootstrapPlayerForces(input: PlayerForcesBootstrapInput): PlayerForcesBootstrapResult {
  const ordered = [...input.units].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (ordered.length === 0) return { units: [], depot: { ...(input.depot || {}) } };
  const epoch = input.epoch;
  const date = input.date;
  const rifleId = rifleEquipmentId();
  let depot = { ...(input.depot || {}) };
  const bags = new Map<string, Record<string, number>>(
    ordered.map(unit => [String(unit.id), { ...(unit.equipment || {}) }]),
  );

  // ── 1. Uomini e organico autorizzato: totali esatti, profili distinti ─────
  const totalMen = Math.round(ordered.reduce((sum, unit) => sum + nonNegative(unit.personnel), 0));
  const totalEstablishment = Math.round(ordered.reduce(
    (sum, unit) => sum + nonNegative(unit.establishmentPersonnel ?? unit.personnel), 0,
  ));
  const men = ensurePositive(allocateWeighted(totalMen, ordered.map((_, index) => personnelWeight(index))), totalMen);
  const establishment = ensurePositive(
    allocateWeighted(totalEstablishment, ordered.map((_, index) => establishmentWeight(index))),
    totalEstablishment,
  );

  // ── 2. Armi individuali: fino al fabbisogno, con riparto a maggior resto ──
  const rifleRequirement = ordered.map((unit, index) => unitRifleRequirement(
    { ...unit, establishmentPersonnel: establishment[index] },
    epoch,
  ));
  const rifleBudget = Math.min(equipmentQuantity(depot, rifleId), rifleRequirement.reduce((sum, value) => sum + value, 0));
  const rifleShares = allocateWeighted(rifleBudget, rifleRequirement);
  const issue = (equipmentId: string, quantity: number, unitId: string): number => {
    const budget = Math.min(Math.max(0, Math.round(quantity)), equipmentQuantity(depot, equipmentId));
    if (budget <= 0) return 0;
    const bag = bags.get(unitId)!;
    const transfer = transferEquipment({
      depot,
      assigned: bag,
      items: [{ equipmentId, quantity: budget }],
    });
    if (!transfer) return 0;
    depot = transfer.depot;
    bags.set(unitId, transfer.assigned);
    return budget;
  };
  ordered.forEach((unit, index) => {
    const wanted = Math.min(rifleShares[index], rifleRequirement[index]);
    if (wanted > 0) issue(rifleId, wanted, String(unit.id));
  });

  // ── 3. Mezzi di terra: profili distinti, aria e missili nel deposito ─────
  const crewOf = (bag: Record<string, number>): number => Object.entries(bag)
    .filter(([id]) => id !== rifleId)
    .reduce((sum, [, quantity]) => sum + nonNegative(quantity), 0);
  const menOf = new Map(ordered.map((unit, index) => [String(unit.id), men[index]]));
  const weights = ordered.map((_, index) => equipmentWeight(index));
  const unitIds = ordered.map(unit => String(unit.id));
  /** Assegna `quantity` pezzi a tutte le formazioni, rispettando la capienza. */
  const issueWeighted = (equipmentId: string, quantity: number): void => {
    const shares = allocateWeighted(quantity, weights);
    unitIds.forEach((unitId, index) => {
      const bag = bags.get(unitId)!;
      const room = Math.max(0, (menOf.get(unitId) ?? 0) - crewOf(bag));
      const pieces = Math.min(shares[index], room, equipmentQuantity(depot, equipmentId));
      if (pieces > 0) issue(equipmentId, pieces, unitId);
    });
  };

  const equipmentIds = Object.keys(depot).sort((a, b) => a.localeCompare(b));
  const tankIds = equipmentIds.filter(equipmentId => bootstrapEquipmentGroup(equipmentId) === 'armoredMobility');
  // Carri: stessa regola dichiarata del bootstrap storico — prima la quota
  // organica diffusa, poi brigate corazzate a blocchi interi dal solo surplus.
  // L'epoca che non dichiara la categoria non li diffonde: restano in deposito.
  const tankDemand = bootstrapGroupBlock(epoch, 'armoredMobility');
  if (tankDemand !== null && tankIds.length > 0) {
    const tankTotal = tankIds.reduce((sum, equipmentId) => sum + equipmentQuantity(depot, equipmentId), 0);
    const organic = Math.min(tankTotal, Math.round(tankDemand * ordered.length));
    let organicLeft = organic;
    for (const equipmentId of tankIds) {
      if (organicLeft <= 0) break;
      const pieces = Math.min(organicLeft, equipmentQuantity(depot, equipmentId));
      if (pieces <= 0) continue;
      issueWeighted(equipmentId, pieces);
      organicLeft -= pieces;
    }
    const surplus = tankTotal - organic;
    const brigades = Math.min(ordered.length, Math.floor(surplus / ARMOURED_BRIGADE_TANKS));
    for (let brigade = 0; brigade < brigades; brigade += 1) {
      const unitId = unitIds[brigade];
      let missing = ARMOURED_BRIGADE_TANKS;
      for (const equipmentId of tankIds) {
        if (missing <= 0) break;
        const before = equipmentQuantity(depot, equipmentId);
        if (before <= 0) continue;
        const budget = Math.min(missing, before);
        const bag = bags.get(unitId)!;
        const room = Math.max(0, (menOf.get(unitId) ?? 0) - crewOf(bag));
        const pieces = Math.min(budget, room);
        if (pieces > 0) issue(equipmentId, pieces, unitId);
        missing -= pieces;
      }
    }
  }
  for (const equipmentId of equipmentIds) {
    if (equipmentId === rifleId) continue;
    const group = bootstrapEquipmentGroup(equipmentId);
    // Aria e missili strategici restano nel deposito esistente; le voci che non
    // sono dotazione di terra (marina, armi individuali, catalogo ignoto)
    // restano dove sono. Nessun pezzo viene copiato o scartato.
    if (group === null || group === 'armoredMobility') continue;
    if (group === 'airSupport' || group === 'missiles') continue;
    // Guardia d'epoca: se la dottrina non dichiara il gruppo, i pezzi restano
    // in deposito (nessun fucile d'ordinanza diventa artiglieria per caso).
    if (bootstrapGroupBlock(epoch, group) === null) continue;
    issueWeighted(equipmentId, equipmentQuantity(depot, equipmentId));
  }

  // ── 4. Fabbisogni mensili proporzionali agli uomini, totale conservato ──
  const needsTotals = (['fuel', 'weapons', 'food'] as const).map(key =>
    ordered.reduce((sum, unit) => sum + nonNegative(unit.monthlyNeeds?.[key]), 0));
  const needsShares = needsTotals.map(total => allocateProportional(total, men));

  // ── 5. Stato, nome, sede e prontezza ─────────────────────────────────────
  const regions = input.regions ?? [];
  const regionById = new Map(regions.map(region => [String(region.id), region]));
  const placement = placementFor(ordered, regions, input.countryId);
  const target = input.readinessTarget === undefined
    ? undefined
    : Math.max(0, Math.min(1, Number(input.readinessTarget)));
  const prepared = ordered.map((unit, index) => {
    const bag = bags.get(String(unit.id))!;
    const establishmentPersonnel = establishment[index];
    const required = unitRifleRequirement({ ...unit, establishmentPersonnel }, epoch);
    const assigned = equipmentQuantity(bag, rifleId);
    const declared: ArmyOperationalState['status'] = input.declaredStatusById?.[String(unit.id)]
      ?? (unit.status === 'destroyed' || unit.status === 'retreating' ? 'operational' : unit.status);
    const status = unit.status === 'destroyed' || unit.status === 'retreating'
      ? unit.status
      : unitStatusFromCoverage({ assigned, required, declared });
    // Una provincia mappata e **verificata** è la sede canonica dell'armata:
    // non si sposta. Solo i reparti senza sede (o con una sede non più
    // controllata) ricevono una provincia dal seed.
    const canonical = unit.regionId ? regionById.get(String(unit.regionId)) : undefined;
    const placed = canonical ?? placement.get(String(unit.id));
    const withMen: MilitaryUnitState = {
      ...unit,
      personnel: men[index],
      establishmentPersonnel,
      equipment: bag,
      monthlyNeeds: {
        fuel: needsShares[0][index],
        weapons: needsShares[1][index],
        food: needsShares[2][index],
      },
      status,
      readiness: 0,
      updatedDate: date ?? unit.updatedDate,
      ...(placed
        ? { regionId: placed.id, regionName: placed.name ?? null }
        : {}),
    };
    const base = withMen.name || unitNameFor(epoch, unitNumberOf(unit) || index + 1);
    const name = `${base} ${unitManoeuvreQualifier(epoch, unitManoeuvreType(withMen))}`;
    return { ...withMen, name };
  });

  // Prontezza iniziale: una sola ancora di paese, calcolata sui profili di
  // terra. La media **ponderata per uomini** torna al target dichiarato (nei
  // limiti dell'arrotondamento del motore); i reparti restano diversi fra loro.
  const baseReadiness = prepared.map(unit => unitReadiness({ unit, epoch, date }));
  const menTotal = prepared.reduce((sum, unit) => sum + unit.personnel, 0);
  const weightedBase = menTotal > 0
    ? prepared.reduce((sum, unit, index) => sum + baseReadiness[index] * unit.personnel, 0) / menTotal
    : 0;
  const rawAnchor = target !== undefined && target > 0 && weightedBase > 0 ? target / weightedBase : undefined;
  const anchor = rawAnchor !== undefined && rawAnchor < 1 - 1e-9
    ? Math.max(0, Math.min(1, rawAnchor))
    : undefined;
  const units = prepared.map(unit => {
    const next: MilitaryUnitState = anchor === undefined
      ? unit
      : {
        ...unit,
        readinessAnchor: anchor,
        ...(date ? { readinessAnchorDate: date } : {}),
      };
    return { ...next, readiness: unitReadiness({ unit: next, epoch, date }) };
  });
  return { units, depot };
}
