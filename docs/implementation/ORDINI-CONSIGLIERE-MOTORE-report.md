# Ordini del consigliere nel motore Forze — 15 dicembre 2026

Build di partenza: **6d8b8c17** (15 dic 2026, 11:52 UTC). Build di arrivo: quella
del commit di questo intervento, pubblicata con lo stesso manifest backend/frontend.

## P0 — L'atto firmato esegue davvero il motore Forze

**Causa.** La firma in chat produceva un atto che la pipeline narrativa trattava
come un ordine legacy: la cronaca descriveva l'esito, ma nessuna funzione del
motore Forze veniva chiamata. Il costo generico del turno restava inoltre
addebitato all'atto.

**Correzione.**
- `TurnPipelineService.processActionBatchUnlocked` riceve dal contesto
  `applySignedForceOrders`: gli atti riconosciuti come ordini di forza vengono
  eseguiti **prima** del run narrativo e rimossi dal lotto. Non ricevono il costo
  generico e non vengono narrati come se fossero stati eseguiti.
- `GameSession.applySignedForceOrders` usa la stessa catena della chat:
  `isForceActText` → `parseForceIntent` → `previewForceIntent` →
  `MilitaryService.executeForceOperations` (che a sua volta usa
  `planOrganization`, `unitAction`, `recallReserves`, `procureEquipment`).
- La ricevuta nella cronaca è il **diff letto dal motore** dopo l'esecuzione
  (`Riserva addestrata 65.000 → 55.000`, ecc.), non il testo dell'anteprima.
- Un ordine impossibile viene rimosso dalla coda e produce un rifiuto italiano
  esplicito; un'esecuzione parziale dichiara causa e parti già applicate.
- L'avanzamento non si ferma quando il lotto resta vuoto: la data avanza e il
  movimento dei reparti viene tickato dalla pipeline del periodo.

**Regressione.** `backend-nest/tests/force-chat-session.test.ts`:
ordine in chat → anteprima → firma → `processAllPendingActions(7)` (percorso del
job, non solo la sessione) → riserva, reparti, arsenale e coda verificati;
data avanzata; marcia firmata che progredisce con l'avanzamento.

## P1 — Tetto del richiamo e «Arruola / Richiama»

- Il tetto simultaneo (`mobilizationHeadroom`) e il bacino non addestrato sono
  applicati in `MilitaryService` sia in anteprima sia in esecuzione, quindi
  anche dalla chat. «Richiama 5.000.000» viene ridimensionato al massimo reale
  e l'atto porta la correzione firmabile.
- Nuova rotta `POST /api/games/:id/military/recall` (`dryRun` = anteprima) e
  azione in prima schermata Forze: quantità, anteprima con uomini in armi
  (invariati), riserva, bacino, costo in mld e tempo dichiarato dal motore.
- Il richiamo è **immediato** nel modello attuale: non c'è addestramento
  scaglionato nel tempo. La schermata lo dice esplicitamente e chiarisce che il
  richiamo non aumenta gli uomini in armi finché non entrano in un reparto.
- «Ancora richiamabili» è il tetto meno la riserva: scende esattamente degli
  uomini richiamati e risale quando uomini passano in un reparto. Prima era
  calcolato sui soli richiamati dichiarati e restava fermo dopo un richiamo.
- Dopo la conferma l'arsenale e lo snapshot nazionale vengono ricaricati: i
  contatori attivi/riserva/ancora richiamabili si aggiornano subito.

## P2 — Nomi italiani, fusione multipla, parsing, mobile

- `MilitaryService.forceRegion` confronta i nomi attraverso
  `displayPlaceName`: «Milano»/«Milan», «Torino»/«Turin», «Genova»/«Geona»,
  «Udine»/«Udin» sono la stessa provincia. La cronaca e l'atto usano la forma
  italiana, mentre gli ID e il dataset restano canonici.
- Il parsing del nome scarta avverbi e articoli iniziali: «Crea subito una
  divisione…» non produce più una divisione chiamata «subito»; un nome ambiguo
  non viene inventato.
- Fusione multi-selezione: nuova operazione `mergeMany` in
  `ForceOrganization.planOrganization`, un solo piano e una sola transazione,
  con totale PRIMA→DOPO dei reparti e conservazione di uomini e armi. UI:
  caselle di selezione e pulsante «Fondi selezionati» dentro «Organizza forze».
- Su mobile verticale la lista dei ministri è a una colonna, con caselle alte
  almeno 52 px e spazio sotto l'ultima riga per non finire sotto la tastiera.
- I nomi mostrati in Forze (tabella reparti, tendine provincia, fusione) usano
  gli stessi alias italiani; «Sciogli» ha anteprima e conferma come le altre
  operazioni.

## File modificati

Backend: `core/simulation/ForceCommands.ts`, `core/simulation/ForceOrganization.ts`,
`game/MilitaryService.ts`, `game/TurnPipelineService.ts`, `game-session.ts`,
`routes/games/state.routes.ts`.

Frontend: `services/api.ts`, `hooks/useNationSnapshot.ts`,
`components/Game/{ForzeOverview,ForzeOrganize,ForzeRecall,ForcesPanel,GameScreen}.tsx`,
`components/Shell/DeskContent.tsx`, `components/Game/councilRoom.css`,
`editorial.css`.

Test: `tests/force-commands.test.ts`, `tests/force-chat-session.test.ts`,
`tests/fixtures/endpoint-inventory.json`,
`frontend/src/components/Game/ForzeRecall.test.tsx`.

## Verifica

- Backend: 353 file, 4310 test (dopo l'aggiornamento dello snapshot endpoint).
- Frontend: 248 file, 2232 test (2231 passati, 1 saltato).
- `npm run typecheck`, `npm run typecheck:tests`, `tsc -p tsconfig.json --noEmit` puliti.
- Test di accettazione Italia 2000: anteprima e stato eseguito coincidono per
  creazione, richiamo, fusione, movimento; le due partite nuove restano
  deterministiche perché nessuna formula iniziale è stata toccata.
