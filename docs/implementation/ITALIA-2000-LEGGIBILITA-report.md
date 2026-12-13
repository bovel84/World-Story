# Italia 2000 — Leggibilità, mappa e Notizie

Punto 4 della prova del 13 dicembre. Base `73f16da` (Consiglio). Nessun deploy: la build pubblica resta `5482ee9`.

## Riproduzione

Un audit nel browser su Express e SQLite temporanei, preset Millennium Dawn reale, Italia, 390 px (più 360/320) e narratore stub, ha attraversato landing, scenari, selezione, briefing, HUD, cinque moduli, Dossier (Situazione, Tesoro, Stato maggiore) e l'avanzamento al 01/02. Per ogni schermata ha cercato date ISO visibili, date tagliate, contrasto dei testi < 4,5:1 sul foglio, etichette sovrapposte o sotto i controlli della mappa. Prima della correzione ha trovato:

- **Date ISO**: schede scenario («📅 2000-01-01»), «Inizio simulazione · 2000-01-01», occhiello del briefing, «Inizio verificato (2000-01-01)» nel Dossier, «Profilo iniziale 2000-01-01 (llm-estimate, low)» nel Tesoro, data del Consulente.
- **Data tagliata**: a 320 px la data occupa 60 px in una pillola di 46 px (anche con il lettore eventi aperto). Due test nel browser con mock (badge di AVANZA e lettore) fallivano a 320 px.
- **Contrasto**: titoli del Dossier «Stato nazionale/Finanze pubbliche/… — attuale vs inizio» a 1,06:1 (#f2f6ff su crema), «Dossier nazionale», «Briefing strategico», «Richiede attenzione», «Approfondimenti», descrizioni e note 1,1–2,6:1, «Cronaca internazionale» 1,49:1, «Versione» in copertina 1,36:1.
- **Mappa**: «San Marino» sopra l'Italia alla vista iniziale; etichette sotto «Mondo», «La mia nazione», «Modifiche», ricerca e legenda; dopo un ridimensionamento sei coppie di nomi sovrapposti (Austria/Slovacchia, Slovenia/Klagenfurt…); «Modifiche» spento senza spiegazione.
- **Mappa sull'evento**: un evento senza luogo verificabile lasciava la camera sul luogo del passo precedente (Berna mostrata su Israele).
- **Notizie**: nella partita reale del 13/12 (lettura di sola consultazione del DB live, partita `a48837a6ef51`) «Il bilancio del periodo chiude in avanzo» e «Forze armate preme sul governo» sono ripetuti a ogni checkpoint con le stesse frasi e cifre diverse di 0,01: ogni edizione contava come notizia distinta nel badge. Inoltre «1 selezionate» nel selettore della trattativa.

## Correzione

- `utils/format.ts` `humanizeIsoDates`, applicata a tutta la prosa resa (`richTextModel`), al briefing d'apertura; `formatDateNumeric` per schede scenario, selezione, Dossier, Consulente; `publicCapacitySources` traduce la provenienza («stima del modello, affidabilità bassa»).
- `operational-mobile-fixes.css`: la data in alto non si restringe mai; cede spazio il resto dell'HUD.
- `light-palette.css`, `index.css`: inchiostro scuro sul foglio crema per titoli, occhielli, stati, descrizioni, note e «Versione».
- `MapboxMapView.tsx`, `mapLabelLayout.ts`: i controlli sopra la mappa sono ostacoli per le etichette; i microstati (< 0,025 gradi², es. San Marino, Liechtenstein) hanno il nome solo da zoom 7 o se selezionati; nuovo passaggio di impaginazione a mappa ferma (`moveend`, `idle`). `MapTools.tsx`: «Modifiche» spento spiega perché.
- `eventReaderFocus.ts`, `mapFocus.ts`, `GameScreen.tsx`: evento senza luogo → camera sulla patria del giocatore, senza evidenziarla come luogo dell'evento.
- `feedProjection.ts`: due edizioni che differiscono solo nelle cifre sono lo stesso dispaccio aggiornato (si mostra la più recente); badge, rail e pannello contano una volta. `ChatsPanel.tsx`: «1 selezionata».

## Verifica

- Audit reale dopo la correzione: 0 date ISO, 0 date tagliate, 0 testi sotto 4,5:1, 0 sovrapposizioni e 0 etichette sotto i controlli in tutte le schermate a 390 px, anche dopo un ridimensionamento; nessun errore JavaScript. Residuo: subito dopo aver cambiato la larghezza a 360/320 px alcune etichette restano sotto i controlli finché la mappa non si muove.
- Frontend 2.202/2.202. Browser con mock: data intera 6/6 (390/360/320, badge e lettore); occlusione «Punti di forza/Sfide» e «Apri trattativa» 4/4 a 390×844 e 390×664 (non riprodotta sulla build attuale, ora protetta da test); `lettore-ricentra` e `mappa-opere-eventi` verdi con le attese aggiornate alla nuova regola della patria. Falliscono identici sulla base `73f16da`: `country-clarity` (1) e `materiel-clarity` (3, Dossier con approfondimenti chiusi).
- Non coperto qui: i nomi inglesi della mappa (es. «Freiburg»), il punto 1 (lingua) e il punto 5 (tempi); qualità e durata con provider reale.
