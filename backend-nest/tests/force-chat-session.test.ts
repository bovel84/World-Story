/**
 * P0 Consigliere di guerra — l'ordine in chat è un'operazione del motore.
 * ======================================================================
 * Le domande leggono i numeri reali; gli ordini producono un'anteprima
 * PRIMA → DOPO e si applicano solo alla conferma. Ogni rifiuto è esplicito e
 * porta con sé la correzione calcolata su riserva, deposito e provincia.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

const TEST_DB = path.join(os.tmpdir(), `world-story-force-chat-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD_ID = 'chat_world';
let db: any;
let registry: any;
let createGame: () => { gameId: string; session: any };

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { return { content: '{"message":"Riferisco."}' }; },
  async stream() { return { content: '{"message":"Riferisco."}' }; },
  clearCache() {},
};

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.99);
  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();
  const repos = await import('../src/repositories');
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(stubProvider);
  registry = registryModule.getSessionRegistry();
  repos.worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Chat World', description: '', startDate: '2000-01-01', basePrompt: 'Test', historicalAccuracy: 0.8 },
    [
      {
        id: `${WORLD_ID}_ITA`, name: 'Italia', color: '#FF0000', owner: 'ITA',
        population: 59_000_000, gdp: 2100, militaryPower: 320, flag: 'ITA', coastal: true,
        objects: [
          { id: 'f1', type: 'factory', name: 'Acciaierie', level: 5 },
          { id: 'p1', type: 'port', name: 'Porto', level: 3 },
          { id: 'a1', type: 'army', name: '1ª Armata', level: 4 },
        ],
      },
      { id: `${WORLD_ID}_MIL`, name: 'Milano', color: '#FF8888', owner: 'ITA', population: 3_000_000, gdp: 200, militaryPower: 10, flag: 'ITA', objects: [] },
      { id: `${WORLD_ID}_ROM`, name: 'Roma', color: '#AA0000', owner: 'ITA', population: 2_500_000, gdp: 180, militaryPower: 10, flag: 'ITA', objects: [] },
    ],
  );
  createGame = () => registry.createSession(WORLD_ID, 'Player', `${WORLD_ID}_ITA`, '#FF0000');
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = TEST_DB + suffix;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch { /* tmp */ }
});

const PID = 'ITA';
const store = (session: any) => (session as any).operationalStoreFor();
const units = (session: any): any[] => store(session).units().filter((unit: any) => String(unit.polityId) === PID);
const military = (session: any) => (session as any).military;
const personnel = (session: any) => store(session).personnel();
const ask = (session: any, text: string) => session.getMinisterReply('guerra', text, []);
const execute = (session: any, preview: any) => session.executeForceOperations(preview.operations);

function ready(): any {
  const { session } = createGame();
  const arsenal = military(session).arsenalUnits(PID);
  military(session).saveArsenal(PID, { ...arsenal, fucili: 20_000, carri_3: 2 });
  const p = personnel(session);
  // Riserva abbondante ma finita: il test deve vedere il limite, non subirlo.
  store(session).savePersonnel({
    ...p,
    activePersonnel: 60_000,
    trainedReserve: 45_000,
    mobilizedPersonnel: 0,
    shipCrew: 0,
    updatedDate: '2000-01-01',
  });
  return session;
}

describe('P0 Consigliere di guerra — dalla chat al motore', () => {
  it('1: la domanda di stato legge uomini, riserva, massimo, deposito e posizioni', async () => {
    const session = ready();
    const reply = await ask(session, 'Quanti uomini ho in armi, quanta riserva e quanti carri in deposito?');
    expect(reply.forceOrder).toBeUndefined();
    expect(reply.reply).toContain('Uomini sotto le armi');
    expect(reply.reply).toContain('Riserva addestrata disponibile');
    expect(reply.reply).toContain('massimo richiamabile');
    expect(reply.reply).toContain('Deposito');
    expect(reply.reply).toContain('Posizioni');
    expect(reply.reply).toContain('45.000');
    expect(reply.reply).not.toMatch(/47,42|120 giorni/);
  });

  it('2: la creazione impossibile è rifiutata con la correzione ai limiti reali', async () => {
    const session = ready();
    const reply = await ask(session, 'Crea Divisione Milano 50.000 uomini, 5.000 fucili, 10 carri');
    const preview = reply.forceOrder;
    expect(preview).toBeTruthy();
    expect(preview.blockers.length).toBeGreaterThan(0);
    expect(preview.blockers.join(' ')).toContain('Riserva insufficiente');
    expect(preview.operations).toEqual([]);
    expect(preview.suggested?.[0]).toMatchObject({ op: 'create', men: 45_000 });
    expect(preview.suggested?.[0].equipment).toEqual({ fucili: 5_000, carri_3: 2 });
    expect(reply.reply).toContain('Non posso eseguirlo così');
    const before = { reserve: personnel(session).trainedReserve, units: units(session).length };
    execute(session, { operations: preview.suggested });
    expect(personnel(session).trainedReserve).toBe(before.reserve - 45_000);
    const created = units(session).find((unit: any) => /Divisione|Nuova/.test(unit.name));
    expect(created).toBeTruthy();
    expect(created.personnel).toBe(45_000);
    expect(created.equipment).toEqual({ fucili: 5_000, carri_3: 2 });
    expect(units(session).length).toBe(before.units + 1);
  });

  it('3: richiamo dal bacino — riserva su, bacino giù, costo dai conti del paese', async () => {
    const session = ready();
    const before = { reserve: personnel(session).trainedReserve };
    const reply = await ask(session, 'Richiama 10.000 uomini dal bacino');
    const preview = reply.forceOrder;
    expect(preview.kind).toBe('recall');
    expect(preview.costMld).toBeGreaterThan(0);
    expect(preview.rows.find((row: any) => row.label === 'Riserva addestrata')).toMatchObject({ before: before.reserve, after: before.reserve + 10_000 });
    execute(session, preview);
    expect(personnel(session).trainedReserve).toBe(before.reserve + 10_000);
    expect(preview.rows.find((row: any) => row.label === 'Bacino non addestrato').after)
      .toBe(preview.rows.find((row: any) => row.label === 'Bacino non addestrato').before - 10_000);
  });

  it('4: due reparti si fondono senza perdere uomini o pezzi', async () => {
    const session = ready();
    const first = (await ask(session, 'Crea la 1ª Brigata con 5.000 uomini e 1.000 fucili a Milano')).forceOrder;
    execute(session, first);
    const second = (await ask(session, 'Crea la 2ª Brigata con 4.000 uomini e 1.000 fucili a Roma')).forceOrder;
    execute(session, second);
    const before = {
      men: units(session).reduce((sum: number, unit: any) => sum + unit.personnel, 0),
      rifles: units(session).reduce((sum: number, unit: any) => sum + Number(unit.equipment?.fucili || 0), 0),
      count: units(session).length,
    };
    const merge = (await ask(session, 'Fondi la 2ª Brigata nella 1ª Brigata')).forceOrder;
    expect(merge.blockers).toEqual([]);
    execute(session, merge);
    expect(units(session).length).toBe(before.count - 1);
    expect(units(session).reduce((sum: number, unit: any) => sum + unit.personnel, 0)).toBe(before.men);
    expect(units(session).reduce((sum: number, unit: any) => sum + Number(unit.equipment?.fucili || 0), 0)).toBe(before.rifles);
  });

  it('5: «dividila in due» ricorda l’ultimo reparto e conserva i totali', async () => {
    const session = ready();
    const created = (await ask(session, 'Crea la Divisione Milano con 6.000 uomini e 1.000 fucili a Milano')).forceOrder;
    execute(session, created);
    const before = {
      men: units(session).reduce((sum: number, unit: any) => sum + unit.personnel, 0),
      rifles: units(session).reduce((sum: number, unit: any) => sum + Number(unit.equipment?.fucili || 0), 0),
    };
    const split = (await ask(session, 'Dividila in due')).forceOrder;
    expect(split.blockers).toEqual([]);
    expect(split.operations[0]).toMatchObject({ op: 'split', men: 3_000, equipment: { fucili: 500 } });
    execute(session, split);
    expect(units(session).reduce((sum: number, unit: any) => sum + unit.personnel, 0)).toBe(before.men);
    expect(units(session).reduce((sum: number, unit: any) => sum + Number(unit.equipment?.fucili || 0), 0)).toBe(before.rifles);
  });

  it('6: spostare il reparto e assegnare 100 fucili cambia davvero lo stato', async () => {
    const session = ready();
    const created = (await ask(session, 'Crea la Divisione Roma con 5.000 uomini e 1.000 fucili a Roma')).forceOrder;
    execute(session, created);
    const createdUnit = units(session).find((unit: any) => unit.name === 'Divisione Roma');
    const before = { depot: military(session).depotUnits(PID).fucili, assigned: createdUnit.equipment.fucili };
    const res = session.executeForceOperations([{ op: 'reequip', unitId: createdUnit.id, equipmentId: 'fucili', quantity: 100 }]);
    expect(res.blocked).toBe(false);
    const after = units(session).find((unit: any) => unit.id === createdUnit.id);
    const movedRifles = after.equipment.fucili - before.assigned;
    expect(movedRifles).toBeGreaterThan(0);
    expect(military(session).depotUnits(PID).fucili).toBe(before.depot - movedRifles);
    const move = (await ask(session, 'Sposta la Divisione Roma a Milano')).forceOrder;
    expect(move.blockers).toEqual([]);
    execute(session, move);
    const moved = units(session).find((unit: any) => unit.id === createdUnit.id);
    // Il movimento è un ordine di marcia: la destinazione è registrata subito,
    // l'arrivo lo porta l'avanzamento del tempo (nessun teletrasporto).
    expect(moved.movement?.targetRegionId || moved.regionName).toBeTruthy();
    expect(String(moved.movement?.targetRegionName || moved.regionName)).toContain('Milano');
  });

  it('7: «concentra tutte le forze» unisce i reparti e non inventa righe', async () => {
    const session = ready();
    execute(session, (await ask(session, 'Crea la 1ª Brigata con 3.000 uomini e 500 fucili a Milano')).forceOrder);
    execute(session, (await ask(session, 'Crea la 2ª Brigata con 2.000 uomini e 500 fucili a Roma')).forceOrder);
    const before = {
      men: units(session).reduce((sum: number, unit: any) => sum + unit.personnel, 0),
      count: units(session).length,
    };
    const preview = (await ask(session, 'Concentra tutte le forze terrestri in un’unica divisione')).forceOrder;
    expect(preview.operations.length).toBe(before.count - 1);
    execute(session, preview);
    expect(units(session).length).toBe(1);
    expect(units(session)[0].personnel).toBe(before.men);
  });

  it('8: l’atto firmato esegue il motore e non riceve il costo generico', () => {
    const session = ready();
    const before = personnel(session).trainedReserve;
    const action = session.queueAction('Richiama 10.000 uomini dal bacino.');
    const applied = (session as any).applySignedForceOrders([action]);
    expect(applied.remaining).toEqual([]);
    expect(applied.notes.join(' ')).toContain('Ordine eseguito');
    expect(personnel(session).trainedReserve).toBe(before + 10_000);
    expect(session.orders.getPendingActions().some((item: any) => item.id === action.id)).toBe(false);
  });

  it('9: un atto impossibile è respinto in italiano, non narrato', async () => {
    const session = ready();
    const before = { reserve: personnel(session).trainedReserve, units: units(session).length };
    const action = session.queueAction('Crea Divisione Milano 50.000 uomini, 5.000 fucili, 10 carri a Milano.');
    const applied = (session as any).applySignedForceOrders([action]);
    expect(applied.remaining).toEqual([]);
    expect(applied.notes.join(' ')).toContain('Ordine non eseguito');
    expect(applied.notes.join(' ')).toContain('Riserva insufficiente');
    expect(personnel(session).trainedReserve).toBe(before.reserve);
    expect(units(session).length).toBe(before.units);
  });

  it('10: il rifiuto porta l’ordine corretto firmabile, e la firma lo applica', async () => {
    const session = ready();
    const reply = await ask(session, 'Crea Divisione Milano 50.000 uomini, 5.000 fucili, 10 carri a Milano');
    const fence = /```decision\s*([\s\S]*?)```/.exec(reply.reply)?.[1];
    expect(fence).toBeTruthy();
    const decision = JSON.parse(fence!);
    expect(decision.changes[0].value).toContain('45.000 uomini');
    expect(decision.changes[0].value).toContain('2 Carri armati');
    const before = personnel(session).trainedReserve;
    const action = session.queueAction(`Ordine di forza: ${decision.changes[0].value}`);
    const applied = (session as any).applySignedForceOrders([action]);
    expect(applied.notes.join(' ')).toContain('Ordine eseguito');
    expect(personnel(session).trainedReserve).toBe(before - 45_000);
  });
});
