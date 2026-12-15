/**
 * World Story — organizzazione libera delle forze (P1 Forze)
 * =========================================================
 * Le operazioni che il giocatore chiede — **crea, rinomina, dividi, fondi,
 * sciogli, riassegna, cambia organico** — sono aritmetica di uomini, pezzi e
 * scorte. Qui sono un **piano puro** PRIMA → DOPO: nessun accesso al database,
 * nessuna scrittura, nessun numero inventato.
 *
 * Le tre authority sono le stesse del motore:
 *  - **reparti** → uomini e equipaggiamento assegnato;
 *  - **riserva addestrata** → uomini richiamabili (mai a debito);
 *  - **deposito** → pezzi in magazzino, non assegnati.
 *
 * Invarianti:
 *  - `create`: riserva ↓ = reparto ↑; deposito ↓ = assegnato ↑;
 *  - `dissolve`: riserva ↑ = reparto ↓; deposito ↑ = assegnato ↓;
 *  - `split`/`merge`/`reallocate`: nessun totale nazionale cambia.
 */
import { EQUIPMENT_CATALOG } from './MilitaryIndustry';
import type { MilitaryUnitState } from './OperationalState';

export type OrganizationOp =
  | { op: 'create'; men: number; equipment?: Record<string, number>; name?: string; regionId: string }
  | { op: 'rename'; unitId: string; name: string }
  | { op: 'split'; unitId: string; men: number; equipment?: Record<string, number>; name?: string }
  | { op: 'merge'; fromUnitId: string; intoUnitId: string }
  | { op: 'mergeMany'; unitIds: string[]; intoUnitId: string }
  | { op: 'dissolve'; unitId: string }
  | { op: 'reallocate'; fromUnitId: string; toUnitId: string; men?: number; equipment?: Record<string, number> }
  | { op: 'establishment'; unitId: string; men: number };

export interface OrganizationState {
  units: readonly MilitaryUnitState[];
  /** Pezzi in magazzino, non assegnati. */
  depot: Record<string, number>;
  /** Riserva addestrata **disponibile** (già al netto dei richiamati). */
  reserve: number;
}

export interface OrganizationContext {
  date: string;
  newUnitId: () => string;
  /** Modello del reparto nuovo (polity, armata, provincia, fabbisogni). */
  shell: MilitaryUnitState;
}

export interface OrganizationPlan {
  ok: boolean;
  blockers: string[];
  units: MilitaryUnitState[];
  depot: Record<string, number>;
  reserve: number;
  createdUnitId?: string;
  removedUnitIds: string[];
  notes: string[];
}

const integer = (value: unknown): number => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) && number > 0 ? number : 0;
};

const labelOf = (equipmentId: string): string =>
  EQUIPMENT_CATALOG.find(item => item.id === equipmentId)?.name || equipmentId;

const fmt = (value: number): string => Math.round(value).toLocaleString('it-IT');

const equipmentOf = (bag: Record<string, number> | undefined, id: string): number => integer(bag?.[id]);

const plus = (bag: Record<string, number>, id: string, amount: number): Record<string, number> =>
  ({ ...bag, [id]: equipmentOf(bag, id) + amount });

const minus = (bag: Record<string, number>, id: string, amount: number): Record<string, number> =>
  ({ ...bag, [id]: equipmentOf(bag, id) - amount });

/** Un reparto svuotato (0 uomini e 0 pezzi) non resta in elenco come riga fantasma. */
const isGhost = (unit: MilitaryUnitState): boolean =>
  integer(unit.personnel) === 0
  && Object.values(unit.equipment || {}).every(quantity => integer(quantity) === 0);

const blocked = (state: OrganizationState, blockers: string[]): OrganizationPlan => ({
  ok: false,
  blockers,
  units: [...state.units],
  depot: { ...state.depot },
  reserve: state.reserve,
  removedUnitIds: [],
  notes: [],
});

const cleanName = (value: string | undefined): string => String(value ?? '').trim().replace(/\s+/g, ' ');

const busyWith = (unit: MilitaryUnitState): string | null => {
  if (unit.movement) {
    return `«${unit.name}» è in trasferimento verso ${unit.movement.targetRegionName || unit.movement.targetRegionId}: nessuna modifica finché la marcia non finisce.`;
  }
  if (unit.status === 'destroyed') {
    return `«${unit.name}» è distrutto: non restituisce uomini né armi.`;
  }
  return null;
};

export function planOrganization(
  state: OrganizationState,
  op: OrganizationOp,
  ctx: OrganizationContext,
): OrganizationPlan {
  const find = (id: string) => state.units.find(unit => String(unit.id) === String(id)) || null;
  const shell = (): MilitaryUnitState => ({ ...ctx.shell, updatedDate: ctx.date, readiness: 0 });

  // P2 — Fusione multipla: un solo atto, un solo piano. Ogni passo è la stessa
  // fusione a due già verificata; i totali restano la somma delle parti.
  if (op.op === 'mergeMany') {
    const ids = Array.isArray(op.unitIds) ? op.unitIds : [];
    const sources = [...new Set(ids.map(String))].filter(id => id !== String(op.intoUnitId));
    if (sources.length < 1) return blocked(state, ['Seleziona almeno due reparti da fondere.']);
    let current: OrganizationState = state;
    const notes: string[] = [];
    const removedUnitIds: string[] = [];
    for (const unitId of sources) {
      const step = planOrganization(current, { op: 'merge', fromUnitId: unitId, intoUnitId: op.intoUnitId }, ctx);
      if (!step.ok) return blocked(current, step.blockers);
      current = { ...current, units: step.units, depot: step.depot, reserve: step.reserve };
      notes.push(...step.notes);
      removedUnitIds.push(...step.removedUnitIds);
    }
    // Una sola nota per l'operazione: nomi reali e totale sommato.
    const merged = current.units.find(unit => String(unit.id) === String(op.intoUnitId));
    const names = sources.map(id => state.units.find(unit => String(unit.id) === id)?.name).filter(Boolean) as string[];
    const shown = names.length > 4 ? `${names.slice(0, 4).map(name => `«${name}»`).join(', ')} e altri ${names.length - 4}` : names.map(name => `«${name}»`).join(', ');
    return {
      ok: true, blockers: [], units: [...current.units], depot: current.depot, reserve: current.reserve, removedUnitIds,
      notes: names.length === 1 ? notes : [`${names.length + 1} reparti fusi in «${merged?.name ?? op.intoUnitId}» (${shown}): ${fmt(integer(merged?.personnel))} uomini e dotazione sommati.`],
    };
  }

  if (op.op === 'create') {
    const men = integer(op.men);
    const equipment: Record<string, number> = {};
    for (const [id, quantity] of Object.entries(op.equipment || {})) {
      const amount = integer(quantity);
      if (amount > 0) equipment[id] = amount;
    }
    if (!op.regionId) return blocked(state, ['Scegli una provincia di schieramento per la nuova divisione.']);
    if (men > state.reserve) {
      return blocked(state, [`Riserva insufficiente: puoi richiamare al massimo ${fmt(state.reserve)} uomini, ne servono ${fmt(men)}.`]);
    }
    for (const [id, amount] of Object.entries(equipment)) {
      const available = equipmentOf(state.depot, id);
      if (amount > available) {
        return blocked(state, [`Deposito insufficiente per ${labelOf(id)}: ${fmt(available)} disponibili, ${fmt(amount)} richiesti.`]);
      }
    }
    if (men <= 0 && Object.keys(equipment).length === 0) {
      return blocked(state, ['Una divisione senza uomini e senza armi non esiste: assegna almeno uomini o un pezzo.']);
    }
    const name = cleanName(op.name) || `${shell().name} ${state.units.length + 1}`;
    const created: MilitaryUnitState = {
      ...shell(),
      id: ctx.newUnitId(),
      name,
      personnel: men,
      establishmentPersonnel: men,
      equipment,
      readiness: 0,
      status: men > 0 ? 'operational' : 'forming',
      updatedDate: ctx.date,
      legacyDerived: false,
      frontId: null,
      order: 'defend',
    };
    let depot = { ...state.depot };
    for (const [id, amount] of Object.entries(equipment)) depot = minus(depot, id, amount);
    return {
      ok: true,
      blockers: [],
      units: [...state.units, created],
      depot,
      reserve: state.reserve - men,
      createdUnitId: created.id,
      removedUnitIds: [],
      notes: [`Creata «${name}»: ${fmt(men)} uomini dalla riserva e ${fmt(Object.values(equipment).reduce((a, b) => a + b, 0))} pezzi dal deposito.`],
    };
  }

  if (op.op === 'rename') {
    const unit = find(op.unitId);
    if (!unit) return blocked(state, ['Reparto inesistente.']);
    const name = cleanName(op.name);
    if (name.length < 2) return blocked(state, ['Il nome della divisione deve avere almeno 2 caratteri.']);
    if (name.length > 80) return blocked(state, ['Il nome della divisione non può superare 80 caratteri.']);
    const busy = busyWith(unit);
    if (busy) return blocked(state, [busy]);
    return {
      ok: true, blockers: [], depot: { ...state.depot }, reserve: state.reserve,
      units: state.units.map(item => (String(item.id) === String(unit.id) ? { ...item, name, updatedDate: ctx.date } : item)),
      removedUnitIds: [], notes: [`«${unit.name}» ora si chiama «${name}».`],
    };
  }

  if (op.op === 'establishment') {
    const unit = find(op.unitId);
    if (!unit) return blocked(state, ['Reparto inesistente.']);
    const men = integer(op.men);
    const busy = busyWith(unit);
    if (busy) return blocked(state, [busy]);
    return {
      ok: true, blockers: [], depot: { ...state.depot }, reserve: state.reserve,
      units: state.units.map(item => (String(item.id) === String(unit.id)
        ? { ...item, establishmentPersonnel: men, updatedDate: ctx.date } : item)),
      removedUnitIds: [],
      notes: [men < integer(unit.personnel)
        ? `«${unit.name}»: organico autorizzato ${fmt(men)}, ma il reparto ha ${fmt(integer(unit.personnel))} uomini (sopra organico).`
        : `«${unit.name}»: organico autorizzato ${fmt(men)}.`],
    };
  }

  if (op.op === 'split' || op.op === 'reallocate' || op.op === 'merge' || op.op === 'dissolve') {
    const sourceId = op.op === 'split' || op.op === 'dissolve' ? op.unitId : op.op === 'reallocate' ? op.fromUnitId : op.fromUnitId;
    const targetId = op.op === 'reallocate' ? op.toUnitId : op.op === 'merge' ? op.intoUnitId : null;
    const source = find(sourceId);
    if (!source) return blocked(state, ['Reparto di partenza inesistente.']);
    const sourceBusy = busyWith(source);
    if (sourceBusy) return blocked(state, [sourceBusy]);
    const target = targetId ? find(targetId) : null;
    if (targetId && !target) return blocked(state, ['Reparto di destinazione inesistente.']);
    if (target && String(target.id) === String(source.id)) return blocked(state, ['Un reparto non può essere fuso o riassegnato con se stesso.']);
    if (target) {
      const targetBusy = busyWith(target);
      if (targetBusy) return blocked(state, [targetBusy]);
    }
    if (op.op === 'merge' && (source.frontId || target?.frontId)) {
      return blocked(state, ['Un reparto schierato sul fronte non si fonde: prima lo si ritira dal fronte.']);
    }
    if (op.op === 'dissolve' && source.frontId) {
      return blocked(state, ['Un reparto schierato sul fronte non si scioglie: prima lo si ritira dal fronte.']);
    }

    if (op.op === 'dissolve') {
      const nextUnits = state.units.filter(item => String(item.id) !== String(source.id));
      let depot = { ...state.depot };
      for (const [id, amount] of Object.entries(source.equipment || {})) {
        const pieces = integer(amount);
        if (pieces > 0) depot = plus(depot, id, pieces);
      }
      return {
        ok: true, blockers: [], units: nextUnits, depot,
        reserve: state.reserve + integer(source.personnel),
        removedUnitIds: [source.id],
        notes: [`Sciolta «${source.name}»: ${fmt(integer(source.personnel))} uomini tornano nella riserva e l’equipaggiamento nel deposito.`],
      };
    }

    if (op.op === 'merge' && target) {
      const equipment = { ...(target.equipment || {}) };
      for (const [id, amount] of Object.entries(source.equipment || {})) {
        const pieces = integer(amount);
        if (pieces > 0) equipment[id] = equipmentOf(equipment, id) + pieces;
      }
      const personnel = integer(target.personnel) + integer(source.personnel);
      const merged: MilitaryUnitState = {
        ...target,
        personnel,
        establishmentPersonnel: Math.max(personnel, integer(target.establishmentPersonnel) + integer(source.establishmentPersonnel)),
        equipment,
        updatedDate: ctx.date,
      };
      return {
        ok: true, blockers: [], depot: { ...state.depot }, reserve: state.reserve,
        units: state.units.filter(item => String(item.id) !== String(source.id))
          .map(item => (String(item.id) === String(target.id) ? merged : item)),
        removedUnitIds: [source.id],
        notes: [`«${source.name}» fusa in «${target.name}»: ${fmt(personnel)} uomini e dotazione sommati.`],
      };
    }

    if (op.op === 'merge') return blocked(state, ['Reparto di destinazione inesistente.']);

    // split / reallocate: sposta uomini e pezzi dalla fonte a un nuovo reparto o a uno esistente.
    const men = integer(op.op === 'reallocate' ? op.men : op.men);
    const movingEquipment: Record<string, number> = {};
    for (const [id, quantity] of Object.entries(op.equipment || {})) {
      const amount = integer(quantity);
      if (amount > 0) movingEquipment[id] = amount;
    }
    if (men > integer(source.personnel)) {
      return blocked(state, [`«${source.name}» ha ${fmt(integer(source.personnel))} uomini: non se ne possono spostare ${fmt(men)}.`]);
    }
    for (const [id, amount] of Object.entries(movingEquipment)) {
      const available = equipmentOf(source.equipment, id);
      if (amount > available) {
        return blocked(state, [`«${source.name}» ha ${fmt(available)} ${labelOf(id)}: non se ne possono spostare ${fmt(amount)}.`]);
      }
    }
    if (men === 0 && Object.keys(movingEquipment).length === 0) {
      return blocked(state, ['Scegli quanti uomini o quali pezzi spostare.']);
    }
    if (op.op === 'reallocate' && target) {
      if (String(source.regionId || '') !== String(target.regionId || '')) {
        return blocked(state, ['I due reparti sono in province diverse: usa Trasferisci per la marcia, oppure sposta uomini e armi dove stanno entrambi.']);
      }
      const equipment = { ...(target.equipment || {}) };
      for (const [id, amount] of Object.entries(movingEquipment)) equipment[id] = equipmentOf(equipment, id) + amount;
      const nextSource: MilitaryUnitState = {
        ...source,
        personnel: integer(source.personnel) - men,
        equipment: Object.entries(movingEquipment).reduce((bag, [id, amount]) => minus(bag, id, amount), { ...(source.equipment || {}) }),
        updatedDate: ctx.date,
      };
      const nextTarget: MilitaryUnitState = {
        ...target,
        personnel: integer(target.personnel) + men,
        establishmentPersonnel: Math.max(integer(target.establishmentPersonnel), integer(target.personnel) + men),
        equipment,
        updatedDate: ctx.date,
      };
      const removedUnitIds: string[] = [];
      let units = state.units.map(item => {
        if (String(item.id) === String(source.id)) return nextSource;
        if (String(item.id) === String(target.id)) return nextTarget;
        return item;
      });
      if (isGhost(nextSource)) {
        units = units.filter(item => String(item.id) !== String(source.id));
        removedUnitIds.push(source.id);
      }
      return {
        ok: true, blockers: [], units, depot: { ...state.depot }, reserve: state.reserve,
        removedUnitIds,
        notes: [`Riassegnati ${fmt(men)} uomini e ${fmt(Object.values(movingEquipment).reduce((a, b) => a + b, 0))} pezzi da «${source.name}» a «${target.name}».`],
      };
    }

    const childId = ctx.newUnitId();
    const childName = cleanName(op.op === 'split' ? op.name : undefined) || `${source.name} (distaccamento)`;
    const child: MilitaryUnitState = {
      ...source,
      id: childId,
      name: childName,
      personnel: men,
      establishmentPersonnel: men,
      equipment: movingEquipment,
      readiness: 0,
      updatedDate: ctx.date,
      frontId: null,
      order: 'defend',
      legacyDerived: false,
    };
    const nextSource: MilitaryUnitState = {
      ...source,
      personnel: integer(source.personnel) - men,
      equipment: Object.entries(movingEquipment).reduce((bag, [id, amount]) => minus(bag, id, amount), { ...(source.equipment || {}) }),
      updatedDate: ctx.date,
    };
    const removedUnitIds: string[] = [];
    let units = state.units.map(item => (String(item.id) === String(source.id) ? nextSource : item)).concat(child);
    const notes = [`«${source.name}» divisa: «${childName}» con ${fmt(men)} uomini e ${fmt(Object.values(movingEquipment).reduce((a, b) => a + b, 0))} pezzi.`];
    if (isGhost(nextSource)) {
      units = units.filter(item => String(item.id) !== String(source.id));
      removedUnitIds.push(source.id);
      notes.push(`«${source.name}» è rimasto svuotato e non compare più in elenco.`);
    }
    return {
      ok: true, blockers: [], units, depot: { ...state.depot }, reserve: state.reserve,
      createdUnitId: childId, removedUnitIds, notes,
    };
  }

  return blocked(state, ['Operazione non riconosciuta.']);
}
