/**
 * World Story — Database
 * ====================
 * SQLite database initialization.
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

// DB path can be overridden for tests (vitest sets OPEN_PAX_DB_PATH to a temp file)
const DB_PATH = process.env.OPEN_PAX_DB_PATH || path.join(process.cwd(), 'data', 'world-story.db');

// Ensure data directory exists
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(DB_PATH);

// Enable foreign keys
db.pragma('foreign_keys = ON');

// ==============================================================================
// Schema
// ==============================================================================

export function initDatabase() {
  // Maps table
  db.exec(`
    CREATE TABLE IF NOT EXISTS maps (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      width INTEGER DEFAULT 800,
      height INTEGER DEFAULT 600,
      regions TEXT NOT NULL DEFAULT '[]',
      objects TEXT DEFAULT '[]',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Worlds table
  db.exec(`
    CREATE TABLE IF NOT EXISTS worlds (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      start_date TEXT DEFAULT '1951-01-01',
      base_prompt TEXT DEFAULT 'Storia alternativa',
      historical_accuracy REAL DEFAULT 0.8,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Migration (Этап 5): кастомные правила симуляции пресета (rules.md),
  // сохранённые с миром при генерации из пресет-пакета
  try {
    db.exec("ALTER TABLE worlds ADD COLUMN simulation_rules TEXT DEFAULT NULL");
    console.log('[Migration] Added simulation_rules to worlds');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // M03 µ4-bis: binding immutabile server-side al preset/catalogo. NULL per mondi legacy.
  try {
    db.exec("ALTER TABLE worlds ADD COLUMN template_id TEXT DEFAULT NULL");
    console.log('[Migration] Added template_id to worlds');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) throw e;
  }

  // Studio scenari: i riferimenti puntano a pacchetti immutabili sul disco.
  db.exec(`
    CREATE TABLE IF NOT EXISTS scenario_revisions (
      id TEXT PRIMARY KEY,
      scenario_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (scenario_id, id)
    );
    CREATE TABLE IF NOT EXISTS scenario_publications (
      scenario_id TEXT PRIMARY KEY,
      baseline_revision_id TEXT,
      active_revision_id TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      FOREIGN KEY (scenario_id, baseline_revision_id) REFERENCES scenario_revisions (scenario_id, id),
      FOREIGN KEY (scenario_id, active_revision_id) REFERENCES scenario_revisions (scenario_id, id)
    );
  `);
  if (!db.prepare("SELECT name FROM pragma_table_info('worlds') WHERE name = 'scenario_revision_id'").get()) {
    db.exec('ALTER TABLE worlds ADD COLUMN scenario_revision_id TEXT REFERENCES scenario_revisions(id)');
  }

  // Migration: переопределённые промпты ИИ мира (секция "prompts" пресета,
  // JSON-объект {"<механика>": "<текст>"}); NULL — дефолтные промпты
  try {
    db.exec("ALTER TABLE worlds ADD COLUMN prompts TEXT DEFAULT NULL");
    console.log('[Migration] Added prompts to worlds');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Regions table (world regions)
  db.exec(`
    CREATE TABLE IF NOT EXISTS world_regions (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL,
      name TEXT NOT NULL,
      svg_path TEXT,
      geojson TEXT,
      color TEXT DEFAULT '#888888',
      owner TEXT DEFAULT 'neutral',
      population INTEGER DEFAULT 1000000,
      gdp INTEGER DEFAULT 100,
      military_power INTEGER DEFAULT 100,
      borders TEXT DEFAULT '[]',
      objects TEXT DEFAULT '[]',
      status TEXT DEFAULT 'active',
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    )
  `);

  // Migration: Add geojson column to world_regions if it doesn't exist
  try {
    db.exec("ALTER TABLE world_regions ADD COLUMN geojson TEXT");
    console.log('[Migration] Added geojson column to world_regions');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Ignore "duplicate column" errors or "no such column" - column already exists
      console.log('[Migration] geojson column check:', e.message);
    }
  }

  // Migration: Add metadata column to world_regions if it doesn't exist
  try {
    db.exec("ALTER TABLE world_regions ADD COLUMN metadata TEXT");
    console.log('[Migration] Added metadata column to world_regions');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Ignore duplicate / no-such-column errors
    }
  }

  // Migration: Add flag column to world_regions if it doesn't exist
  try {
    db.exec("ALTER TABLE world_regions ADD COLUMN flag TEXT");
    console.log('[Migration] Added flag column to world_regions');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Ignore duplicate / no-such-column errors
    }
  }

  // Performance: `world_regions` conserva le geometrie di **tutti** i mondi
  // (~590k righe, 1.5 GB). Senza indice su `world_id`, ogni lettura dell’anagrafica
  // di un mondo (`SELECT * FROM world_regions WHERE world_id = ?`) scansiona
  // l’intera tabella (~13 s) e — essendo better-sqlite3 sincrono — blocca
  // l’event loop: tutte le richieste in volo scadono e il tunnel risponde 524.
  // L’indice (11 MB) riporta la lettura a ~0.1 s.
  db.exec('CREATE INDEX IF NOT EXISTS idx_world_regions_world ON world_regions(world_id)');

  // Country relationships table (allies/enemies per world)
  db.exec(`
    CREATE TABLE IF NOT EXISTS country_relationships (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL,
      from_region_id TEXT NOT NULL,
      to_region_id TEXT NOT NULL,
      relationship TEXT DEFAULT 'neutral',
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    )
  `);

  // Migration: dedupe relationships, then add the UNIQUE index that
  // relationshipRepository.bulkUpsert's ON CONFLICT(world_id, from_region_id, to_region_id)
  // requires (without it every upsert threw "ON CONFLICT clause does not match...").
  db.exec(`
    DELETE FROM country_relationships
    WHERE id NOT IN (
      SELECT MIN(id) FROM country_relationships
      GROUP BY world_id, from_region_id, to_region_id
    )
  `);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_country_relationships_pair
    ON country_relationships(world_id, from_region_id, to_region_id)
  `);

  // Migration: unified polity-id convention. Region owner is the polity id
  // itself (template worlds: country code like 'USA', stored in `flag`;
  // custom-map worlds keep their 'player' / 'ai-N' ids, which are valid
  // polity ids as-is). Previously owners were 'player' / 'ai-USA' while
  // relationships were seeded with bare codes, so seeded diplomacy never
  // matched engine keys.
  db.exec(`
    UPDATE world_regions SET owner = flag
    WHERE flag IS NOT NULL AND flag != '' AND (owner = 'player' OR owner LIKE 'ai-%')
  `);

  // Games table
  db.exec(`
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL,
      current_turn INTEGER DEFAULT 1,
      current_date TEXT DEFAULT '1951-01-01',
      max_turns INTEGER DEFAULT 100,
      status TEXT DEFAULT 'playing',
      queue_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    )
  `);

  // Migration: Add current_date to games table if it doesn't exist
  try {
    db.exec("ALTER TABLE games ADD COLUMN current_date TEXT DEFAULT '1951-01-01'");
    console.log('[Migration] Added current_date to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      console.log('[Migration] current_date column check:', e.message);
    }
  }

  // Versione della sola coda: mutate della coda non avanzano il mondo.
  try {
    db.exec("ALTER TABLE games ADD COLUMN queue_version INTEGER NOT NULL DEFAULT 0");
    console.log('[Migration] Added queue_version to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) throw e;
  }


  // M06 µ1: feature flag economico IMMUTABILE per partita. Il client non lo
  // invia: viene derivato dal catalogo server-side al create della partita.
  try {
    db.exec("ALTER TABLE games ADD COLUMN economy_mode TEXT NOT NULL DEFAULT 'legacy'");
    db.exec("ALTER TABLE games ADD COLUMN economy_model_version TEXT DEFAULT NULL");
    console.log('[Migration] Added economy mode/version to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) throw e;
  }

  // F02 passo 1: contatore monotono di mutazioni canoniche del mondo. Ogni
  // checkpoint lo incrementa di una volta: la revisione non deriva più dal
  // turno (fonte di collisioni fra run multi-evento e percorso ordinario).
  try {
    db.exec("ALTER TABLE games ADD COLUMN world_revision INTEGER NOT NULL DEFAULT 0");
    console.log('[Migration] Added world_revision to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) throw e;
  }

  // F02 passo 1: ramo corrente della partita (§9.4). L’id è quello del ramo
  // principale; rami alternativi e restore cronologico arrivano con F04.
  try {
    db.exec("ALTER TABLE games ADD COLUMN head_branch_id TEXT");
    console.log('[Migration] Added head_branch_id to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) throw e;
  }

  // M01 passo 4 (MAT18): impronta di contenuto del catalogo simulation/ con
  // cui il mondo è stato generato. Mondi generati PRIMA di M01 hanno NULL:
  // sono riusabili solo da template senza catalogo (comportamento legacy).
  try {
    db.exec("ALTER TABLE worlds ADD COLUMN catalog_fingerprint TEXT DEFAULT NULL");
    console.log('[Migration] Added catalog_fingerprint to worlds');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) throw e;
  }

  // M02 µ2 (MAT04): ledger append-only (maestro §6.2, §4.3). Una riga = un
  // movimento con chiave unica (branch_id, effect_id, entry_index): la
  // ripetizione è no-op verificata, NON un secondo pagamento. Denaro in
  // unità monetarie minime, materiali in unità base; delta > 0 passa da
  // from_ref a to_ref (entrambi NULL solo per creazione/uscita).
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      effect_id TEXT NOT NULL,
      entry_index INTEGER NOT NULL,
      cause TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('money', 'material')),
      unit_id TEXT NOT NULL,
      from_ref TEXT,
      to_ref TEXT,
      owner_ref TEXT,
      delta TEXT NOT NULL,
      at_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_scope_effect_entry ON ledger_entries (branch_id, effect_id, entry_index)',
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_ledger_branch_unit ON ledger_entries (branch_id, kind, unit_id)',
  );
  // M07 µ4b: provenienza di proprietà dei materiali. Nessun backfill di
  // righe storiche: owner ignoto resta ignoto e non abilita una minStock.
  try { db.exec('ALTER TABLE ledger_entries ADD COLUMN owner_ref TEXT'); }
  catch (error) {
    if (!(error instanceof Error) || !error.message.includes('duplicate column name')) throw error;
  }

  // M06 µ5b: effetti strict generati dal server; la LLM può citare soltanto
  // un effectId staged sullo stesso ramo/revisione, consumabile una volta.
  db.exec(`CREATE TABLE IF NOT EXISTS strict_effect_staging (
    game_id TEXT NOT NULL, branch_id TEXT NOT NULL, anchor_revision INTEGER NOT NULL,
    effect_id TEXT NOT NULL, kind TEXT NOT NULL, payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'staged', consumed_at TEXT,
    PRIMARY KEY (branch_id, effect_id)
  )`);

  // M06 µ5c-2: stato progetto runtime per tick server-staged/versionati.
  db.exec(`CREATE TABLE IF NOT EXISTS project_runtime_states (
    game_id TEXT NOT NULL, branch_id TEXT NOT NULL, project_id TEXT NOT NULL,
    plan_json TEXT NOT NULL, state_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (branch_id, project_id)
  )`);

  // M06 µ5d: input canonici server per i producer M04/M05.
  db.exec(`CREATE TABLE IF NOT EXISTS strict_ledger_schedule (
    game_id TEXT NOT NULL, branch_id TEXT NOT NULL, effect_id TEXT NOT NULL,
    entry_json TEXT NOT NULL, due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled',
    PRIMARY KEY (branch_id, effect_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS project_work_schedule (
    game_id TEXT NOT NULL, branch_id TEXT NOT NULL, effect_id TEXT NOT NULL,
    project_id TEXT NOT NULL, phase_id TEXT NOT NULL, work_done TEXT NOT NULL,
    due_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled',
    PRIMARY KEY (branch_id, effect_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS shipment_runtime_states (
    game_id TEXT NOT NULL, branch_id TEXT NOT NULL, shipment_id TEXT NOT NULL,
    shipment_json TEXT NOT NULL, transport_authorized INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (branch_id, shipment_id)
  )`);

  // M02 µ3 (MAT05): prenotazioni. `reservations` conserva il residuo
  // committed; `reservation_operations` dà idempotenza a consume/release.
  // Il consume appende anche il ledger nella stessa transazione: nessuna
  // doppia sottrazione. Amount TEXT è sempre IntString, mai SUM() SQL.
  db.exec(`
    CREATE TABLE IF NOT EXISTS reservations (
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      reservation_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('money', 'material')),
      unit_id TEXT NOT NULL,
      holder_ref TEXT NOT NULL,
      initial_amount TEXT NOT NULL,
      remaining_amount TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'consumed', 'released')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (branch_id, reservation_id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS reservation_operations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id TEXT NOT NULL,
      reservation_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      operation_type TEXT NOT NULL CHECK (operation_type IN ('consume', 'release')),
      amount TEXT NOT NULL,
      ledger_effect_id TEXT,
      ledger_entry_index INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, reservation_id, operation_id)
    )
  `);
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_reservations_available ON reservations (branch_id, kind, unit_id, holder_ref, status)",
  );

  // M02 µ4 (MAT36): finanza separata. Cassa/escrow restano conti money nel
  // ledger; qui vivono autorizzazioni, debiti, flussi datati e loro stato.
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_appropriations (
      game_id TEXT NOT NULL, branch_id TEXT NOT NULL, appropriation_id TEXT NOT NULL,
      account_ref TEXT NOT NULL, currency_id TEXT NOT NULL, authorized_amount TEXT NOT NULL,
      committed_amount TEXT NOT NULL DEFAULT '0', spent_amount TEXT NOT NULL DEFAULT '0',
      PRIMARY KEY (branch_id, appropriation_id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_debts (
      game_id TEXT NOT NULL, branch_id TEXT NOT NULL, debt_id TEXT NOT NULL,
      lender_ref TEXT NOT NULL, borrower_ref TEXT NOT NULL, currency_id TEXT NOT NULL,
      limit_amount TEXT NOT NULL, rate_numerator TEXT NOT NULL, rate_denominator TEXT NOT NULL,
      maturity_date TEXT NOT NULL, drawn_amount TEXT NOT NULL DEFAULT '0',
      principal_outstanding TEXT NOT NULL DEFAULT '0', accrued_interest TEXT NOT NULL DEFAULT '0',
      carry_numerator TEXT NOT NULL DEFAULT '0', PRIMARY KEY (branch_id, debt_id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_escrows (
      game_id TEXT NOT NULL, branch_id TEXT NOT NULL, escrow_id TEXT NOT NULL,
      buyer_ref TEXT NOT NULL, seller_ref TEXT NOT NULL, escrow_ref TEXT NOT NULL,
      currency_id TEXT NOT NULL, amount TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('draft','funded','released','refunded')),
      PRIMARY KEY (branch_id, escrow_id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_cashflows (
      game_id TEXT NOT NULL, branch_id TEXT NOT NULL, cashflow_id TEXT NOT NULL,
      debtor_ref TEXT NOT NULL, creditor_ref TEXT NOT NULL, currency_id TEXT NOT NULL,
      due_date TEXT NOT NULL, amount TEXT NOT NULL, outstanding_amount TEXT NOT NULL,
      legal_priority INTEGER NOT NULL, partial_allowed INTEGER NOT NULL,
      shortage_policy TEXT NOT NULL CHECK (shortage_policy IN ('arrears','default')),
      status TEXT NOT NULL CHECK (status IN ('scheduled','paid','arrears','default')),
      PRIMARY KEY (branch_id, cashflow_id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_operations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, branch_id TEXT NOT NULL,
      entity_kind TEXT NOT NULL, entity_id TEXT NOT NULL, operation_id TEXT NOT NULL,
      operation_type TEXT NOT NULL, amount TEXT NOT NULL, reference_id TEXT,
      ledger_effect_id TEXT, ledger_entry_index INTEGER, detail TEXT,
      UNIQUE (branch_id, entity_kind, entity_id, operation_id)
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_finance_cashflow_due ON finance_cashflows (branch_id, due_date, legal_priority, status)");

  // M07 µ1 (MAT31): mandati di delega (maestro §7.5). `mandates` conserva
  // tetto/periodo/whitelist/fornitori/prezzo e il plafond già consumato;
  // `mandate_executions` dà idempotenza: ogni esecuzione cita mandateId e
  // consuma il plafond UNA volta (chiave unica branch+mandate+execution).
  // Amount TEXT è sempre IntString, mai SUM() SQL.
  db.exec(`
    CREATE TABLE IF NOT EXISTS mandates (
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      mandate_id TEXT NOT NULL,
      title TEXT NOT NULL,
      currency_id TEXT NOT NULL,
      ceiling TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      whitelist TEXT NOT NULL,
      suppliers TEXT NOT NULL,
      price_limit TEXT,
      resource_id TEXT,
      min_stock TEXT,
      no_new_debt INTEGER NOT NULL DEFAULT 0,
      spent TEXT NOT NULL DEFAULT '0',
      status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'cancelled')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (branch_id, mandate_id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mandate_executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id TEXT NOT NULL,
      mandate_id TEXT NOT NULL,
      execution_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      supplier TEXT NOT NULL,
      amount TEXT NOT NULL,
      price TEXT,
      quantity TEXT,
      at_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, mandate_id, execution_id)
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_mandates_active ON mandates (branch_id, status)");

  // M07 µ4: eccezioni/decisioni generate SOLO dal tick strict quando una
  // scorta minima è sotto soglia. Non sono ordini né autorizzazioni: nessun
  // acquisto automatico in assenza di quantità/prezzo verificati (§7.5).
  db.exec(`
    CREATE TABLE IF NOT EXISTS mandate_decisions (
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      mandate_id TEXT NOT NULL,
      decision_kind TEXT NOT NULL CHECK (decision_kind IN ('stock_shortfall_authorized','stock_shortfall_outside_authorization')),
      resource_id TEXT NOT NULL,
      min_stock TEXT NOT NULL,
      available_stock TEXT NOT NULL,
      shortfall TEXT NOT NULL,
      as_of_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open','acknowledged','resolved')),
      PRIMARY KEY (branch_id, mandate_id)
    )
  `);
  // Upgrade conservativo delle prime build µ4: non esistono due decisioni
  // valide per lo stesso mandato. Un duplicato storico viene riesaminato al
  // tick, senza eseguire azioni; teniamo l'ultima fotografia disponibile.
  db.exec(`DELETE FROM mandate_decisions WHERE rowid NOT IN (
    SELECT MAX(rowid) FROM mandate_decisions GROUP BY branch_id, mandate_id
  )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_mandate_decision_one_per_mandate ON mandate_decisions (branch_id, mandate_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_mandate_decisions_open ON mandate_decisions (game_id, branch_id, status)');

  // F02 passo 1: rami canonici della partita (§9.4). Il checkpoint origine di
  // ogni ramo è immutabile; i rami figli nascono da un checkpoint esistente.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_branches (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      name TEXT NOT NULL,
      parent_branch_id TEXT,
      origin_checkpoint_id TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // F02 passo 1: outbox degli eventi (§9.3). La pubblicazione SSE legge solo
  // eventi prima committati qui con ID stabili: il publisher è separato,
  // ripetibile e non blocca la transazione canonica.
  db.exec(`
    CREATE TABLE IF NOT EXISTS simulation_outbox (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      payload TEXT NOT NULL,
      delivery_state TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      published_at TEXT,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_outbox_game_sequence
      ON simulation_outbox(game_id, sequence)
  `);

  // Migration (Этап 2): сложность игры (story/easy/normal/hard/very_hard)
  try {
    db.exec("ALTER TABLE games ADD COLUMN difficulty TEXT DEFAULT 'normal'");
    console.log('[Migration] Added difficulty to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Migration (Этап 2): консолидированная история + до какого раунда она покрывает
  try {
    db.exec("ALTER TABLE games ADD COLUMN consolidated_history TEXT DEFAULT ''");
    db.exec("ALTER TABLE games ADD COLUMN consolidated_up_to INTEGER DEFAULT 0");
    console.log('[Migration] Added consolidation columns to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Migration: aliquota fiscale scelta dal giocatore (% del PIL). NULL = il
  // motore usa l'aliquota calcolata dal profilo del paese.
  try {
    db.exec('ALTER TABLE games ADD COLUMN tax_rate_pct REAL DEFAULT NULL');
    console.log('[Migration] Added tax_rate_pct to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Migration (WS-GOV-ADVISOR-HISTORICAL-BASELINE): background storico reale
  // del paese fino alla data iniziale. Generato una volta e reso canonico per
  // la partita, così il Consulente non riparte da zero a ogni sessione.
  try {
    db.exec("ALTER TABLE games ADD COLUMN historical_baseline TEXT DEFAULT ''");
    console.log('[Migration] Added historical_baseline to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Migration (C3): stato del bootstrap del Dossier nazionale PERSISTITO.
  // Era solo in memoria (`session-registry`): dopo un riavvio una partita con
  // il profilo fallito tornava `ready` e diventava giocabile con dati di
  // default. NULL = partita creata prima di questa colonna (legacy), non un
  // fallimento: la riga si comporta come prima.
  try {
    db.exec("ALTER TABLE games ADD COLUMN bootstrap_status TEXT DEFAULT NULL");
    console.log('[Migration] Added bootstrap status to games');
  } catch (e: any) {
    // Solo la colonna già presente è un esito atteso: un errore vero non deve
    // sparire lasciando la colonna mancante e il warm-up muto (C3).
    if (!e.message.includes('duplicate column name')) throw e;
  }
  try {
    db.exec("ALTER TABLE games ADD COLUMN bootstrap_error TEXT DEFAULT NULL");
    console.log('[Migration] Added bootstrap error to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) throw e;
  }

  // Players table
  db.exec(`
    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      name TEXT NOT NULL,
      region_id TEXT NOT NULL,
      color TEXT DEFAULT '#FF0000',
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Migration: players.polity_id — the polity the player controls.
  // Needed because region owners change hands (conquest), so the player's
  // polity cannot be derived from region ownership after the fact.
  try {
    db.exec("ALTER TABLE players ADD COLUMN polity_id TEXT");
    console.log('[Migration] Added polity_id to players');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Column already exists
    }
  }
  // Backfill polity_id for existing players from their home region's owner.
  db.exec(`
    UPDATE players SET polity_id = (
      SELECT wr.owner FROM world_regions wr
      JOIN games g ON g.world_id = wr.world_id
      WHERE wr.id = players.region_id AND g.id = players.game_id
    )
    WHERE polity_id IS NULL
  `);

  // Migration: worlds.start_date — legacy copies may predate the column. It must
  // exist BEFORE the baseline import below reads it; otherwise a legacy save
  // aborts initDatabase with `no such column: w.start_date`.
  try {
    db.exec("ALTER TABLE worlds ADD COLUMN start_date TEXT DEFAULT '1951-01-01'");
    console.log('[Migration] Added start_date to worlds');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Column already exists
    }
  }

  // Initial country profiles are generated once, never on Government reads.
  db.exec(`CREATE TABLE IF NOT EXISTS game_country_initial_profiles (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    polity_id TEXT NOT NULL,
    profile_json TEXT NOT NULL,
    PRIMARY KEY (game_id, polity_id)
  )`);

  // Stime militari iniziali degli NPC (fase B): cache condivisa fra partite
  // compatibili. La chiave è l'impronta degli input effettivi dello scenario
  // (`npcEstimateKey`): nessun ID di partita, nessuna riga per-game, quindi una
  // stima riusabile non si duplica. Il payload è la sola sezione militare
  // validata; il servizio la rivalida al riuso (una cache non è una fonte).
  db.exec(`CREATE TABLE IF NOT EXISTS game_npc_initial_estimates (
    cache_key TEXT PRIMARY KEY,
    military_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);

  // Real history is immutable per game/polity/divergence, shared across branches.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_polity_historical_baselines (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      polity_id TEXT NOT NULL,
      country_name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      historical_background TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 2,
      PRIMARY KEY (game_id, polity_id, start_date)
    )
  `);
  // H05 — Situazione della nazione alla data di partenza (presente + direzione).
  // Immutabile per game/polity/divergence come la baseline storica: si genera
  // una volta e si legge sempre.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_polity_nation_situations (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      polity_id TEXT NOT NULL,
      country_name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      situation TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (game_id, polity_id, start_date)
    )
  `);
  // Import the previous player-only background once. `worlds.start_date` is
  // guaranteed by the migration above; the remaining guards only protect against
  // exotic schemas and keep the import idempotent. Consumers apply the stricter
  // cutoff to these version-1 rows; no new writes use games.historical_baseline.
  const columnsOf = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>).map(row => row.name));
  const hasWorldStart = columnsOf('worlds').has('start_date');
  const hasPlayerPolity = columnsOf('players').has('polity_id');
  const hasGameCreated = columnsOf('games').has('created_at');
  if (hasWorldStart && hasPlayerPolity) {
    db.exec(`
      INSERT OR IGNORE INTO game_polity_historical_baselines
        (game_id, polity_id, country_name, start_date, historical_background, generated_at, version)
      SELECT g.id, p.polity_id, p.polity_id, w.start_date, g.historical_baseline,
        ${hasGameCreated ? 'COALESCE(g.created_at, CURRENT_TIMESTAMP)' : 'CURRENT_TIMESTAMP'}, 1
      FROM games g JOIN worlds w ON w.id = g.world_id JOIN players p ON p.game_id = g.id
      WHERE p.rowid = (SELECT MIN(first.rowid) FROM players first WHERE first.game_id = g.id)
        AND p.polity_id IS NOT NULL AND p.polity_id != ''
        AND w.start_date IS NOT NULL AND w.start_date != ''
        AND COALESCE(g.historical_baseline, '') != ''
    `);
  }

  // WS-CONSULENTE-PAX — Memoria del briefing del consulente, per partita, ramo e
  // turno (§5.4). `payload` è il riassunto compatto (`PaxBriefingMemory`):
  // sopravvive al riavvio e si rilegge al turno dopo. Il ramo è la chiave: un
  // fork non eredita le righe del ramo da cui è nato, e la lettura del turno
  // precedente risale la catena dei genitori (`game_branches.parent_branch_id`)
  // fermandosi al primo ramo con una riga; un ramo fratello non antenato resta
  // invisibile, come il resto dello stato di gioco.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_advisor_briefings (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      date TEXT NOT NULL,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (game_id, branch_id, turn)
    )
  `);

  // Actions table
  db.exec(`
    CREATE TABLE IF NOT EXISTS actions (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      player_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Run di simulazione: audit persistente di un salto, anche quando il lotto
  // è vuoto oppure si arresta senza eventi.
  db.exec(`
    CREATE TABLE IF NOT EXISTS simulation_runs (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      idempotency_key TEXT,
      status TEXT NOT NULL,
      start_date TEXT NOT NULL,
      target_date TEXT,
      checkpoint_date TEXT,
      checkpoint_id TEXT,
      turn INTEGER,
      error TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_simulation_runs_game_created ON simulation_runs(game_id, created_at DESC)');
  // F05 µ1: job asincroni del salto — accettazione 202, claim/lease del
  // worker, idempotenza per (game_id, idempotency_key) con hash del payload.
  db.exec(`
    CREATE TABLE IF NOT EXISTS simulation_jobs (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      idempotency_key TEXT,
      run_id TEXT,
      lease_owner TEXT,
      lease_expires_at TEXT,
      error TEXT,
      error_name TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_game_status ON simulation_jobs(game_id, status)');
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_game_key ON simulation_jobs(game_id, idempotency_key)'); } catch (e: any) {
    if (!String(e?.message || '').includes('already exists')) console.warn('[DB] idx_jobs_game_key:', e?.message);
  }
  try { db.exec('ALTER TABLE simulation_jobs ADD COLUMN error_name TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  try { db.exec('ALTER TABLE simulation_jobs ADD COLUMN result_json TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  try { db.exec('ALTER TABLE simulation_runs ADD COLUMN checkpoint_id TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  try { db.exec('ALTER TABLE simulation_runs ADD COLUMN idempotency_key TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  // F02 passo 1: hash del payload associato a una chiave di idempotenza.
  // Stessa chiave con payload diverso = conflitto (C09), non riuso silenzioso.
  try { db.exec('ALTER TABLE simulation_runs ADD COLUMN idempotency_hash TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  // §9.3: playback «un evento alla volta» per i salti fissi. Le proposte
  // future non applicate restano nel run (non nel checkpoint) finché il
  // giocatore non le autorizza con «Continua».
  try { db.exec('ALTER TABLE simulation_runs ADD COLUMN pending_state TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_simulation_runs_idempotency ON simulation_runs(game_id, idempotency_key) WHERE idempotency_key IS NOT NULL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS simulation_checkpoints (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      turn INTEGER NOT NULL,
      game_date TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES simulation_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  // F04 §9.4.1: hash semantico del payload — validazione del restore prima
  // della mutazione; catalogo assente o hash incompatibile rifiuta il restore.
  try { db.exec('ALTER TABLE simulation_checkpoints ADD COLUMN content_hash TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_simulation_checkpoints_run ON simulation_checkpoints(run_id, revision DESC)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS simulation_events (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      checkpoint_id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      game_date TEXT NOT NULL,
      headline TEXT NOT NULL,
      detail TEXT NOT NULL,
      source TEXT NOT NULL,
      source_action_ids TEXT NOT NULL DEFAULT '[]',
      FOREIGN KEY (run_id) REFERENCES simulation_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (checkpoint_id) REFERENCES simulation_checkpoints(id) ON DELETE CASCADE,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_simulation_events_run_date ON simulation_events(run_id, game_date, id)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS simulation_action_outcomes (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      action_id TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      event_headlines TEXT NOT NULL DEFAULT '[]',
      FOREIGN KEY (run_id) REFERENCES simulation_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_simulation_action_outcomes_run_action ON simulation_action_outcomes(run_id, action_id)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS ongoing_processes (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      source_action_id TEXT NOT NULL,
      source_run_id TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ongoing',
      started_date TEXT NOT NULL,
      expected_date TEXT,
      /* Data di gioco in cui il motore ha chiuso il progetto (non il tempo reale). */
      completed_date TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
      FOREIGN KEY (source_run_id) REFERENCES simulation_runs(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_ongoing_processes_action ON ongoing_processes(game_id, source_action_id)');
  // Percentuale di completamento e nota di rischio dei progetti in corso.
  try { db.exec('ALTER TABLE ongoing_processes ADD COLUMN progress INTEGER'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE ongoing_processes ADD COLUMN progress_note TEXT'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE ongoing_processes ADD COLUMN completed_date TEXT'); } catch { /* già presente */ }

  // Pressioni di pace: le sfide interne ed esterne del turno. Determinate dal
  // motore dagli indicatori reali, scelte dal giocatore (o lasciate scadere).
  // Migrazione: la prima stesura usava `id` come chiave globale e due partite
  // con le stesse sfide si annullavano a vicenda; la chiave ora è composta.
  try {
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='game_pressures'").get() as any)?.sql || '';
    if (sql && !/PRIMARY KEY\s*\(\s*game_id/i.test(sql)) db.exec('DROP TABLE game_pressures');
  } catch { /* tabella assente: la crea lo statement sotto */ }
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_pressures (
      id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      polity_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      template TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      severity INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT '',
      options TEXT NOT NULL DEFAULT '[]',
      inaction TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      created_date TEXT NOT NULL,
      created_turn INTEGER NOT NULL,
      resolved_date TEXT,
      resolved_option TEXT,
      resolution TEXT,
      PRIMARY KEY (game_id, id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_game_pressures_game_status ON game_pressures(game_id, status, created_turn)');
  // GAMEPLAY-LONG: la finestra di decisione di una sfida è in GIORNI DI
  // CALENDARIO (durata + scadenza) e `escalated` ricorda che una sfida grave è
  // già peggiorata una volta: non si applica due volte la stessa conseguenza.
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN duration_days INTEGER'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN deadline_date TEXT'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN escalated INTEGER NOT NULL DEFAULT 0'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN escalated_date TEXT'); } catch { /* già presente */ }
  // WS-GOV-SITUATIONS-HARDENING P4 — Provenienza ESPLICITA scritta dal motore:
  // una Pressure generata come conseguenza dichiara da quale decisione nasce,
  // senza dedurla dal template.
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN origin_type TEXT'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN origin_source_pressure_id TEXT'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN origin_source_act_id TEXT'); } catch { /* già presente */ }
  // WS-GOV-SITUATIONS-HARDENING P1 — La chiave di firma dell'atto che ha
  // risolto la Pressure: un retry con la stessa chiave è idempotente.
  try { db.exec('ALTER TABLE game_pressures ADD COLUMN resolved_signature_key TEXT'); } catch { /* già presente */ }

  // GAMEPLAY-LONG: registro strutturato degli impegni (trattati, promesse,
  // ultimatum, accordi). Versioni append-only come l'agenda: il rewind fa
  // riemergere lo stato precedente e la cronaca può consolidarsi senza
  // portarsi via ciò che è stato firmato.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_commitments (
      id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'main',
      commitment_key TEXT NOT NULL,
      commitment_id TEXT NOT NULL,
      type TEXT NOT NULL,
      actor TEXT NOT NULL,
      counterparty TEXT,
      description TEXT NOT NULL DEFAULT '',
      importance INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'active',
      created_date TEXT NOT NULL,
      created_turn INTEGER NOT NULL,
      deadline TEXT,
      source_event_id TEXT,
      note TEXT NOT NULL DEFAULT '',
      updated_date TEXT NOT NULL,
      updated_turn INTEGER NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (game_id, branch_id, id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_game_commitments_lookup ON game_commitments(game_id, branch_id, status, importance)');

  // P3 — Giornale delle offerte di consultazione sui transiti. ADDITIVO: una
  // riga è l'unica fonte di termini e consenso di un'offerta; non duplica lo
  // stato dell'impegno (che resta in `game_commitments`). `commitment_id` è la
  // prova della conferma. Nessun collegamento ON DELETE verso `chats`: il
  // ripristino delle chat non deve cancellare implicitamente le offerte; le
  // regole di restore appartengono al blocco B2.
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_transit_offers (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      player_polity_id TEXT NOT NULL,
      counterparty_polity_id TEXT NOT NULL,
      request_token TEXT NOT NULL,
      request_payload TEXT NOT NULL,
      requested_days INTEGER NOT NULL,
      relationship TEXT NOT NULL,
      difficulty TEXT NOT NULL,
      engine_decision TEXT NOT NULL,
      supported_days INTEGER,
      status TEXT NOT NULL DEFAULT 'proposed',
      selected_days INTEGER,
      version INTEGER NOT NULL DEFAULT 1,
      anchor_turn INTEGER NOT NULL,
      anchor_date TEXT NOT NULL,
      anchor_world_revision INTEGER NOT NULL,
      commitment_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      decided_at TEXT,
      CHECK (player_polity_id <> counterparty_polity_id),
      CHECK (requested_days IN (30, 60, 90)),
      CHECK (supported_days IS NULL OR supported_days IN (30, 60, 90)),
      CHECK (selected_days IS NULL OR selected_days IN (30, 60, 90)),
      CHECK (engine_decision IN ('accepted', 'countered', 'refused')),
      CHECK (status IN ('proposed', 'confirmed', 'rejected')),
      CHECK (version >= 1),
      CHECK (anchor_turn >= 1),
      CHECK (anchor_world_revision >= 0),
      CHECK ((engine_decision = 'refused' AND supported_days IS NULL)
          OR (engine_decision IN ('accepted', 'countered') AND supported_days IS NOT NULL)),
      CHECK ((status = 'confirmed' AND commitment_id IS NOT NULL AND selected_days IS NOT NULL)
          OR (status <> 'confirmed' AND commitment_id IS NULL AND selected_days IS NULL)),
      CHECK (selected_days IS NULL OR selected_days = supported_days),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_chat_transit_offers_token
    ON chat_transit_offers(game_id, branch_id, chat_id, request_token)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_chat_transit_offers_chat
    ON chat_transit_offers(game_id, branch_id, chat_id, status, anchor_turn)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_chat_transit_offers_commitment
    ON chat_transit_offers(game_id, commitment_id)
  `);

  // GAMEPLAY-LONG: agenda strategica degli NPC. Righe = VERSIONI di un
  // obiettivo (`objective_key` identifica l'istanza): la strategia dura più
  // turni e il rewind fa riemergere la versione precedente.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_npc_agenda (
      id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'main',
      objective_key TEXT NOT NULL,
      polity_id TEXT NOT NULL,
      type TEXT NOT NULL,
      target_polity_id TEXT,
      target_region_id TEXT,
      description TEXT NOT NULL DEFAULT '',
      priority INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'active',
      progress REAL NOT NULL DEFAULT 0,
      measure TEXT NOT NULL DEFAULT 'events',
      baseline REAL,
      reason TEXT NOT NULL DEFAULT '',
      created_date TEXT NOT NULL,
      created_turn INTEGER NOT NULL,
      review_date TEXT NOT NULL,
      reviewed_date TEXT NOT NULL,
      reviewed_turn INTEGER NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (game_id, branch_id, id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_game_npc_agenda_lookup ON game_npc_agenda(game_id, branch_id, polity_id, status)');

  // GAMEPLAY-LONG: memoria politica delle fazioni. Il motore registra le
  // decisioni che riguardano una fazione (favore, torto, richiesta ignorata,
  // impegno mantenuto o tradito); la fotografia del governo vi aggiunge il
  // termine politico. Righe immutabili: si potano solo col rewind.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_faction_memory (
      id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'main',
      polity_id TEXT NOT NULL,
      faction_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      lever TEXT,
      weight REAL NOT NULL DEFAULT 0,
      turn INTEGER NOT NULL,
      game_date TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      source_event_id TEXT,
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (game_id, branch_id, id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_game_faction_memory_lookup ON game_faction_memory(game_id, branch_id, polity_id, turn)');

  // WS-MINISTER-UX-05 — Memoria conversazionale del ministro, SEPARATA dai numeri
  // del mondo. ADDITIVA: nessuna migrazione dei dati esistenti, nessun
  // riferimento a entità di gioco (solo l'identità di scope partita/ramo/sedia/
  // mandato). Le righe si aggiornano per chiave e si potano al rewind; con
  // memoria vuota le partite esistenti si comportano esattamente come prima.
  db.exec(`
    CREATE TABLE IF NOT EXISTS minister_memory (
      game_id     TEXT NOT NULL,
      branch_id   TEXT NOT NULL DEFAULT '',
      seat        TEXT NOT NULL,
      mandate     TEXT NOT NULL,
      record_id   TEXT NOT NULL,
      kind        TEXT NOT NULL,
      state       TEXT NOT NULL,
      summary     TEXT NOT NULL,
      reason      TEXT,
      refs_json   TEXT NOT NULL,
      record_date TEXT NOT NULL,
      record_turn INTEGER,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (game_id, branch_id, seat, mandate, record_id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_minister_memory_scope ON minister_memory(game_id, branch_id, seat, mandate)');

  // JEV-W1: narrative memory only. Existing minister_memory remains authoritative
  // for its records; no migration or copying between the two stores.
  db.exec(`
    CREATE TABLE IF NOT EXISTS jev_memory (
      id TEXT NOT NULL,
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT '',
      scope TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      type TEXT NOT NULL,
      game_date TEXT NOT NULL,
      turn INTEGER,
      created_at TEXT NOT NULL,
      title TEXT,
      text TEXT NOT NULL,
      actors_json TEXT NOT NULL,
      topics_json TEXT NOT NULL,
      importance REAL NOT NULL,
      confidence REAL NOT NULL,
      status TEXT NOT NULL,
      lifecycle TEXT NOT NULL,
      source_event_ids_json TEXT,
      parent_memory_ids_json TEXT,
      access_count INTEGER NOT NULL DEFAULT 0,
      last_accessed_at TEXT,
      metadata_json TEXT,
      PRIMARY KEY (id, game_id, branch_id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_jev_game ON jev_memory(game_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_jev_scope ON jev_memory(game_id, branch_id, scope, scope_key)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_jev_date ON jev_memory(game_id, branch_id, game_date)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_jev_status ON jev_memory(game_id, branch_id, status)');

  // Stato di crisi della partita: giorni di criticità accumulati per dimensione
  // (una volta erano «turni consecutivi», ora è TEMPO CALENDARIO trascorso),
  // gli avanzamenti in cui la criticità è stata osservata e l'eventuale epilogo
  // (rivoluzione, default, invasione).
  //
  // CRISIS-RESIDUAL P0.2: la crisi è **per ramo**, non per partita. Due rami
  // della stessa partita devono poter divergere (uno risolve, l'altro peggiora)
  // e il rewind deve ripristinare lo stato del punto precedente invece di
  // azzerarlo. L'identificatore del ramo è quello canonico di tutti gli altri
  // sistemi (`games.head_branch_id`), non un secondo modello di branching.
  const CRISIS_TABLE_SQL = `
    CREATE TABLE IF NOT EXISTS game_crisis_state (
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'main',
      revolt_streak INTEGER NOT NULL DEFAULT 0,
      insolvency_streak INTEGER NOT NULL DEFAULT 0,
      invasion_streak INTEGER NOT NULL DEFAULT 0,
      revolt_episodes INTEGER NOT NULL DEFAULT 0,
      insolvency_episodes INTEGER NOT NULL DEFAULT 0,
      invasion_episodes INTEGER NOT NULL DEFAULT 0,
      overall TEXT NOT NULL DEFAULT 'calm',
      ending_kind TEXT,
      ending_dimension TEXT,
      ending_title TEXT,
      ending_summary TEXT,
      ending_date TEXT,
      ending_turn INTEGER,
      updated_turn INTEGER NOT NULL DEFAULT 0,
      updated_date TEXT,
      PRIMARY KEY (game_id, branch_id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `;
  db.exec(CRISIS_TABLE_SQL);
  // GAMEPLAY-LONG: le colonne `*_streak` contengono ora i GIORNI di criticità
  // accumulati (retrocompatibili: nei vecchi salvataggi 0-3 giorni). Qui si
  // aggiungono i contatori degli avvertimenti osservati. La migrazione avviene
  // PRIMA della ricostruzione del PK, così la tabella legacy è già completa.
  try { db.exec('ALTER TABLE game_crisis_state ADD COLUMN revolt_episodes INTEGER NOT NULL DEFAULT 0'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE game_crisis_state ADD COLUMN insolvency_episodes INTEGER NOT NULL DEFAULT 0'); } catch { /* già presente */ }
  try { db.exec('ALTER TABLE game_crisis_state ADD COLUMN invasion_episodes INTEGER NOT NULL DEFAULT 0'); } catch { /* già presente */ }
  // Migrazione ADDITIVA dei salvataggi con PK sul solo `game_id`: le righe
  // esistenti passano al ramo corrente della partita senza perdere un giorno di
  // criticità né l'epilogo. Nessuna riga viene cancellata.
  const crisisColumns = db.prepare('PRAGMA table_info(game_crisis_state)').all() as Array<{ name?: string }>;
  if (!crisisColumns.some(column => column.name === 'branch_id')) {
    db.exec(`
      ALTER TABLE game_crisis_state RENAME TO game_crisis_state_legacy;
      ${CRISIS_TABLE_SQL};
      INSERT INTO game_crisis_state
        (game_id, branch_id, revolt_streak, insolvency_streak, invasion_streak,
         revolt_episodes, insolvency_episodes, invasion_episodes, overall,
         ending_kind, ending_dimension, ending_title, ending_summary, ending_date, ending_turn,
         updated_turn, updated_date)
      SELECT legacy.game_id,
             COALESCE(games.head_branch_id, 'main'),
             legacy.revolt_streak, legacy.insolvency_streak, legacy.invasion_streak,
             legacy.revolt_episodes, legacy.insolvency_episodes, legacy.invasion_episodes,
             legacy.overall,
             legacy.ending_kind, legacy.ending_dimension, legacy.ending_title,
             legacy.ending_summary, legacy.ending_date, legacy.ending_turn,
             legacy.updated_turn, legacy.updated_date
        FROM game_crisis_state_legacy legacy
        LEFT JOIN games ON games.id = legacy.game_id;
      DROP TABLE game_crisis_state_legacy;
    `);
  }

  // Stato dinamico delle regioni di una singola partita. Geometria e metadati
  // restano nel world, ma proprietario/economia/oggetti non sono condivisi.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_regions (
      game_id TEXT NOT NULL,
      region_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      color TEXT NOT NULL,
      population REAL NOT NULL,
      gdp REAL NOT NULL,
      military_power REAL NOT NULL,
      objects TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (game_id, region_id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Nullable for pre-occupation games; keep the authored world immutable.
  const gameRegionColumns = new Set((db.prepare('PRAGMA table_info(game_regions)').all() as { name: string }[]).map(row => row.name));
  if (!gameRegionColumns.has('occupation')) db.exec('ALTER TABLE game_regions ADD COLUMN occupation TEXT');
  if (!gameRegionColumns.has('region_status')) db.exec('ALTER TABLE game_regions ADD COLUMN region_status TEXT');

  // Relazioni diplomatiche di una singola partita. Le relazioni del world
  // restano il baseline del preset e non possono essere mutate da un game.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_relationships (
      game_id TEXT NOT NULL,
      from_polity_id TEXT NOT NULL,
      to_polity_id TEXT NOT NULL,
      relationship TEXT NOT NULL,
      PRIMARY KEY (game_id, from_polity_id, to_polity_id),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Ordini non ancora risolti: devono sopravvivere al riavvio del backend e
  // non possono vivere soltanto nella memoria della GameSession.
  db.exec(`
    CREATE TABLE IF NOT EXISTS pending_actions (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      delivery_status TEXT NOT NULL DEFAULT 'queued',
      execution_status TEXT NOT NULL DEFAULT 'not_started',
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  // WS-GOVUX P5 — ricevuta di accettazione, indipendente dalla coda e dai save.
  // Nessuna FK verso pending_actions: revoca/esecuzione/restore non la cancellano.
  db.exec(`
    CREATE TABLE IF NOT EXISTS action_signature_receipts (
      game_id TEXT NOT NULL,
      request_key TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      action_id TEXT NOT NULL,
      response_json TEXT NOT NULL,
      PRIMARY KEY (game_id, request_key),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  // WS-COUNCIL-REGISTRY — registro additivo delle proposte del Consiglio.
  // `branch_id` usa '' come chiave privata del ramo legacy: il valore pubblico
  // resta `null`, senza confonderlo con un ramo reale. `created_date` e
  // `changed_date` sono date di GIOCO; `created_at`/`updated_at` sono solo
  // ordine tecnico e non vengono mai mostrati come data di gioco.
  // Nessuna FK verso `game_branches`: la chiave legacy '' non è un ramo.
  db.exec(`
    CREATE TABLE IF NOT EXISTS council_proposals (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT '',
      seat TEXT NOT NULL,
      mandate TEXT NOT NULL,
      intent_key TEXT NOT NULL,
      content_json TEXT NOT NULL,
      status TEXT NOT NULL,
      version INTEGER NOT NULL,
      anchor_turn INTEGER NOT NULL,
      anchor_date TEXT NOT NULL,
      anchor_world_revision INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      created_date TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      changed_date TEXT NOT NULL,
      action_id TEXT,
      last_decision TEXT NOT NULL,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  try { db.exec('ALTER TABLE council_proposals ADD COLUMN review_json TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }
  // Dedup semantica dello scope, solo tra le righe attive. Dopo un archivio lo
  // stesso intento può rinascere con un ID nuovo; il vecchio ID resta archiviato
  // e invisibile. `branch_id` usa `''` come chiave privata del ramo legacy (null
  // pubblico), quindi il confronto è stabile anche per quel ramo.
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_council_proposals_intent
    ON council_proposals(game_id, branch_id, seat, mandate, intent_key)
    WHERE archived_at IS NULL
  `);
  // Un ordine canonico appartiene a una sola proposta: una callback che
  // restituisce un ID già collegato non può creare una seconda firma.
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_council_proposals_action
    ON council_proposals(game_id, action_id)
    WHERE action_id IS NOT NULL
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_council_proposals_scope
    ON council_proposals(game_id, branch_id, seat, mandate, archived_at, anchor_turn, anchor_date)
  `);
  // P1 Task C1 — ricevuta tipizzata del rimborso del Tesoro. Tabella
  // **additiva**: una riga per ordine firmato (partita + azione), importo al
  // centesimo di mld e stato `pending`/`applied`/`skipped`. Nessuna FK verso
  // `pending_actions`: la ricevuta resta valida dopo che il turno consuma
  // l'ordine. `branch_id` usa '' come chiave privata del ramo legacy, come il
  // registro del Consiglio. Nessun saldo vive qui: la cassa autoritativa
  // resta in `game_resource_stocks` e viene scritta nello stesso commit.
  db.exec(`
    CREATE TABLE IF NOT EXISTS council_treasury_effects (
      game_id TEXT NOT NULL,
      action_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT '',
      polity_id TEXT NOT NULL,
      intent_key TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      signed_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      applied_date TEXT,
      receipt_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (game_id, action_id),
      CHECK (status IN ('pending', 'applied', 'skipped')),
      CHECK (amount_cents > 0),
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  for (const sql of [
    "ALTER TABLE pending_actions ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'queued'",
    "ALTER TABLE pending_actions ADD COLUMN execution_status TEXT NOT NULL DEFAULT 'not_started'",
    // MG02 µ5 — la dichiarazione d'opera sopravvive al riavvio. Senza, un
    // ordine che nominava una strada ridiventa prosa: nessun cantiere e nessun
    // avviso. NULL per gli ordini in prosa, che restano la maggioranza; le code
    // scritte prima di µ5 hanno NULL e si comportano come prima.
    "ALTER TABLE pending_actions ADD COLUMN work_order_json TEXT DEFAULT NULL",
    // MG03 — il contesto operativo di un progetto: chi paga, chi ha i materiali,
    // in quale regione sorge. Al commit lo conosce chi crea il progetto; dopo un
    // riavvio nessuno lo ricorderebbe, e l'avanzamento non saprebbe dove
    // attingere né dove collocare l'opera.
    "ALTER TABLE project_runtime_states ADD COLUMN context_json TEXT DEFAULT NULL",
    // MG02 µ5 — il cantiere nato da un ordine, per la cronaca e per il reload.
    "ALTER TABLE simulation_action_outcomes ADD COLUMN project_id TEXT DEFAULT NULL",
    // P1 Task C2a — provenienza della ricevuta del Tesoro. Vale 1 solo per una
    // riga **adottata da uno snapshot verificato**: è l'unica prova che può
    // riconoscere il journal originale archiviato dal ripristino di un ramo.
    // Default 0: le righe nate da una firma viva restano fail-closed come in C1.
    "ALTER TABLE council_treasury_effects ADD COLUMN adopted_from_snapshot INTEGER NOT NULL DEFAULT 0",
  ]) {
    try { db.exec(sql); } catch (e: any) {
      if (!e.message.includes('duplicate column name')) throw e;
    }
  }
  // Adapter legacy: lo stato unico resta leggibile, ma non è più l'unica
  // fonte della consegna/attuazione nel percorso F01.
  db.exec(`
    UPDATE pending_actions
    SET delivery_status = CASE WHEN status = 'processing' THEN 'issued' WHEN status = 'completed' THEN 'issued' ELSE 'queued' END,
        execution_status = CASE WHEN status = 'processing' THEN 'in_progress' WHEN status = 'completed' THEN 'completed' ELSE 'not_started' END
    WHERE (status = 'processing' AND delivery_status = 'queued' AND execution_status = 'not_started')
       OR (status = 'completed' AND delivery_status = 'queued' AND execution_status = 'not_started')
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_pending_actions_game_status ON pending_actions(game_id, status, created_at)');

  // Turn results table
  db.exec(`
    CREATE TABLE IF NOT EXISTS turn_results (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      narration TEXT,
      country_response TEXT,
      events TEXT DEFAULT '[]',
      timeline_events TEXT DEFAULT '[]',
      date TEXT,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Serie storica dei conti nazionali (una riga per paese e data di gioco,
  // per ramo). Serve a mostrare tendenze reali nel dossier: nessun valore di
  // trend è calcolato nel browser a partire da una storia inventata.
  db.exec(`
    CREATE TABLE IF NOT EXISTS national_account_history (
      game_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      game_date TEXT NOT NULL,
      turn INTEGER NOT NULL,
      polity_id TEXT NOT NULL,
      account TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (game_id, branch_id, game_date, polity_id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_account_history_game_branch ON national_account_history(game_id, branch_id, polity_id, game_date)');

  // Magazzino materiale persistente (cibo, vestiario, armamenti, carburante,
  // denaro, ricerca e tecnologie). Una riga per partita/polity: le scorte
  // sopravvivono ai salti di tempo, a differenza dei conti ricalcolati.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_resource_stocks (
      game_id TEXT NOT NULL,
      polity_id TEXT NOT NULL,
      stock TEXT NOT NULL DEFAULT '{}',
      updated_turn INTEGER NOT NULL DEFAULT 0,
      updated_date TEXT,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (game_id, polity_id)
    )
  `);
  // Meta-migrazioni una-tantum (idempotenti tra i riavvii).
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);
  const once = (key: string, apply: () => void) => {
    const done = db.prepare('SELECT key FROM schema_meta WHERE key = ?').get(key);
    if (done) return;
    apply();
    db.prepare('INSERT INTO schema_meta (key, applied_at) VALUES (?, ?)').run(key, new Date().toISOString());
  };
  // Il primo seed usava lo stato corrente (partite già avanzate / conquiste):
  // azzera una volta i magazzini perché rinascano dai dati di partenza reali.
  once('resource_stock_seed_from_initial_v2', () => {
    const info = db.prepare('DELETE FROM game_resource_stocks').run();
    if (info.changes) {
      console.log(`[Migration] Magazzini riseedati dai dati iniziali: ${info.changes} righe azzerate`);
    }
  });

  // Arsenale militare (quantità per voce di catalogo: carri, aerei, navi,
  // missili, droni). Separato dalle scorte materiali perché ha una struttura
  // propria (mappa id → quantità) e non partecipa alla produzione giornaliera.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_arsenals (
      game_id TEXT NOT NULL,
      polity_id TEXT NOT NULL,
      units TEXT NOT NULL DEFAULT '{}',
      updated_turn INTEGER NOT NULL DEFAULT 0,
      updated_date TEXT,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (game_id, polity_id)
    )
  `);

  // Riserve e magazzino delle risorse naturali dinamiche (estrazione,
  // esaurimento, commercio). Una riga per partita/polity.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_natural_resources (
      game_id TEXT NOT NULL,
      polity_id TEXT NOT NULL,
      ledger TEXT NOT NULL DEFAULT '{}',
      updated_turn INTEGER NOT NULL DEFAULT 0,
      updated_date TEXT,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (game_id, polity_id)
    )
  `);

  // Ordini di produzione militare con percentuale di completamento. Una riga per
  // ordine: l'avanzamento è del motore, non una dichiarazione del modello.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_production_orders (
      game_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (game_id, order_id)
    )
  `);

  // Ordini di forza eseguiti (chat, atto firmato, Forze): ricevuta persistente
  // con il diff verificato dal motore e il costo addebitato. `chronicled_turn`
  // dice in quale turno la cronaca l'ha riportata (NULL = non ancora).
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_force_receipts (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      game_date TEXT NOT NULL,
      turn INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      rows_json TEXT NOT NULL DEFAULT '[]',
      cost_mld REAL NOT NULL DEFAULT 0,
      timing TEXT NOT NULL DEFAULT '',
      chronicled_turn INTEGER,
      created_at TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_force_receipts_game ON game_force_receipts(game_id, created_at)');

  // OP-OBJECTS PERSISTENT: stato proprio degli oggetti (impianti, navi, flotte,
  // cantieri, equipaggi navali). Una riga per oggetto, `data` JSON: nessuna
  // seconda contabilità, solo lo stato che l'aggregato non può esprimere.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_operational_objects (
      game_id TEXT NOT NULL,
      object_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (game_id, object_id)
    )
  `);

  // Modificatori nazionali proposti dal modello (stabilità, tensione, entrate…),
  // validati e limitati dal motore, con decadimento nel tempo.
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_national_modifiers (
      game_id TEXT NOT NULL,
      polity_id TEXT NOT NULL,
      modifiers TEXT NOT NULL DEFAULT '{}',
      updated_turn INTEGER NOT NULL DEFAULT 0,
      updated_date TEXT,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (game_id, polity_id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS saves (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      name TEXT NOT NULL,
      current_turn INTEGER DEFAULT 1,
      current_date TEXT DEFAULT '1951-01-01',
      data TEXT,
      saved_at TEXT NOT NULL,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  // F04 §9.4.1: hash semantico del payload del salvataggio.
  try { db.exec('ALTER TABLE saves ADD COLUMN content_hash TEXT'); } catch (e: any) {
    if (!e.message.includes('duplicate column')) throw e;
  }

  // Migration: Add current_turn and current_date if they don't exist
  try {
    db.exec("ALTER TABLE saves ADD COLUMN current_turn INTEGER DEFAULT 1");
    console.log('[Migration] Added current_turn to saves');
  } catch (e: any) {
    if (!e.message.includes('duplicate column')) {
      // Column might already exist or SQLite version doesn't support this
    }
  }
  try {
    db.exec("ALTER TABLE saves ADD COLUMN current_date TEXT DEFAULT '1951-01-01'");
    console.log('[Migration] Added current_date to saves');
  } catch (e: any) {
    if (!e.message.includes('duplicate column')) {
      // Column might already exist
    }
  }

  // Timeline: data di gioco e dettagli degli eventi raggiunti a fine turno.
  for (const sql of [
    "ALTER TABLE turn_results ADD COLUMN date TEXT",
    "ALTER TABLE turn_results ADD COLUMN timeline_events TEXT DEFAULT '[]'",
  ]) {
    try {
      db.exec(sql);
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) throw e;
    }
  }
  // B2: la rilettura della prova geografica per evento filtra per partita e
  // periodo del run prima di aprire il JSON della cronaca. L'indice nasce
  // **dopo** le migrazioni delle colonne: su un database reale la tabella può
  // essere nata senza `date`, e un `CREATE INDEX` eseguito prima dell'`ALTER
  // TABLE` farebbe fallire l'avvio con `no such column: date`.
  db.exec('CREATE INDEX IF NOT EXISTS idx_turn_results_game_date ON turn_results(game_id, date)');

  // Chat diplomatiche. participant_key è l'insieme canonico dei partecipanti
  // (giocatore compreso): consente più gruppi che condividono una nazione.
  db.exec(`
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      polity_id TEXT NOT NULL,
      polity_name TEXT NOT NULL,
      polity_color TEXT DEFAULT '#888888',
      participants TEXT NOT NULL DEFAULT '[]',
      participant_key TEXT NOT NULL DEFAULT '',
      subject TEXT,
      dedupe_key TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at TEXT,
      last_message_at TEXT,
      FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      turn INTEGER DEFAULT 0,
      read INTEGER DEFAULT 0,
      sender_name TEXT,
      game_date TEXT,
      created_at TEXT,
      FOREIGN KEY(chat_id) REFERENCES chats(id) ON DELETE CASCADE
    )
  `);

  // Upgrade di database creati dalla vecchia chat uno-a-uno.
  for (const sql of [
    "ALTER TABLE chats ADD COLUMN participants TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE chats ADD COLUMN participant_key TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE chats ADD COLUMN subject TEXT",
    "ALTER TABLE chats ADD COLUMN dedupe_key TEXT",
    "ALTER TABLE chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE chats ADD COLUMN archived_at TEXT",
    "ALTER TABLE chat_messages ADD COLUMN sender_name TEXT",
    "ALTER TABLE chat_messages ADD COLUMN game_date TEXT",
  ]) {
    try {
      db.exec(sql);
    } catch (e: any) {
      if (!e.message.includes('duplicate column')) throw e;
    }
  }

  // La vecchia tabella aveva UNIQUE(game_id, polity_id), che impediva chat
  // [A,B] e [A,C]. SQLite non può rimuovere il vincolo: ricreiamo la tabella.
  const chatSchema = (db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chats'"
  ).get() as { sql?: string } | undefined)?.sql || '';
  if (/UNIQUE\s*\(\s*game_id\s*,\s*polity_id\s*\)/i.test(chatSchema)) {
    db.pragma('foreign_keys = OFF');
    try {
      db.exec(`
        BEGIN;
        CREATE TABLE chats_v2 (
          id TEXT PRIMARY KEY,
          game_id TEXT NOT NULL,
          polity_id TEXT NOT NULL,
          polity_name TEXT NOT NULL,
          polity_color TEXT DEFAULT '#888888',
          participants TEXT NOT NULL DEFAULT '[]',
          participant_key TEXT NOT NULL DEFAULT '',
          subject TEXT,
          dedupe_key TEXT,
          archived INTEGER NOT NULL DEFAULT 0,
          archived_at TEXT,
          created_at TEXT,
          last_message_at TEXT,
          FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE
        );
        INSERT INTO chats_v2
          (id, game_id, polity_id, polity_name, polity_color, participants, participant_key, created_at, last_message_at)
        SELECT id, game_id, polity_id, polity_name, polity_color,
          COALESCE(participants, '[]'), COALESCE(participant_key, ''), created_at, last_message_at
        FROM chats;
        DROP TABLE chats;
        ALTER TABLE chats_v2 RENAME TO chats;
        COMMIT;
      `);
      console.log('[Migration] Removed legacy chats(game_id, polity_id) uniqueness');
    } catch (e) {
      if (db.inTransaction) db.exec('ROLLBACK');
      throw e;
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  // Una chat è una discussione: più discussioni con gli stessi interlocutori
  // possono coesistere (le precedenti vanno in archivio). Il vecchio indice
  // UNIQUE(game_id, participant_key) impediva esattamente questo: va tolto
  // PRIMA del backfill, altrimenti la normalizzazione dei partecipanti
  // fallirebbe su chiavi legittimamente duplicate.
  db.exec('DROP INDEX IF EXISTS ux_chats_participants');

  // Normalizza participants includendo sempre il giocatore e calcola la chiave
  // canonica. Questo backfill rende utilizzabili anche le chat già esistenti.
  const chatRows = db.prepare('SELECT * FROM chats ORDER BY rowid ASC').all() as any[];
  for (const row of chatRows) {
    let participants: any[] = [];
    try {
      const parsed = JSON.parse(row.participants || '[]');
      if (Array.isArray(parsed)) participants = parsed;
    } catch { /* fallback sotto */ }

    const player = db.prepare(
      'SELECT name, color, polity_id FROM players WHERE game_id = ? ORDER BY rowid ASC LIMIT 1'
    ).get(row.game_id) as any;
    const playerId = String(player?.polity_id || 'player');
    const normalized = [
      { id: playerId, name: String(player?.name || playerId), color: String(player?.color || '#667eea'), role: 'player' },
      ...participants.map(p => ({
        id: String(p?.id || ''),
        name: String(p?.name || p?.id || ''),
        color: String(p?.color || row.polity_color || '#888888'),
        role: p?.role === 'player' || String(p?.id || '') === playerId ? 'player' : 'polity',
      })),
      { id: String(row.polity_id), name: String(row.polity_name), color: String(row.polity_color || '#888888'), role: 'polity' },
    ].filter(p => p.id);
    const deduped = [...new Map(normalized.map(p => [p.id, p])).values()];
    const participantKey = deduped.map(p => p.id).sort().join('|');

    db.prepare('UPDATE chats SET participants = ?, participant_key = ? WHERE id = ?')
      .run(JSON.stringify(deduped), participantKey, row.id);
  }

  // Indice non unico: serve solo a velocizzare la ricerca per partecipanti.
  // La deduplica delle discussioni è affidata a dedupe_key (una sola chat per
  // evento/turno), non all'insieme dei partecipanti.
  db.exec(`
    CREATE INDEX IF NOT EXISTS ix_chats_participants
    ON chats(game_id, participant_key)
  `);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_chats_dedupe
    ON chats(game_id, dedupe_key) WHERE dedupe_key IS NOT NULL
  `);

  console.log('✅ Database initialized');
}

export default db;

/**
 * F02 passo 2: transazione canonica breve. Tutte le scritture canoniche di un
 * checkpoint (regioni, turno/data, checkpoint, eventi, esiti, chiusura run)
 * devono compiersi nella callback: o tutte o nessuna. Vietato invocare
 * LLM, network o broadcast SSE nella callback: solo DB e mutazioni di RAM.
 * Le transazioni better-sqlite3 annidate (es. nextWorldRevision, bump della
 * coda) diventano savepoint: nessun conflitto.
 */
export function withCanonicalTransaction<T>(fn: () => T): T {
  return db.transaction(fn)();
}
