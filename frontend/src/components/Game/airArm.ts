/**
 * World Story — P1 Forze: Aeronautica (Task F2)
 * ============================================
 * Read model di **sola lettura** per la scheda Aeronautica dentro il modulo
 * Forze. Il motore non crea squadriglie, equipaggi o spese: gli aeromobili
 * sono voci del catalogo militare e il loro stato vive nel **deposito
 * esistente** (`arsenal.stockpile`) e, per i salvataggi vecchi, nelle quote
 * già assegnate ai reparti di terra (`arsenal.assigned`).
 *
 * Qui si legge soltanto:
 *  - quali voci sono aria o droni non navali (catalogo, non un elenco nuovo);
 *  - il totale nazionale e la sua separazione deposito/assegnato;
 *  - se ci sono assegnazioni **legacy** a reparti di terra, dichiarandole
 *    senza spostare nulla e senza inventare una catena di comando.
 */
import type { ArsenalCatalogItem, ArsenalResponse } from '../../services/api';
import { formatNumber } from '../../utils/format';

export interface AirArmItem {
  id: string;
  label: string;
  category: string;
  /** `null` quando il totale nazionale non è pubblicato e non è deducibile. */
  total: number | null;
  /** `null` se il payload non pubblica la separazione. */
  inDepot: number | null;
  /** `null` se il payload non pubblica la separazione. */
  assigned: number | null;
}

export interface AirArmView {
  items: AirArmItem[];
  /** `null` se il totale nazionale non è pubblicato e le metà non bastano. */
  total: number | null;
  inDepot: number | null;
  assigned: number | null;
  hasSplit: boolean;
  /** Almeno un aeromobile risulta assegnato a un reparto di terra da un salvataggio precedente. */
  legacyAssigned: boolean;
  note: string;
}

/**
 * Aeromobile del catalogo: dominio `aria`, oppure drone che non è navale.
 * I missili strategici restano fuori: non sono aria e non sono dotazione di terra.
 */
export function isAirClassArsenalItem(item: Pick<ArsenalCatalogItem, 'id' | 'domain' | 'category'> | null | undefined): boolean {
  if (!item) return false;
  if (item.domain === 'aria') return true;
  if (item.domain === 'droni') return !/naval|navale/i.test(`${item.category || ''} ${item.id || ''}`);
  return false;
}

const quantityOf = (bag: Record<string, number> | undefined, id: string): number => {
  const value = Number(bag?.[id]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
};

/** Vista Aeronautica del payload reale; `null` quando non c'è alcun aeromobile. */
export function airArmView(arsenal: Partial<ArsenalResponse> | null | undefined): AirArmView | null {
  const catalog = Array.isArray(arsenal?.catalog) ? arsenal?.catalog : [];
  if (!arsenal || catalog.length === 0) return null;
  const stockpile = arsenal.stockpile;
  const assigned = arsenal.assigned;
  const hasDepot = Boolean(stockpile);
  const hasAssigned = Boolean(assigned);
  // Alcune metà possono mancare: la parte presente si mostra, l'altra resta
  // `null` (non nota) e non si trasforma in uno zero inventato.
  const hasSplit = hasDepot || hasAssigned;
  const completeSplit = hasDepot && hasAssigned;
  const totals = arsenal.units;
  const hasTotals = totals != null && typeof totals === 'object';
  const items = catalog
    .filter(item => isAirClassArsenalItem(item))
    .map(item => {
      const inDepot = hasDepot ? quantityOf(stockpile, item.id) : null;
      const assignedQuantity = hasAssigned ? quantityOf(assigned, item.id) : null;
      // Il totale nazionale è la sola fonte: non si somma due volte la
      // separazione. Senza totale, la somma vale solo se **entrambe** le metà
      // sono pubblicate; altrimenti il totale resta non noto.
      const totalFromUnits = hasTotals ? quantityOf(totals, item.id) : null;
      const total = totalFromUnits
        ?? (completeSplit ? (inDepot ?? 0) + (assignedQuantity ?? 0) : null);
      return { id: item.id, label: item.name, category: item.category, total, inDepot, assigned: assignedQuantity };
    })
    .filter(item => (item.total ?? 0) > 0 || (item.inDepot ?? 0) > 0 || (item.assigned ?? 0) > 0)
    .sort((a, b) => (b.total ?? 0) - (a.total ?? 0) || a.label.localeCompare(b.label));
  if (items.length === 0) return null;
  const total = items.every(item => item.total !== null)
    ? items.reduce((sum, item) => sum + (item.total ?? 0), 0)
    : null;
  const inDepot = hasDepot ? items.reduce((sum, item) => sum + (item.inDepot ?? 0), 0) : null;
  const assignedTotal = hasAssigned ? items.reduce((sum, item) => sum + (item.assigned ?? 0), 0) : null;
  const legacyAssigned = (assignedTotal ?? 0) > 0;
  const note = legacyAssigned
    ? `${formatNumber(assignedTotal)} aeromobili risultano assegnati a reparti di terra: restano dove sono e non vengono copiati.`
    : hasDepot !== hasAssigned
      ? 'Il payload pubblica solo una parte della separazione deposito/assegnato: l’altra quota resta non nota e non viene contata come zero.'
      : !hasSplit
        ? 'Il payload non separa deposito e assegnazioni: la scheda mostra solo il totale nazionale.'
        : 'Gli aeromobili sono nel deposito esistente; questa scheda non crea reparti, equipaggi o costi.';
  return { items, total, inDepot, assigned: assignedTotal, hasSplit, legacyAssigned, note };
}
