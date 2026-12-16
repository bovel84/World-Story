# Proposte unificate e contestuali — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Each task follows RED → GREEN → commit.

**Goal:** sostituire i due binari del Consiglio con un registro contestuale, persistente e uniforme, dalla proposta alla prova di esecuzione.

**Architecture:** il journal `council_proposals` è l'autorità. Un valutatore puro legge fatti e preventivi certificati; le transizioni passano dal repository e le tre superfici frontend proiettano lo stesso record. Il checkpoint contiene solo lo stato di ramo che può essere ripristinato con prove.

**Tech Stack:** TypeScript, SQLite/better-sqlite3, Express, React, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-proposte-unificate-design.md`.

## Global Constraints

- Base `b0b71250`; cinque moduli, scenari, palette, modalità strict e meccaniche invariate. Nessuna dipendenza nuova.
- Dato mancante ≠ zero. Proposte contestuali, nessuna scadenza per età. **Approva** non accoda; solo **Firma** accoda.
- Determinismo a input identici, nessuna generazione LLM sul percorso critico di avanzamento, nessun progresso o notizia desunto dalla sparizione di una riga di coda.
- Nessun ripristino in produzione. Test su Italia Millennium Dawn 2000, Chromium **390 px**, con copie isolate e relative revisioni; `test-build` obbligatorio per il futuro merge.

## Review Focus

1. Giorno 20 meno urgente, prova scomparsa e prova di risoluzione sono tre esiti diversi (T2).
2. Rewind nello stesso ramo, fork e checkpoint legacy non fanno rivivere proposte o firme future (T1).
3. Variazione materiale di una misura approvata, richieste simultanee e retry non accodano due atti (T3).
4. Chat interrotta o domanda fattuale non scrive, risposta valida non può essere registrata su un ramo cambiato (T3).
5. Un ID vecchio ma ancora aperto non è nascosto dal limite cronologico; tutte le proiezioni usano lo stesso ID e conteggio (T1, T4).

### Task 1 — Registro versionato e rewind

**File:** `backend-nest/src/core/government/{CouncilProposal,CouncilProposalView}.ts`, `backend-nest/src/repositories/council-proposal.repository.ts`, `backend-nest/src/database.ts`, `backend-nest/src/game-session.ts`, `backend-nest/src/game/GamePersistenceService.ts`; nuovo codec `backend-nest/src/repositories/council-proposal-snapshot.ts`; test `backend-nest/tests/{council-proposal-journal,council-proposal-snapshot}.test.ts`.

**Contratto:** mantenere gli stati firmati esistenti. Aggiungere `CouncilProposalReview` (`origin`, `priority`, `evaluatedAt`, `evidence`, `disposition`, `reason`, `quoteFingerprint`, `previousQuote`, `policyVersion`) con compatibilità per righe senza metadati. `disposition` distingue `current`, `needs_review`, `unverified`, `withdrawn`. `listOpenByBranch(gameId, branchId)` restituisce tutte le proposte aperte, filtrate prima di limitare; terminali paginati separatamente. Codec `captureCouncilProposalSnapshot(gameId, branchId)` e `restoreCouncilProposalSnapshot(snapshot, targetScope)` chiamati da `captureCheckpointData` e dalla transazione di `loadFromSave`, dopo la scelta del ramo di destinazione. Riancorare su fork/rewind senza riaprire un comando vecchio; non copiare nel journal un secondo legame allo stesso `actionId`. Le prove storiche degli atti firmati restano nel registro azioni/ricevute, compresa la lettura delle firme archiviate già usata dal motore.

- [ ] RED: nel journal, aggiungere una riga più vecchia ancora aperta e più di 20 terminali; `expect(open.map(p => p.id)).toContain(openId)`. Nel codec provare snapshot di proposta, modifica e rifiuto, poi futuro con una nuova firma; al rewind `expect(activeIds).not.toContain(futureId)`, `expect(restored.content).toEqual(saved.content)`; test anche stesso ramo, fork, due ripristini, snapshot assente, errore atomico e firma storica a `actionId` unico.
- [ ] Eseguire `cd backend-nest && ../node_modules/.bin/vitest run tests/council-proposal-{journal,snapshot}.test.ts`. Atteso: falliscono i nuovi contratti.
- [ ] Aggiungere metadati e codec, usando migrazione additiva e separando `withdrawn` visibile da `archived_at` del ramo scartato. Il codec valida date, campo opzionale e scope; non legge proposte dal futuro per colmare dati mancanti. Se si rimappa un ID non firmato, conservare l'attribuzione e non accettare richieste rimaste aperte prima del ripristino.
- [ ] Ripetere i test e `npm run typecheck:tests` in `backend-nest`; commit `feat(governo): persisti revisione e checkpoint delle proposte`.

### Task 2 — Salienza e rivalutazione al punto stabile

**File:** nuovi `backend-nest/src/core/government/CouncilProposalPolicy.ts`, `backend-nest/src/game/CouncilProposalService.ts`; modificare `game-session.ts`, `session-registry.ts` e i punti di completamento in `game/{TurnPipelineService,PlaybackService}.ts` se non già coperti dalla callback comune; test `backend-nest/tests/council-proposal-policy.test.ts` e test dei due percorsi avanzamento.

**Contratto:** `evaluateCouncilProposals(input: CouncilProposalPolicyInput): CouncilProposalPlan` è pura. Riceve `VerifiedWorldSnapshot`, fattibilità/quote già lette, registro aperto e memoria di firme/rifiuti. Produce candidati, rivalutazioni e motivi per tutte le `CABINET_SEATS`. Identità semantica = sedia + problema/entità stabile + tipo di misura del motore; una data o sinonimi non cambiano l'intento. La prova nuova deve cambiare una condizione del problema o della misura. `CouncilProposalService.refreshAtStablePoint()` applica il piano in una transazione per `(gameId, branchId, worldRevision, policyVersion)`, ricontrollando lo scope; log e segnale di errore in italiano senza annullare un turno già committato. Il punto iniziale segue `initialize` riuscito, prima dell'autosave; quello finale segue il commit canonico e precede l'autosave. Su checkpoint intermedi usare esclusivamente la fotografia già committata, senza promuovere la pausa ad autosave. Non chiamare il provider per colmare assenze.

- [ ] RED, fixture giorno 1/20: `expect(day20.id).toBe(day1.id)` e priorità inferiore su bisogno ancora misurato; con fonte assente `expect(disposition).toBe('unverified')`, con risoluzione provata `expect(disposition).toBe('withdrawn')` e un record con motivo/data/fonti. Variazione canonica di costo/durata/effetto su `approved` → `needs_review`; variazione solo di urgenza non invalida la bozza. Due consegne ancorate allo stesso checkpoint non duplicano la traccia, zero proposte quando mancano prove, firmate intatte, tutte e sette le sedie valutate. Coprire bootstrap, advance, playback, auto-jump, interruzione.
- [ ] Eseguire le spec di policy, avanzamento e playback mirate; verificare RED.
- [ ] Collegare le fonti per sedia elencate nella spec riusando agenda, stato verificato e le quote del motore. Un fallback legacy di preflight resta dichiarato come stima del motore, non prova di costo esatto; mai usarlo per Forze o rimborso tipizzato. Scegliere al massimo una spontanea aperta per sedia, e non riempire quote con azioni inventate. Persistenza della spiegazione del nuovo stato nello stesso commit della modifica, senza notizie di esecuzione.
- [ ] Ripetere le spec mirate e il typecheck backend; commit `feat(governo): rivaluta le proposte dopo gli avanzamenti`.

### Task 3 — Richiesta in chat, vista aggregata e firma

**File:** `backend-nest/src/routes/games/{council-proposals,advisor,actions}.routes.ts`, `backend-nest/src/game-session.ts`, `backend-nest/src/game/{CouncilProposalService,OrderExecutionService}.ts`, `backend-nest/src/core/government/CouncilProposalView.ts`, `frontend/src/services/api.ts`; test `backend-nest/tests/council-proposals-{routes,retirement}.test.ts` e `force-chat-session.test.ts`.

**Contratto:** estendere `GET /:id/government/council-proposals` senza `seat` con `CouncilProposalOfficeView { branchId, turn, date, worldRevision, queueVersion, pendingCount, proposals, assessments, treasuryActs }`; mantenere la GET per sedia durante la transizione. Le risposte di chat con richiesta esplicita restituiscono l'ID della proposta realmente registrata prima del payload terminale, via lo stesso journal; le risposte interrotte o non valide non scrivono. Una sola funzione server traduce l'adattatore canonico in preventivo, durata e effetto verificati per tre viste e firma. Firma confronta scope, versione, ancora, queueVersion, fingerprint e testo effettivo; un conflitto torna in lettura con motivazione, non ritenta una firma diversa. Le ricevute Tesoro e Forze restano le stesse; nessuna modifica al costo di ordini legacy estranei a questo registro.

- [ ] RED: richiesta esplicita per una sedia non Tesoro → un record condiviso da GET aggregata e per sedia; retry stessa intenzione → stesso ID; stato o risposta abortita → zero righe. Simulare una revisione fra Approva e Firma: `expect(queue).toHaveLength(0)` al conflitto, poi riapprovare e firmare due volte con la stessa chiave → una sola azione. Eseguire una proposta Tesoro e una Forze con costo/delta/cronaca canonici, nessun addebito duplicato e nessuna cardinalità desunta dalla prosa.
- [ ] Eseguire le spec route/retirement/chat e registrare RED.
- [ ] Collegare chat HTTP/SSE al journal solo dopo validazione completa e recheck del fence; aggiornare i tipi API mantenendo la compatibilità. Usare il percorso firmato esistente, generalizzando l'ammissione in base alla fattibilità, non alla sedia. Non convertire il preflight militare rifiutato in ordine generico.
- [ ] Ripetere test e typecheck; commit `feat(governo): unifica richieste, letture e firma delle proposte`.

### Task 4 — Governo, seduta, Tavola e collaudo

**File:** `frontend/src/components/Game/{GovernmentOffice,CouncilProposalCard,CouncilRoomView,CouncilRoomBoard,OrderRegister}.tsx`, `councilProposalCard.css`, `councilRoom.ts`, eventuale hook `frontend/src/hooks/useCouncilProposals.ts`; test Vitest esistenti del Consiglio e nuova `e2e/tests/proposte-unificate.real.spec.mjs`. Report `docs/implementation/PROPOSTE-UNIFICATE-report.md`.

**Contratto:** una lettura aggregata del padre indicizzata per ID, vista aggiornata su esito mutazione e cambio di ancora. `openProposal(id: string)` apre la sedia e seleziona l'esatto ID per entrambe le viste della seduta. Governa il badge soltanto `pendingCount`; il registro mostra rifiuti/ritiri, non una seconda proposta. Nessuna selezione via `proposals[0]`, nessun POST generato al mount di una scheda, nessuna perdita di edit silenziosa e nessun pulsante Firma per la versione superata.

- [ ] RED: UI test con più proposte per sedia, riga in attesa precedente a una firmata, navigazione della riga all'ID che appare in scheda e Tavola, differenza prima/dopo per `needs_review`; snapshot `withdrawn` compare nel registro con motivo e non nel numero in attesa. Verificare assenza «Proposta del Tesoro» e «Richiesta del Tesoro».
- [ ] Eseguire spec mirate frontend e riprodurre i nuovi fallimenti.
- [ ] Integrare la lista, la scheda condivisa e la Tavola; conservare l'ufficio e i percorsi esistenti delle altre azioni non legate a proposte. Tenere titolo, proponente e comandi leggibili a 390 px con i token Home.
- [ ] Eseguire test frontend, backend, `npm run build`, `node scripts/verify-build-identity.cjs <ID>`. Acceptance su copia isolata Italia al 390 px, tre sedie con prove di motore in fixture se necessario; per tutte e sette riportare se propongono o il motivo documentato. Provare mese, rifiuto/revisione, firma Tesoro e non-Tesoro, Forze, Diplomazia, save/restore prima e dopo turno; distinguere fixture e scena intatta. Nessuna prova mutante sul live.
- [ ] Documentare esiti e file, commit `feat(governo): mostra le proposte unificate nelle tre viste`. Review indipendente e CI prima di qualunque merge; non distribuire senza istruzione successiva.
