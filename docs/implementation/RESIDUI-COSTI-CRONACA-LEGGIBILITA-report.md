# Ultimi residui: costi, cronaca, leggibilità — 15 dicembre 2026 sera

Build di partenza: **3eeb48e9** (15 dic 2026, 17:00 UTC). Build di arrivo: quella del
commit di questo intervento, pubblicata con backend e frontend allineati.

## P0 — Un solo costo e una sola durata per operazione

**Causa riprodotta su 3eeb48e9.** Un concentramento di 12 reparti produce un testo di
~420 caratteri; il blocco `decision` veniva accettato, ma `validateMeasureChange`
tagliava il valore della misura a **120 caratteri** (e `SAFE_TEXT` a 240): la misura
spariva dalla Tavola («Nessuna misura ancora proposta»). Gli ordini lunghi non
arrivavano al motore; dove il testo arrivava senza essere un ordine riconosciuto,
la verifica ricadeva sulla stima legacy del conto nazionale («Durata 90 giorni»,
«Tesoreria 20,85 mld», avviso «Partita legacy»).

- `decisionWorkspace.ts`: valore della misura fino a 2000 caratteri, testo sicuro
  fino a 4000; niente troncature degli elenchi di reparti.
- `actions.routes.ts` (`/actions/check-feasibility`): un ordine di forza risponde
  con l'anteprima del motore Forze (costo, durata, PRIMA→DOPO); la durata di una
  produzione è dichiarata in 30 giorni con la nota «effetto dal prossimo ciclo
  mensile», mai un numero inventato.
- `consequenceBoard.ts`: per un ordine di forza la Tavola mostra solo Costo, Durata e
  le righe del motore; nessuna stima della strada (47/20 mld) né avviso «legacy»
  (anche il testo dell'avviso del conto nazionale è stato ripulito).
- `MilitaryService`: l'organizzazione (crea, fondi, dividi, sciogli, riassegna)
  restituisce `costMld: 0, timeDays: 0, timing: 'effetto immediato'`; l'anteprima
  `ForzeOrganize` mostra «Costo: 0 · effetto immediato» sempre. La nota di costo è
  per operazione: la fusione dice che riorganizza i reparti esistenti (non parla più
  di riserva e deposito).
- Il costo dichiarato nell'atto di richiamo vale solo se coincide con quello del
  motore (tolleranza di arrotondamento): un testo alterato non abbassa il conto.
- **Registro atti Governo**: oltre alla coda, mostra gli «Atti eseguiti» con data
  italiana, operazione, quantità, costo addebitato, stato (Completato / In corso /
  Parziale / Respinto) e verifica del motore — le stesse ricevute del Registro
  ordini Forze (`GET /military/receipts`). Mai più «Nessun atto firmato» dopo
  un'esecuzione. Un ordine di produzione è «In corso» con la data prevista dal
  motore (`expectedDate`).
- **Nome della nuova divisione**: il parser legge il nome tra «virgolette» e anche
  senza («Crea la Divisione di prova a Torino…», «di» non interrompe più il nome);
  l'anteprima mostra il nome che verrà usato («Nuova formazione «Divisione di
  prova» a Torino»); l'atto firmato lo conserva.

## P0 — Cronaca degli ordini eseguiti

**Causa riprodotta.** Con il salto automatico (`AVANZA` → «avanti adattivo»,
`jumpDays <= 0`, `autoJump = true`), `TurnPipelineService` azzera i bollettini
economici per non aggiungere dispacci; la voce Forze veniva creata dentro
`advanceWorldState` e quindi **scartata**, mentre la ricevuta restava già segnata
«in cronaca». Per questo in produzione una fusione eseguita non lasciava traccia
in Notizie.

- La voce si compone dalla ricevuta del motore (`claimForceChronicle`) e viene
  inserita in `turnResult.events` e `timelineEvents` **sempre**, anche in auto-jump,
  con la data dell'operazione; in PlaybackService viene agganciata al passo che si
  committa (o al record finale).
- La ricevuta è marcata «in cronaca» dentro la stessa transazione che persiste il
  turno: se il turno fallisce il rollback la riporta da pubblicare; nessuna voce
  doppia e nessuna persa.
- `dispatchComposer.ts`: le righe `Forze — …` diventano dispacci veri in Notizie
  («Fusione di reparti — …», «Nuova divisione — Creata «Divisione di prova»…»,
  «Richiamo dal bacino — …»); anche «Produzione completata» è una notizia.
- Nessuna voce per ordini respinti (restano nel registro con la causa); i rifiuti
  finiscono nel riepilogo del turno (`⛔ Ordine non eseguito`), non tra le notizie.
- «Riserve mobilitate» → «Formazioni richiamate» nel Quadro nazionale e nei contesti
  del modello (non è la riserva addestrata).

## P1 — Leggibilità residua a 390 px

- Footer fisso: padding inferiore pari a footer (+ composer) su lista paesi, campo
  di ricerca, scheda Italia («Punti di forza/Sfide»), Nazione, scheda ministro.
- Contrasti ≥ 4,5:1 per «Leggi di più», «★ consigliata», sottotitolo salvataggi,
  pulsante «Anteprima» disabilitato (leggibile, non spento).
- Bandiere: emoji vere per Italia/Vaticano/San Marino (`utils/flagEmoji.ts`), nessun
  segnaposto colorato né bandiera sbagliata in mappa (Vaticano).
- Localizzazione: date ISO → italiane, POI mappa in italiano («Palazzo Apostolico /
  Basilica di San Pietro»), descrizione italiana dello scenario Mondo Provinciale,
  nessuna nota «legacy» visibile.
- Numeri it-IT ovunque (migliaia con punto, decimali con virgola), cifre tabulari
  senza letter-spacing.
- A capo: titolo scenario su massimo due righe, parole mai spezzate a metà
  («Fucili d'assalto»), pulsanti con padding interno.
- Versione: il pannello interroga `/api/health` appena la copertina è visibile, con
  timeout esplicito (8 s) e «Riprova verifica» se non allineata: non resta più su
  «verifica in corso».

## Verifica

- Backend: 353 file / 4324 test (uno aggiornato: l'avviso del conto nazionale non
  contiene più «legacy»); frontend: 252 file / 2288 test (2287 passati, 1 saltato).
- typecheck backend e frontend puliti.
- Accettazione su copia isolata del DB (Italia 2000, partita 13 gen 2000):
  - «concentra tutte le forze terrestri in una divisione»: chat «Costo: 0 · Effetto
    immediato», Tavola «Costo 0,00 / 0 giorni / Costo 0, effetto immediato», reparti
    12 → 1, 187.575 uomini, ricevuta eseguita (cronaca turno 3), voce in Notizie
    «Fusione di reparti — 12 reparti fusi in «5ª Brigata di fanteria»…».
  - «Crea la Divisione di prova a Torino con 2.000 uomini»: nome rispettato
    («Divisione di prova»), voce di cronaca «Nuova divisione — Creata «Divisione di
    prova»…» alla data di esecuzione.
  - Ordine di forza impossibile: ricevuta «Respinto» con la causa, nessuna voce di
    cronaca, nessun addebito.
  - UI 390 px: Registro atti Governo con «Atti eseguiti» e data italiana; pannello
    Versione «allineata — Bundle e API provengono dallo stesso artefatto».
