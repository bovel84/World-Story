# Modulo Forze — numeri in testa, dispiegamento libero (15 dicembre 2026)

## P0 — Prima schermata
- `frontend/src/components/Game/forzeOverviewModel.ts` + `ForzeOverview.tsx`: uomini
  (terra, marina, aeronautica, totale, riserva, massimo richiamabile, bacino
  mobilitabile, barra di riempimento), tabella armi **totale / assegnate / in
  deposito** per ogni tipo posseduto (missili e aeromobili inclusi), forze
  dispiegate con armata, provincia, uomini, prontezza e ordine, prontezza
  spiegata con formula e driver del motore.
- `MilitaryService.getArsenal` pubblica `personnel` (terra/marina/aria) e
  `unitDetails` (uomini, armi, provincia, ordine, organico) in forma strutturata.
- «Organizza forze» e «Produci / Importa» sono le azioni primarie; il catalogo di
  produzione ha il **selettore di quantità** e mostra costo unitario e deposito.

## P1 — Dispiegamento libero
- `core/simulation/ForceOrganization.ts` (puro): crea, rinomina, dividi, fondi,
  sciogli, riassegna uomini/armi, cambia organico. Invarianti: creazione
  riserva→reparto e deposito→assegnato; scioglimento inverso; divisione,
  fusione e riassegnazione non cambiano i totali nazionali.
- `MilitaryService.organizeForces` + `POST /api/games/:id/military/organization`
  con `dryRun`: verifica provincia controllata e armata, ricalcola la prontezza e
  persiste in una transazione sola (personale + reparti + deposito).
- `ForzeOrganize.tsx`: nuova divisione (nome, uomini, armi dal deposito,
  provincia, anteprima PRIMA→DOPO), operazioni su reparto esistente, organico
  autorizzato modificabile (0 = organico libero). Divisione/fusione/scioglimento
  aggiornano elenco, mappa (aggregato dell'armata) e totali.
- Nessun limite nascosto: si possono svuotare i reparti in una sola divisione e
  ridistribuirli; i reparti svuotati spariscono con nota.

## P2 — Chiarezza
- Destinazioni di trasferimento complete dal motore (`picture.regions`, nomi
  italiani): Milano c'è anche senza oggetti sopra.
- Etichette `Approvvigionamenti`/`Produzione` al posto di Input/Output;
  rimossi i `**markdown**` dai testi mostrati (armata, fronte, impianto,
  cantiere, trasferimento, produzione).
- Rinforzo: organico 0 = libero, niente più «già completo» con uomini in eccesso;
  messaggio che rimanda a «Organizza forze».
- Testo introduttivo del modulo riscritto su ciò che il modulo fa davvero.

## Verifica
- Backend: 4283 test (snapshot inventario endpoint rigenerato).
- Frontend: 2231 test (1 skipped).
- Nuovi test: `force-organization.test.ts` (13), `force-organization-session.test.ts`
  (5), `forzeOverviewModel.test.ts` (5), `ForzeOverview.test.tsx` (4).

## Residui dichiarati
- «Arruola/Richiama» con costo e tempo non è un comando del motore: la riserva
  addestrata è quella disponibile e cresce con le formazioni; richiamare dal
  bacino non addestrato richiede un contratto nuovo (addestramento nel tempo).
- Aeronautica: aeromobili visibili e producibili, ma la creazione di stormi con
  equipaggi non è ancora modellata; marina come oggetti/flotte esistenti.
- I denominatori «assurdi» del catalogo non sono stati riprodotti sulla build
  attuale: nessun testo sostitutivo inventato.
