/**
 * Scorte militari: l'override del Dossier non scavalca il seed strutturale (C2)
 * ===========================================================================
 *
 * Difetto misurato (fix/situazioni-iniziali-uguali, Task 6/C2): solo India e
 * Nigeria hanno un `resources` nel profilo LLM (weapons 4, fuel 2) e solo loro
 * nascono con l'allarme dei rifornimenti. `sanitizeInitialResources` e
 * `seedStock` clamparono quell'override alla capacità **legacy**
 * (`materialNeeds(account)`: armi 4), e `applyStockEffects`/`stockCap` usano la
 * stessa capacità legacy come tetto del tick: per l'India, con un bisogno
 * strutturale di 11 armi/mese, la copertura massima era 0,36 mesi — l'allarme
 * non era risolvibile nemmeno a magazzino pieno.
 *
 * Regola: la scorta iniziale nasce dal seed strutturale del Task 1 e l'override
 * del Dossier può solo **alzarla** (il modello non conosce l'unità: un 4 tondo
 * non è «4 mesi di fabbisogno»). La regola vale per **tutti** i materiali — anche
 * cibo e vestiario: un `food: 0` stimato non deve fabbricare «Scorte alimentari
 * quasi esaurite» in un paese che produce quanto consuma (il predicato cibo
 * allarma comunque sotto 0,5 mesi di copertura). Il tetto del tick usa la stessa
 * grandezza dell'allarme (`effectiveMaterialNeeds` con il fabbisogno
 * strutturale), così un paese davvero a secco resta a secco ma un aiuto può
 * davvero ricostituire le scorte.
 */
import { describe, expect, it } from 'vitest';
import {
  effectiveMaterialNeeds, seedStock, storageCapacity, type InitialResourceOverrides, type MaterialNeeds,
} from '../src/core/simulation/MaterialEconomy';
import { applyStockEffects, stockCap } from '../src/core/simulation/NationalEffects';
import { CRITICAL_FOOD_COVERAGE_MONTHS } from '../src/core/simulation/FoodShortage';
import { buildVerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import { buildRealitySignals } from '../src/core/government/RealitySignals';
import type { NationalAccount } from '../src/core/simulation/WorldStateEngine';

// Un paese a reddito basso con reparti reali: il fabbisogno legacy del conto
// (`forces` 12) sarebbe 0,2 armi/mese, quello strutturale 11.
const account = {
  population: 1_450_000_000,
  forces: 12,
  mobilized: 0,
  factories: 40,
  ports: 6,
  universities: 200,
  nominalGdpUsdBillions: 468,
  gdpPerCapitaUsd: 322,
  debtBurdenPct: 20,
  monthlyBalance: 0,
} as unknown as NationalAccount;

const structural: MaterialNeeds = { food: 180, clothing: 12, weapons: 11, fuel: 42.4 };
const capacityNeeds = effectiveMaterialNeeds(account, undefined, structural);
const capacity = storageCapacity(account, capacityNeeds);

const seed = (resources?: InitialResourceOverrides) =>
  seedStock(account, {}, '', undefined, resources, structural);

const months = (stock: number, need: number) => stock / need;

describe('l\'override del Dossier non scavalca il seed strutturale', () => {
  it('un «4» tondo di armi non abbassa la scorta sotto la semina strutturale', () => {
    const plain = seed();
    const overridden = seed({ weapons: 4, fuel: 2 });
    expect(overridden.weapons).toBe(plain.weapons);
    expect(overridden.fuel).toBe(plain.fuel);
    // Prima della correzione: armi 1,6 (capacità legacy 4 × quota 0,4) → 0,15 mesi.
    expect(months(overridden.weapons, structural.weapons)).toBeGreaterThanOrEqual(1);
    expect(months(overridden.fuel, structural.fuel)).toBeGreaterThan(0.5);
  });

  it('l\'override può ancora alzare la scorta, entro la capacità reale', () => {
    const raised = seed({ weapons: capacity.weapons });
    expect(raised.weapons).toBe(capacity.weapons);
    // Oltre la capacità non si va: il magazzino ha un tetto fisico.
    expect(seed({ weapons: capacity.weapons * 10 }).weapons).toBe(capacity.weapons);
  });
});

describe('l\'override non abbassa nemmeno cibo e vestiario', () => {
  it('food 0 e clothing 0 restano alla semina strutturale', () => {
    const plain = seed();
    const zeroed = seed({ food: 0, clothing: 0 });
    expect(zeroed.food).toBe(plain.food);
    expect(zeroed.clothing).toBe(plain.clothing);
    // La semina basta al margine di sicurezza: 0,8 mesi, sopra la soglia critica.
    expect(zeroed.food / structural.food).toBeGreaterThanOrEqual(CRITICAL_FOOD_COVERAGE_MONTHS);
  });

  it('un paese che produce non eredita «Scorte alimentari quasi esaurite» dal profilo', () => {
    const stock = seed({ food: 0 });
    const snapshot = buildVerifiedWorldSnapshot({
      gameData: {
        id: 'override-food', playerPolityId: 'LOW', playerPolityName: 'Paese a reddito basso',
        currentDate: '2000-01-01', currentTurn: 2,
        world: { regions: { home: { id: 'home', name: 'Capitale', owner: 'LOW', coastal: false, objects: [] } } },
        worldState: {
          accounts: { LOW: account },
          resources: { stock: { money: 5, food: stock.food }, needs: { food: structural.food } },
          arsenal: { units: {} },
        },
        relationships: {}, ongoingProcesses: [],
      },
      commitments: [], operationalRows: [],
      // Il paese produce quanto consuma: nessun deficit di produzione da segnalare.
      foodMonthlyBalance: 1,
    });
    expect(buildRealitySignals(snapshot).find(signal => signal.key === 'food-coverage')).toBeUndefined();
  });
});

describe('il tetto del tick usa la stessa contabilità dell\'allarme', () => {
  const aid = (delta: number) => ([{ kind: 'stock', resource: 'weapons', delta, reason: 'aiuto militare' }] as never);

  it('un aiuto può ricostituire sei mesi di fabbisogno strutturale', () => {
    let stock = seed({ weapons: 4, fuel: 2 });
    for (let turn = 0; turn < 6; turn += 1) {
      stock = applyStockEffects(stock, aid(30), account, capacityNeeds).stock;
    }
    expect(months(stock.weapons, structural.weapons)).toBeGreaterThanOrEqual(6);
  });

  it('senza la capacità strutturale il tetto legacy fermerebbe le armi a 4 (difetto C2)', () => {
    let legacy = seed({ weapons: 4, fuel: 2 });
    for (let turn = 0; turn < 6; turn += 1) {
      legacy = applyStockEffects(legacy, aid(30), account).stock;
    }
    // La capacità legacy delle armi è 4: con quella, la copertura non supera 0,36 mesi.
    expect(stockCap('weapons', legacy, account)).toBeLessThan(stockCap('weapons', legacy, account, capacityNeeds));
    expect(months(legacy.weapons, structural.weapons)).toBeLessThan(1);
  });
});
