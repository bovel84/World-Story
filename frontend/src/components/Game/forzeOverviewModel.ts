/**
 * Forze — read model dei numeri in testa (P0).
 * ============================================
 * Il modulo Forze risponde a tre domande senza aprire sottomenu:
 *  1. quanti uomini ho e quanti posso averne al massimo;
 *  2. quali armi possiedo (totale / assegnate / in deposito), missili e
 *     aeromobili compresi;
 *  3. come sono dispiegate le forze, con la prontezza spiegata.
 *
 * Nessun calcolo sostitutivo: tutto viene dal payload `/arsenal` del motore.
 * Un dato assente resta `null` e la UI non lo inventa.
 */
import type { ArsenalResponse, OperatingObjectPayload, OperatingPicturePayload } from '../../services/api';
import { airArmView, type AirArmView } from './airArm';

export interface ForzeManpower {
  land: number;
  navy: number;
  air: number;
  total: number;
  reserve: number;
  /** Tetto di richiamo simultaneo (bacino × quota d'epoca). */
  max: number;
  /** Bacino mobilitabile teorico. */
  pool: number;
  /** Quanti riservisti si possono ancora richiamare dentro il tetto. */
  headroom: number;
  overMobilized: boolean;
  /** Riempimento verso il massimo richiamabile (0–100). */
  fillPct: number;
}

export interface ForzeWeapon {
  id: string;
  label: string;
  category: string;
  domain: string;
  domainLabel: string;
  total: number;
  assigned: number;
  depot: number;
}

export type ForzeDomain = 'terra' | 'marina' | 'aeronautica';

export interface ForzeUnit {
  id: string;
  name: string;
  army: string | null;
  region: string | null;
  men: number;
  readinessPct: number | null;
  order: string | null;
  status: string;
  moving: boolean;
  composition: string | null;
}

export interface ForzeDeployed {
  land: ForzeUnit[];
  navy: { ships: number; crew: number; vessels: string[] };
  air: { aircraft: number; inDepot: number; assigned: number } | null;
}

export interface ForzeReadiness {
  pct: number;
  label: string;
  formula: string;
  drivers: Array<{ label: string; detail: string | null; tone: string }>;
}

export interface ForzeOverview {
  manpower: ForzeManpower;
  weapons: ForzeWeapon[];
  deployed: ForzeDeployed;
  readiness: ForzeReadiness | null;
  air: AirArmView | null;
  /** Domini con almeno una forza o un'arma: ordine di lettura stabile. */
  domains: Array<{ id: ForzeDomain; label: string; headline: string }>;
}

const READINESS_LABEL: Record<string, string> = {
  healthy: 'solida', stable: 'stabile', pressure: 'in pressione', fragile: 'fragile', critical: 'critica',
};

const number = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const fact = (object: OperatingObjectPayload, label: string) =>
  object.facts.find(item => item.label === label) ?? null;

/** Le armi possedute: una riga per tipo, con le tre cifre che contano. */
export function weaponsOf(arsenal: Partial<ArsenalResponse> | null | undefined): ForzeWeapon[] {
  if (!arsenal) return [];
  const catalog = new Map((arsenal.catalog ?? []).map(item => [item.id, item]));
  const domains = new Map((arsenal.domains ?? []).map(item => [item.domain, item.label]));
  const ids = new Set([
    ...Object.keys(arsenal.units ?? {}),
    ...Object.keys(arsenal.stockpile ?? {}),
    ...Object.keys(arsenal.assigned ?? {}),
  ]);
  const order: Record<string, number> = { terra: 0, aria: 0.1, droni: 0.2, mare: 1, missili: 2 };
  return [...ids]
    .map(id => {
      const item = catalog.get(id);
      const total = Math.round(number(arsenal.units?.[id]));
      const assigned = Math.round(number(arsenal.assigned?.[id]));
      const depot = Math.round(number(arsenal.stockpile?.[id]));
      return {
        id,
        label: item?.name ?? id,
        category: item?.category ?? 'Altro',
        domain: item?.domain ?? 'terra',
        domainLabel: domains.get(item?.domain ?? '') ?? item?.domain ?? 'Terra',
        total,
        assigned,
        depot,
      };
    })
    .filter(row => row.total > 0 || row.assigned > 0 || row.depot > 0)
    .sort((a, b) => (order[a.domain] ?? 0.5) - (order[b.domain] ?? 0.5)
      || a.category.localeCompare(b.category, 'it')
      || a.label.localeCompare(b.label, 'it'));
}

export interface ForzeWeaponGroup {
  domainLabel: string;
  weapons: ForzeWeapon[];
}

/** Raggruppa le armi per dominio (ordine del modello), per l'intestazione mobile. */
export function weaponGroups(weapons: readonly ForzeWeapon[]): ForzeWeaponGroup[] {
  const groups: ForzeWeaponGroup[] = [];
  for (const weapon of weapons) {
    const last = groups[groups.length - 1];
    if (last && last.domainLabel === weapon.domainLabel) last.weapons.push(weapon);
    else groups.push({ domainLabel: weapon.domainLabel, weapons: [weapon] });
  }
  return groups;
}

/** Reparti di terra con posizione, uomini, prontezza e composizione. */
export function deployedUnits(picture: OperatingPicturePayload | null | undefined): ForzeUnit[] {
  if (!picture) return [];
  const byId = new Map(picture.objects.map(object => [object.id, object]));
  return picture.objects
    .filter(object => object.kind === 'unit')
    .map(object => {
      const men = fact(object, 'Uomini');
      const readiness = fact(object, 'Prontezza');
      const order = fact(object, 'Ordine');
      const composition = fact(object, 'Equipaggiamento assegnato');
      const army = object.parentId ? byId.get(object.parentId) : null;
      return {
        id: object.id,
        name: object.label,
        army: army?.label ?? null,
        region: object.regionName ?? null,
        men: Math.round(number(men?.value)),
        readinessPct: readiness?.value === null || readiness?.value === undefined ? null : Math.round(number(readiness.value)),
        order: order?.text ? order.text.split(' — ')[0].split('·')[0].trim() : null,
        status: object.statusLabel,
        moving: Boolean(object.statusLabel && /trasferimento/i.test(object.statusLabel)),
        composition: composition?.text ?? null,
      };
    })
    .sort((a, b) => b.men - a.men || a.name.localeCompare(b.name, 'it'));
}

function navyOf(picture: OperatingPicturePayload | null | undefined): ForzeDeployed['navy'] {
  const navy = picture?.objects.find(object => object.kind === 'navy') ?? null;
  if (!navy) return { ships: 0, crew: 0, vessels: [] };
  const ships = picture?.objects.filter(object => object.kind === 'ship') ?? [];
  return {
    ships: Math.round(number(fact(navy, 'Navi in servizio')?.value)),
    crew: Math.round(number(fact(navy, 'Equipaggi')?.value)),
    vessels: ships.map(ship => ship.label).slice(0, 12),
  };
}

export function forzeOverview(arsenal: Partial<ArsenalResponse> | null | undefined): ForzeOverview | null {
  if (!arsenal) return null;
  const manpower = arsenal.manpower;
  if (!manpower) return null;
  const land = Math.round(number(arsenal.personnel?.land ?? manpower.activePersonnel));
  const navy = Math.round(number(arsenal.personnel?.navy));
  const air = Math.round(number(arsenal.personnel?.air));
  const total = land + navy + air;
  const max = Math.round(number(manpower.mobilizationCap));
  const reserve = Math.round(number(manpower.availableReserve));
  const pool = Math.round(number(manpower.totalMilitaryPool));
  const airView = airArmView(arsenal);
  const picture = arsenal.objects ?? null;
  const weapons = weaponsOf(arsenal);
  const deployed = {
    land: deployedUnits(picture),
    navy: navyOf(picture),
    air: airView ? { aircraft: airView.total ?? 0, inDepot: airView.inDepot ?? 0, assigned: airView.assigned ?? 0 } : null,
  };
  const readinessSource = arsenal.readiness ?? null;
  const readiness: ForzeReadiness | null = readinessSource
    ? {
      pct: Math.round(number(readinessSource.readinessPct) * 10) / 10,
      label: READINESS_LABEL[readinessSource.status] ?? readinessSource.status,
      formula: 'personale sotto le armi × equipaggiamento disponibile × addestramento dichiarato',
      drivers: (readinessSource.drivers ?? []).map(driver => ({
        label: driver.label, detail: driver.detail ?? null, tone: driver.tone,
      })),
    }
    : null;
  const domains: ForzeOverview['domains'] = [];
  if (deployed.land.length > 0 || weapons.some(row => row.domain === 'terra')) {
    domains.push({ id: 'terra', label: 'Terra', headline: `${deployed.land.length} reparti · ${land.toLocaleString('it-IT')} uomini` });
  }
  if (weapons.some(row => row.domain === 'mare') || deployed.navy.ships > 0) {
    domains.push({ id: 'marina', label: 'Marina', headline: `${deployed.navy.ships} navi · ${deployed.navy.crew.toLocaleString('it-IT')} equipaggi` });
  }
  if (deployed.air) {
    domains.push({ id: 'aeronautica', label: 'Aeronautica', headline: `${deployed.air.aircraft.toLocaleString('it-IT')} aeromobili · ${deployed.air.inDepot.toLocaleString('it-IT')} in deposito` });
  }
  return {
    manpower: {
      land, navy, air, total, reserve, max, pool,
      headroom: Math.round(number(manpower.mobilizationHeadroom)),
      overMobilized: Boolean(manpower.overMobilized),
      fillPct: max > 0 ? Math.min(100, Math.round((total / max) * 1000) / 10) : 0,
    },
    weapons,
    deployed,
    readiness,
    air: airView,
    domains,
  };
}
