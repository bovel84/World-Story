# Italia 2000 — Crescita e cassa

Punto 2 della prova del 13 dicembre. Base `9ecccf1`. Build pubblica prima e dopo: `5482ee9`; nessun deploy, nessun accesso in scrittura a partite o DB live. La calibrazione è una regola di gioco, non la correzione di una serie statistica storica.

## Riproduzione e modifica

- `WorldStateEngine` era nel percorso realmente usato da `GameSession`. Il tasso demografico generico dello 0,8% annuo applicato a 62.825.532 abitanti produceva +42.531 nel primo salto di 31 giorni. Fabbriche, porti e atenei già presenti spingevano la crescita del PIL oltre il 5,5% annuo nella fixture legacy. Il test mantiene questa riproduzione senza il marcatore, per distinguere il nuovo percorso da una modifica globale.
- `backend-nest/src/core/simulation/OpeningMacroPolicy.ts`, `CountryInitialProfile.ts` e `backend-nest/src/game-session.ts`: le nuove partite non-strict, con Italia nel mondo Millennium Dawn attestato al 01/01/2000, registrano `italy-millennium-2000-v1` nel profilo iniziale. Si ripartisce il totale demografico nelle province senza scrivere sulla mappa condivisa. La sezione economica non è una stima del narratore; si continuano a stimare le altre sezioni. Rileggere un salvataggio senza marcatore non lo abilita. In `GamePersistenceService.ts` il caricamento con marcatore richiede la testimonianza persistita e ricostruisce le stesse ancore demografiche per validare i limiti di capacità e scorte. Il replay ha riprodotto il rifiuto iniziale (`country_initial_profile_snapshot_invalid`); la regressione ora salva e ricarica al 01/02 prima di proseguire e verifica anche il rifiuto del marcatore alterato.
- `WorldStateEngine.ts`: +0,06% annuo demografico e +1,8% annuo di PIL di base, composti su giorni effettivi/365. Le variazioni di capacità produttiva, il carico militare e la politica fiscale restano attivi. Scenari e profili senza marcatore mantengono le formule precedenti.
- `MaterialEconomy.ts`: la calibrazione usa il portafoglio iniziale del motore per calcolare gli interessi, con gli stessi arrotondamenti. I flussi in profilo sono primari; `FiscalBudget` aggiunge rendite da risorse e interessi una volta e prorata ogni periodo su 30 giorni. La firma non muove denaro. L'esecuzione dell'atto resta la chiusura canonica e lascia una ricevuta. `frontend/src/components/Game/NationDock.tsx` chiarisce unità e inclusioni nel Tesoro.

## Riconciliazione verificata

Due partite `GameSession` reali con lo stesso mondo di prova a due province, SQLite temporaneo e narratore stub. Le due aperture coincidono: entrate 9,88 / spese 6,25 / saldo +3,63 mld USD per 30 giorni, cassa 22,92 mld, debito 109% e PIL pro capite 18.241 USD. Tutti gli importi della tabella sono mld USD. Si osservano i subperiodi datati dell'effettivo motore materiale, non le proiezioni di lettura del Dossier.

| Data | Popolazione (arrotondata) | PIL annuo | Saldo maturato senza atti | Cassa senza atti | Debito senza atti | Cassa con rimborso | Debito con rimborso |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 01/01/2000 | 62.825.532 | 1.146,00 | — | 22,920000 | 1.249,14 | 22,920000 | 1.249,14 |
| 01/02/2000 | 62.828.733 | 1.147,74 | +3,757198 | 26,677198 | 1.249,14 | 25,677198 | 1.248,14 |
| 01/03/2000 | 62.831.727 | 1.149,37 | +3,520593 | 30,197791 | 1.249,14 | 29,198838 | 1.248,14 |

PIL +0,152% e +0,142%; popolazione circa +3.201 e +2.994. Al 01/02 il ramo con atto ha un'unica ricevuta per 1,00 mld, senza costo stimato ulteriore; al 01/03 la ricevuta è invariata. Il debito residuo paga meno interessi: il saldo maturato di febbraio è +3,521640 mld nel ramo con rimborso. La cassa non ha un tetto percentuale artificiale: il surplus di apertura vale circa il 16% della cassa per 30 giorni, perciò due surplus simili fanno salire la cassa di circa un terzo.

Test principali: `backend-nest/tests/italy-2000-macroeconomy.test.ts` (baseline, profilo, narratore, leve e crescita) e `backend-nest/tests/treasury-act-execution.test.ts` (due salti, osservazione dei tick, firma/quietanza e assenza di doppio pagamento). Il secondo usa un piccolo mondo per verificare la contabilità senza dipendere da un provider esterno. `e2e/tests/materiel-clarity.spec.mjs` copre le unità del Dossier a 390 e 1280 px con HTTP mockati.

- Build coordinata e typecheck dei test backend riusciti. Backend mirati **275 su 275** in 15 file (inclusi strict, snapshot, Tesoro e transiti); frontend **2.194 su 2.194** in 243 file. Non è stato eseguito l'intero backend.
- Browser, HTTP mockati: **2/2 nuovi controlli** del Tesoro a 390 e 1280 px. La prova adiacente `Risorse e industria: riga di sintesi per materiale` non trova il Magazzino materiale anche sulla base `9ecccf1`. Nessun verdetto verde dell'intera suite browser.
- Browser, Express e SQLite temporanei, con narratore stub in loopback: nuova Italia dal preset reale (105 province italiane); 01/01 → 01/02 in Chrome a 390 px, poi salvataggio, riapertura a freddo e 01/02 → 01/03. Il 01/03 ha gli stessi numeri della fixture contabile entro gli arrotondamenti. Dossier verificato a 390 px all'apertura e a fine prova, e a 1280 px al 01/03; nessun errore JavaScript o HTTP 5xx nei passaggi riusciti. Per verificare l'atto senza dipendere dalla prosa, il rimborso è esercitato separatamente nella suite `GameSession`. Né qualità del narratore né tempi di produzione si deducono da questo stub.
