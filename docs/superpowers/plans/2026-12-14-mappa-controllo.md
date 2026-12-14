# Mappa, reparti e controllo territoriale — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rendere visibili solo i reparti attivati e riflettere movimenti, occupazioni, liberazioni e annessioni anche dopo riapertura.

**Architecture:** Due parti verificabili separatamente: (1–2) mobilitazioni e movimenti, (3–4) controllo e sovranità. Un solo flusso di aggiornamento dalla simulazione alla mappa e una prova integrata (5). Conservare owner come controllo effettivo per i sistemi esistenti, aggiungere l'identità sovrana solo durante l'occupazione.

**Tech Stack:** TypeScript, SQLite, React, MapLibre, Vitest e Playwright.
**Spec:** [Design confermato](../specs/2026-12-14-mappa-controllo-design.md)

## Global Constraints

- Non toccare scenari, mondi strict, inventari, hitbox o zoom. Nessun dato di produzione. Non eseguire merge/deploy.
- Solo eventi convalidati dal motore per giocatore e IA. Niente estrazione dalla prosa per modifiche territoriali.
- Per ogni sessione di test: dalla radice `export WS_TMP=$(mktemp -d /tmp/ws-controllo.XXXXXX); export OPEN_PAX_DB_PATH="$WS_TMP/test.db" WORLD_STORY_SCENARIO_ARCHIVE="$WS_TMP/test.db.scenario-revisions"`. Usare un DB diverso per ogni processo concorrente. Eseguire i test Vitest indicati dalla directory backend-nest (B) o frontend (F) con `../node_modules/.bin/vitest run <file>`. Browser dalla directory e2e con `CI=1 E2E_PORT=5397 node_modules/.bin/playwright test <file>` (P).
- In ogni attività: prima riprodurre il fallimento atteso, non accettare errori di ambiente. Poi verificare verde e fare commit locale dei soli file coinvolti.

## Review Focus

1. Un reparto inattivo nei dati legacy non deve comparire tramite il secondo livello di marker.
2. Una città omonima non autorizza un ripiego automatico sul capoluogo.
3. Il ricentramento non deve far perdere la tappa; una risposta dal ramo precedente non deve ripristinarla.
4. Occupanti successivi e riavvio a freddo non devono cancellare la sovranità originaria.
5. Con lo stesso controllore, l'annessione deve rimuovere comunque il tratteggio; un cambio parziale non assorbe tutto il Paese.

---

## Baseline verificata su eef381a

- [x] Isolamento: ramo feat/mappa-controllo, dipendenze esistenti, SQLite temporaneo.
- [x] B: military-p6-strategic-movement, war-fronts, movement-orders, world-mutation-service: 106/106. F: militaryMapModel, mapModel: 51/51.
- [x] P: tests/map-p2-military.spec.mjs, casi E/F/G: E passa, F/G falliscono. Dopo ITA2 le risposte mock restituiscono AUT1 e HUN1, ma il DOM non contiene ita-move. Non è prova di un arresto del motore. In GameScreen l'avanzamento ricentra sulla patria; MilitaryStateOverlay scarta i marker fuori vista. Verificare il nesso prima di cambiare il focus.

### Task 1: Movimento verificato, prima di filtrare i marker

**File:** frontend/src/components/Game/GameScreen.tsx, frontend/src/hooks/useNationSnapshot.ts, frontend/src/components/Map/MilitaryStateOverlay.tsx; backend-nest/src/game/{MilitaryService,WarFrontService,TurnPipelineService}.ts, backend-nest/src/game-session.ts.
**Interfaccia:** identificatore stabile unit.id, posizione unit.regionId e percorso movement.path.slice(pathIndex); nessun orologio client.

- [ ] P: in tests/map-p2-military.spec.mjs misurare centro, proiezione della destinazione e revisione ricevuta nei casi F/G, ripetere con e senza ricentramento in una prova temporanea. Sostituire l'attesa fissa con la risposta e il rendering. Aggiungere cambio ramo tardivo e lettore attivo.
- [ ] B: in tests/military-p6-strategic-movement.test.ts verificare con un ordine effettivo lo stesso ID dopo giorno parziale, tappa, replay della stessa data, arrivo e interruzione. Distinguere l'azione Forze dal percorso testuale di tests/movement-orders.test.ts: un ordine accettato per un reparto persistente non deve muovere solo un oggetto legacy.
- [ ] Riprodurre il rosso (P F/G, B per eventuali lacune). Correggere il primo punto divergente, riusando il trasferimento esistente con i suoi vincoli e costi una sola volta. Se confermato il problema di camera, mantenere la vista sul movimento visibile fino all'arrivo conservando il ricentramento ordinario negli altri casi e la priorità del lettore.
- [ ] Ripetere B e P, inclusi tests/secondo-avanzamento.spec.mjs: la rotta si accorcia alla tappa e sparisce solo alla fine o all'interruzione. Commit: fix: follow confirmed unit movement through arrival.

### Task 2: Mobilitazione localizzata, mappa iniziale senza reparti

**File:** backend-nest/src/core/simulation/OperationalState.ts, backend-nest/src/game/{WorldMutationService,MilitaryService,WarFrontService}.ts, backend-nest/src/utils/movement-orders.ts, backend-nest/src/prompts/{types,simulation/parse,simulation/prompt}.ts; frontend/src/services/api.ts, frontend/src/components/Map/{militaryMapModel.ts,MapboxMapView.tsx,MapView.tsx}, frontend/src/components/Game/GameScreen.tsx.
**Interfaccia:** mapDeployment?: { regionId: string; cityId?: string } su MilitaryUnitState e MilitaryUnitPayload; stesso dato in metadata per gli oggetti legacy. movement è di per sé evidenza di trasferimento in corso. Risolvere cityId solo nella regione corrente.

- [ ] B: tests/world-mutation-service.test.ts e tests/military-p6-strategic-movement.test.ts: ordine per Milano, omonimo ambiguo, provincia sola, bozza, rifiuto, passaggio da mobilitazione a reparto e ritrasferimento. Verificare coordinate della città, assenza di doppioni e conservazione dell'organico.
- [ ] F: src/components/Map/militaryMapModel.test.ts: alla partenza zero marker per entrambi i canali e inventario invariato, unità in marcia visibile anche se legacy, arrivo visibile dopo restore. P: aggiornare solo le fixture di reparti esplicitamente schierati in tests/map-p2-military.spec.mjs, aggiungere un controllo separato delle forze iniziali.
- [ ] Eseguire B/F/P: attendersi in particolare centroide errato e marker iniziali in eccesso.
- [ ] Registrare mapDeployment solo da esecuzione riuscita, non da metadata del modello. Usare luogo univoco del mondo e coordinate canoniche; nessuna posizione cittadina inventata. Aggiornare la regione a ciascuna tappa, eliminare il riferimento alla vecchia città. Preservare i vecchi movimenti attestati. Applicare la selezione solo alla proiezione dei marker, prima di aggregare e deduplicare; non filtrare l'API Forze.
- [ ] Ripetere B/F/P: nessun reparto iniziale, un marker nel luogo richiesto, inventario completo. Commit: feat: project only confirmed deployments on the political map.

### Task 3: Controllo, sovranità e persistenza

**File:** backend-nest/src/prompts/{types,simulation/parse,simulation/guards,simulation/prompt}.ts, backend-nest/src/game/{WorldMutationService,WarFrontService,SessionBootstrapService,GamePersistenceService}.ts, backend-nest/src/{game-session,session-registry,database}.ts, backend-nest/src/repositories/game.repository.ts, backend-nest/src/routes/games/state.routes.ts.
**Interfaccia:** RegionState.occupation?: { sovereignId: string; sovereignColor: string }; assenza = nessun vincolo nuovo. Cambi regionali tipizzati con territorialEffect?: 'occupy' | 'liberate' | 'annex'. Per l'annessione nazionale: type: 'annex_polity', previousSovereignId e newOwner distinti, entrambi risolti senza ambiguità; accettare solo un esito esplicito verificato dal motore, mai inferito dal numero di province.

- [ ] B: creare tests/territorial-control.test.ts per A→B→C→A (sovrano A fino alla liberazione), A→B→annessione B, perdita dell'ultima provincia senza annessione, annessione intera con più province, terzo occupante, IA, Stato ignoto, replay, transazione interrotta. Verificare alias del parser e blocco di mutazioni proposte senza autorizzazione. Aggiungere prova su SQLite riaperto e salvataggio senza campo nuovo.
- [ ] Eseguire B con tests/world-mutation-service.test.ts e tests/war-fronts.test.ts: rosso sulla distinzione occupy/annex e riapertura.
- [ ] Preservare il tipo nell'interpretazione e nelle guardie. Centralizzare in transferRegion; l'avanzata del fronte occupa o libera, non annette. Per annessione totale enumerare per sovranità, validare l'intero insieme prima di mutare e preservare il controllo temporaneo di terzi. Conservare compatibilità del transfer generico. Non applicare due volte effetti di conquista se cambia solo la sovranità.
- [ ] Aggiungere colonne nullable a game_regions per occupazione e stato dinamico. Coprirne lettura, scrittura esplicita di NULL alla liberazione, ricostruzione delle sessioni, checkpoint e payload delle regioni mutate. Non scrivere in world_regions. Calcolare bandiera e nome dal titolare politico effettivo senza riciclare quelli dello scenario dopo annessione.
- [ ] Ripetere B e tests/map-features.test.ts con esito verde. Commit: feat: persist temporary control separately from sovereignty.

### Task 4: Proiezione politica e aggiornamento dal vivo

**File:** frontend/src/types/index.ts, frontend/src/services/gameWorld.ts, frontend/src/stores/gameStore.ts, frontend/src/components/Map/{mapModel.ts,MapboxMapView.tsx,MapView.tsx}, frontend/src/components/Shell/ProvinceInspector.tsx.
**Interfaccia:** occupazione del punto 3, properties GeoJSON con sovereignId, sovereignColor e occupied booleano sempre espliciti, anche dopo liberazione.

- [ ] F: src/components/Map/mapModel.test.ts e src/stores/gameStore.test.ts: patch anche quando owner e color sono identici; una patch di liberazione cancella lo stato precedente. P: creare tests/mappa-controllo.spec.mjs con passaggi parziale/totale, bandiere, etichette, stato del layer e ispettore.
- [ ] Eseguire F/P: rosso per proprietà mancanti e assenza di tratteggio.
- [ ] Aggiornare la cache delle feature e i due renderer. Nella vista politica usare base sovrana e tratteggio del controllore, distinguere «Sovranità» da «Controllo» nell'ispettore. Derivare etichette e confini nazionali dai gruppi sovrani attuali, mantenendo selezione provinciale e identità dei reparti. Aggiornare via HTTP, eventi e ripristino senza ricaricare la pagina.
- [ ] Ripetere F/P anche con liberazione e annessione a parità di owner. Commit: feat: repaint occupation and national boundaries from game state.

### Task 5: Prova di accettazione e revisione

**File:** e2e/tests/mappa-controllo.real.spec.mjs, e2e/real-backend/llm-stub.mjs, docs/implementation/MAPPA-CONTROLLO-report.md.

- [ ] Creare prima il test del ciclo completo e accertarne il fallimento sulla baseline eef381a con la stessa fixture in una copia isolata.
- [ ] Creare fixture locali con backend reale e provider simulato, seguendo e2e/playwright.real.config.mjs. Verificare prima dell'avvio che DB, archivio e porte siano isolati. Nessun caricamento attraverso API pubbliche o porta 8000.
- [ ] Provare a 390 e 1280 px: avvio, ordine localizzato, tappa, salvataggio, riavvio, arrivo, occupazione, liberazione, annessione, riavvolgimento. Confrontare API, store, posizione a schermo e colori. Ripetere dopo rimozione di ogni discrepanza.
- [ ] Eseguire suite Vitest complete, typecheck backend sorgenti/test e frontend, P delle mappe e test reale isolato. Registrare risultati e limiti distinguendo mock, motore e provider. Revisione indipendente del diff e correzione con test di eventuali rilievi.
- [ ] Commit: test: verify deployments and territorial state across restarts. Nessuna pubblicazione automatica.
