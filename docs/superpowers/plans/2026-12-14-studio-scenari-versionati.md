# Studio scenari versionati — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Modificare, aggiungere, archiviare e ripristinare qualsiasi scenario pubblico nello Studio senza modificare partite esistenti.

**Architecture:** Separare filesystem distribuito, revisione immutabile e stato di pubblicazione SQLite. Generazione e avvio usano la revisione catturata al momento della scelta server; ogni lettura legata a una partita risolve dal mondo, non dal catalogo corrente.

**Tech Stack:** Express, TypeScript, SQLite, React, Vitest e Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-studio-scenari-versionati-design.md`

## Global Constraints

- Tutti i preset pubblici, anche legacy. Fixture tecniche non nello Studio. Non cambiare i cinque moduli, i salvataggi esistenti, le regole strict o la modalità di accesso del proprietario.
- Archiviare è reversibile. Nessuna cancellazione fisica o aggiornamento retroattivo di un pacchetto in uso. Nessun deploy o partita in produzione.
- SQLite temporaneo e archivio preset temporaneo nei test. File avanzati via ZIP validato. Controllo server prima di promuovere o generare.

## Review Focus

1. Un riavvio/deploy non deve cambiare il pacchetto già agganciato a un mondo. Task 1–2: test con percorsi e cache freddi.
2. Una modifica solo testuale non deve incontrare un mondo bilanciato per la revisione precedente. Task 2: stessa identità visibile, due impronte complete diverse.
3. Un ZIP invalido, un ID riservato o un cambio data incoerente non sostituisce la revisione pubblicata. Task 3: test HTTP con puntatore invariato.
4. Un client con selettore già aperto non avvia uno scenario appena archiviato. Task 2–3: rifiuto prima del job; nessuna modifica alle sessioni esistenti.
5. Il passaggio `millennium_dawn` storico → alternativo è esplicito, non causato da una registry assente o malformata. Task 3–4: validazione e UI.

## Task 1 — Archivio e binding persistente

**Files:** `backend-nest/src/database.ts`, `backend-nest/src/scenario/revision-store.ts`, `backend-nest/src/repositories/world.repository.ts`; test `backend-nest/tests/scenario-revision-store.test.ts`.

**Interfaces:** stato `ScenarioPublication { scenarioId, baselineRevisionId, activeRevisionId, archived }`; revisione `ScenarioRevision { id, scenarioId, directory }`; `stageScenarioRevision(scenarioId, populate): ScenarioRevision` produce directory senza promuoverla; `publishScenarioRevision(revision, { baseline? })`, `setScenarioArchived`, `restoreScenarioBaseline`, `scenarioPublication`, `scenarioRevision`; `worldRepository.scenarioRevisionId(worldId)` e campo `scenarioRevisionId` in creazione.

- [ ] Test rosso con due revisioni dello stesso scenario: staging non cambia la prima, archiviazione non cancella directory, ripristino riporta il puntatore. Mondo con revisione resta associato anche dopo pubblicazione e world precedente resta `null`.
- [ ] Migrazione additiva, stato consistente con FK/logical ID; root archivio `WORLD_STORY_SCENARIO_ARCHIVE` oppure accanto al DB. Commit della directory prima del puntatore; callback fallita non diventa visibile. Nessun `rm` sui pacchetti già promossi.
- [ ] Vitest + typecheck del task; commit locale.

## Task 2 — Lettura di catalogo e partite

**Files:** `backend-nest/src/utils/preset-loader.ts`, `backend-nest/src/scenario/{identity,world-naming}.ts`, `backend-nest/src/routes/{templates,worlds}.routes.ts`, `backend-nest/src/agents/balance-agent.ts`, lettori world-bound (GovernmentReadings, GovernmentDossier, PresetGovernments, OrderExecutionService, TurnPipelineService, WorldMapAssets, GameSession, SessionRegistry, actions/helpers/state); test `backend-nest/tests/scenario-revision-runtime.test.ts`.

**Interfaces:** un contesto `ScenarioPackageBinding` identifica `scenarioId`, directory e revisione. Risoluzione distinte: `resolveCatalogPackage(scenarioId)` legge il puntatore attivo; `resolveWorldPackage(worldId)` legge binding del mondo o baseline; nessun fallback dal binding alla revisione corrente. Registri storici e mappe accettano la directory del contesto, le chiavi di cache distinguono versioni. `POST /worlds/generate` controlla stato e congela il contesto prima di accodare; la fingerprint completa distingue riuso/caching anche per modifiche solo testuali.

- [ ] Test rosso: pacchetti diversi per regole, mappa e un dato `strict`; mondo esistente continua a leggere A dopo pubblicazione B; nuova generazione usa B. Prova cambio regole senza cambiare la fingerprint del catalogo `simulation/`; chiusura e riapertura di SQLite in un nuovo processo.
- [ ] Sostituire tutti i riferimenti world-bound elencati; anche nome/flags e fonti proiettate devono conoscere il binding. Catalogo archiviato non genera, ma non blocca load/sessioni esistenti.
- [ ] Test backend sui preset stock, strict, legacy e giochi in corso; commit locale.

## Task 3 — Pubblicazione validata dallo Studio

**Files:** `backend-nest/src/routes/presets.routes.ts`, `backend-nest/src/utils/preset-zip.ts`, eventuale orchestratore `backend-nest/src/scenario/studio-publication.ts`; test `backend-nest/tests/studio-scenarios-routes.test.ts`.

**Interfaces:** preservare `POST /api/templates`, `PUT /api/templates/:id`, `GET /:id/edit`, `/export` e `/import`; aggiungere `PATCH /api/templates/:id/publication` con `{ action: 'archive' | 'restore' | 'original' }`, e `GET /api/templates?studio=1` per attivi + archiviati con `archived`, `canRestoreOriginal`. Sovrascrittura ZIP significa nuova revisione dello stesso ID.

- [ ] Test rosso: creare e modificare stock e custom, ZIP/non-validi e storico non coerente non spostano il puntatore; archive blocca nuove generazioni, restore riattiva e original ripunta. Verificare che un aggiornamento non tolga bandiere/catalogo strict non modificati.
- [ ] Costruire pacchetto completo in staging, congelare baseline stock/legacy prima della prima gestione, validare mappa/paesi/data/registro/catalogo prima di publish. Variante alternativa si attiva esplicitamente; non si perde il registro per caso o su errore. Impedire aggiornamenti obsoleti con revisione attesa.
- [ ] Test HTTP su directory temporanee, riavvio e coerenza cache; commit locale.

## Task 4 — Comandi e collaudo browser

**Files:** `frontend/src/components/Game/{TemplateSelector,PresetEditorModal}.tsx`, `frontend/src/services/api.ts`, `e2e/tests/studio-scenari.spec.mjs` e collaudo Express/SQLite isolato.

- [ ] Test rosso a 390/1280: il catalogo gioca solo sugli attivi; in Studio si può archiviare anche un preset di serie, visualizzarlo tra gli archiviati, ripristinarlo e ripristinare l'originale. Conferma esplicita, errori inline, nessun invio su annulla. Testare modifica non valida che mantiene la bozza.
- [ ] Aggiungere i comandi alla UI esistente, senza introdurre un secondo editor. Spiegare regole «solo nuove partite» e convalida della variante storica/alternativa.
- [ ] Collaudo complessivo: prima/dopo, due partite e riavvio, original/archiviazione/restore, ZIP, strict e variante Millennium Dawn. Suite complete, build e revisione indipendente prima di proporre il deploy.
