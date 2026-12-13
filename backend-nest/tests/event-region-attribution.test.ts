/**
 * B2 — attribuzione del luogo per **identità** dell'evento, non per titolo.
 *
 * Il luogo di una riga di cronaca è la regione che *quell'* evento applicato ha
 * mutato. Un titolo non è una chiave: due eventi applicati possono ripeterlo
 * (e il secondo può non mutare nulla), e una riga che non è un evento applicato
 * (una direttiva respinta, una nota economica) può coincidere con il titolo di
 * un evento applicato. Una mappa `titolo → evento` fa ereditare alla riga la
 * geografia (e la descrizione, e la data) di **un altro** evento.
 *
 * Fixture su SQLite isolato, percorso reale (`TurnPipelineService`, auto-jump):
 *  - due eventi applicati con lo stesso titolo su regioni diverse conservano
 *    ciascuno la propria regione (nessuno indossa quella dell'altro);
 *  - un duplicato senza mutazione non cancella la prova del primo né la
 *    eredita.
 *
 * Le collisioni con righe che **non** sono eventi applicati (direttiva
 * respinta, nota economica) sono verificate sulle regole pure in
 * `event-region-ids.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TEST_DB = path.join(os.tmpdir(), `world-story-event-region-attribution-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD_ID = 'attrib_world';
const PLAYER_REGION = `${WORLD_ID}_A`;
const BETA = `${WORLD_ID}_B`;
const GAMMA = `${WORLD_ID}_C`;
const DELTA = `${WORLD_ID}_D`;

let db: any;
let gameRepository: any;
let worldRepository: any;
let registry: any;

interface JumpResult {
  events: any[];
  narration: string;
  voided: any[];
  targetDate?: string;
}

let jumpResponse: () => JumpResult = () => ({ events: [], narration: '', voided: [] });

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(mechanic: string) {
    if (mechanic === 'converter') return { content: JSON.stringify({ type: 'action', text: 'ordine di prova' }) };
    return { content: JSON.stringify({ type: 'develop', description: '', priority: 1 }) };
  },
  async stream(mechanic: string, _system: string, _user: string, onToken: (chars: number) => void) {
    if (mechanic !== 'jump') throw new Error(`meccanica inattesa: ${mechanic}`);
    const content = JSON.stringify({
      ...jumpResponse(),
      startChat: [],
      relationshipChanges: [],
      actionOutcomes: [],
      worldChanges: { regionOwners: {}, regionColors: {} },
    });
    onToken(content.length);
    return { content };
  },
  clearCache() {},
};

beforeAll(async () => {
  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();
  const repos = await import('../src/repositories');
  gameRepository = repos.gameRepository;
  worldRepository = repos.worldRepository;
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(stubProvider);
  registry = registryModule.getSessionRegistry();

  worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'Event Region Attribution', description: '', startDate: '1951-01-01',
      basePrompt: 'Fixture', historicalAccuracy: 0.8,
    },
    [
      {
        id: PLAYER_REGION, name: 'Alfa', color: '#FF0000', owner: 'POL',
        population: 5_000_000, gdp: 200, militaryPower: 100, flag: 'POL',
      },
      {
        id: BETA, name: 'Beta', color: '#00FF00', owner: 'FRA',
        population: 3_000_000, gdp: 100, militaryPower: 60, flag: 'FRA',
      },
      {
        id: GAMMA, name: 'Gamma', color: '#0000FF', owner: 'FRA',
        population: 2_000_000, gdp: 80, militaryPower: 40, flag: 'FRA',
      },
      {
        id: DELTA, name: 'Delta', color: '#FFFF00', owner: 'FRA',
        population: 1_500_000, gdp: 60, militaryPower: 30, flag: 'FRA',
      },
    ],
  );
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${TEST_DB}${suffix}`;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch { /* fixture temporanea */ }
});

/** Righe di cronaca persistite di una partita, una lista per turno. */
function timelineRows(gameId: string): any[][] {
  return gameRepository.getResultsByGame(gameId)
    .map((row: any) => row.timelineEvents || []);
}

function rowById(rows: any[][], suffix: string): any | undefined {
  return rows.flat().find((event: any) => String(event.id).endsWith(suffix));
}

describe('B2 — il luogo segue l’identità dell’evento, non il titolo', () => {
  it('due eventi applicati con lo stesso titolo conservano regioni distinte', async () => {
    jumpResponse = () => ({
      events: [
        {
          headline: 'Il confine orientale cambia',
          description: 'Beta passa sotto il controllo del governo nazionale.',
          date: '1951-01-05',
          mapChanges: [{ type: 'transfer', regionName: 'Beta', newOwner: 'POL' }],
        },
        {
          headline: 'Il confine orientale cambia',
          description: 'Anche Gamma passa sotto il controllo del governo nazionale.',
          date: '1951-01-12',
          mapChanges: [{ type: 'transfer', regionName: 'Gamma', newOwner: 'POL' }],
        },
      ],
      narration: 'Due passaggi di mano nello stesso periodo.',
      voided: [],
      targetDate: '1951-01-12',
    });

    const created = registry.createSession(WORLD_ID, 'Player', PLAYER_REGION);
    await created.ready;
    const { gameId, session } = created;
    await session.processWorldAdvance(0);

    const rows = timelineRows(gameId);
    const first = rowById(rows, '-0');
    const second = rowById(rows, '-1');
    expect(first?.headline).toBe('Il confine orientale cambia');
    expect(second?.headline).toBe('Il confine orientale cambia');
    // Nessuna delle due righe può indossare la regione dell'altra…
    expect(first?.regionIds).toEqual([BETA]);
    expect(second?.regionIds).toEqual([GAMMA]);
    // …e nemmeno la descrizione o la data: sono dello stesso evento, non del
    // titolo che capita di condividere.
    expect(first?.date).toEqual('1951-01-05');
    expect(second?.date).toEqual('1951-01-12');
    expect(first?.detail).toContain('Beta');
    expect(second?.detail).toContain('Gamma');

    // Outbox: stesse due prove, una per evento committato.
    const payloads = db.prepare('SELECT payload FROM simulation_outbox WHERE game_id = ? ORDER BY sequence ASC')
      .all(gameId).map((row: any) => JSON.parse(row.payload));
    const byRegion = payloads.filter((payload: any) => payload.regionIds?.length)
      .map((payload: any) => payload.regionIds);
    expect(byRegion).toEqual([[BETA], [GAMMA]]);
  });

  it('un duplicato senza mutazione non eredita né cancella la prova del primo', async () => {
    jumpResponse = () => ({
      events: [
        {
          headline: 'Delta entra nell’orbita nazionale',
          description: 'Delta passa sotto il controllo del governo nazionale.',
          date: '1951-01-06',
          mapChanges: [{ type: 'transfer', regionName: 'Delta', newOwner: 'POL' }],
        },
        {
          // Stesso titolo, stessa mappa: il motore non muta nulla la seconda
          // volta, quindi questa riga non ha una regione propria.
          headline: 'Delta entra nell’orbita nazionale',
          description: 'Il passaggio di Delta viene ribadito senza nuovi effetti.',
          date: '1951-01-14',
          mapChanges: [{ type: 'transfer', regionName: 'Delta', newOwner: 'POL' }],
        },
      ],
      narration: 'Un passaggio di mano e una conferma senza effetti.',
      voided: [],
      targetDate: '1951-01-14',
    });

    const created = registry.createSession(WORLD_ID, 'Player', PLAYER_REGION);
    await created.ready;
    const { gameId, session } = created;
    await session.processWorldAdvance(0);

    const rows = timelineRows(gameId);
    const applied = rowById(rows, '-0');
    const noop = rowById(rows, '-1');
    // La prova resta sulla riga che ha davvero mutato la mappa.
    expect(applied?.regionIds).toEqual([DELTA]);
    // Il duplicato non prova nulla: nessuna geografia, né propria né presa in
    // prestito dal primo evento.
    expect(noop?.headline).toBe('Delta entra nell’orbita nazionale');
    expect(noop && 'regionIds' in noop).toBe(false);
  });
});
