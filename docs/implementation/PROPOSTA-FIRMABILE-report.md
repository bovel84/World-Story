# La proposta arriva firmabile — Consiglio

Rilievo dell'autore, 2026-12-14: «le proposte devono terminare con una proposta
da firmare; adesso ci vogliono troppe discussioni prima che il modello generi la
proposta». Base `4caaa30`. Nessun deploy con questa modifica.

## Perché la proposta arrivava tardi

Tre punti, tutti nel percorso Consulente → Consiglio:

1. **Il clic sulla mossa non depositava nulla.** `seedChosenRoad` esisteva ed era
   coperta da test (T06/T-B1), ma `openIssue` in `GovernmentOffice.tsx` non la
   chiamava: la stanza si apriva con la Tavola vuota e la bozza conteneva
   «Testo dell'atto: si definirà in seduta».
2. **La bozza non seguiva la Tavola.** Cambiava solo con un secondo clic su
   «Prepara bozza comune», che avviava una **nuova redazione** dal modello
   (`phase: 'drafting'`), quindi un altro giro di interventi prima dell'atto.
3. **Il protocollo dei ministri** chiedeva una misura «solo quando c'è davvero
   una scelta da fissare»: per un parere o un vincolo la risposta restava prosa,
   e la Tavola non riceveva niente da mettere in un atto.

## Correzione

- `GovernmentOffice.openIssue`: la mossa scelta viene seminata con
  `seedChosenRoad` e la bozza nasce **da subito** dalla Tavola (Art. 1 = mossa
  scelta). Senza mossa scelta non si semina nulla: la stanza resta quella di
  prima e la bozza conserva il segnaposto esplicito.
- `councilRoom.ts`, nuovi helper puri:
  - `councilHasDraftableMeasure(room)`: esiste una misura `proposed`/`accepted`?
  - `councilDraftRefresh(room, hold, turn)`: restituisce la bozza riallineata,
    oppure `null` se non c'è nulla da fare, se il Presidente ha corretto il testo
    (`editedByPresident`) o se una firma è già stata tentata.
- `seedChosenRoad` deposita la misura come **`proposed`** con provenienza
  `president`: la scelta del Presidente è una direzione, non l'approvazione
  delle clausole dei ministri.
- `GovernmentOffice.syncDraft`: dopo **ogni** intervento concluso (e su
  «Conferma proposta», esclusione di una misura, preparazione) la bozza si
  riallinea alla Tavola conservando la `signatureKey`; la stima del motore viene
  ricalcolata solo quando la bozza cambia per allineamento (`autoSync`), non a
  ogni battuta del Presidente.
- `prepare`: se la Tavola ha una misura, la bozza si ricava **subito** da essa
  (nessuna chiamata al modello); il giro di redazione resta solo come ripiego
  quando i ministri hanno preso posizione ma nessuna misura esiste.
- `MinisterDialogueRules.ts`: il protocollo diventa «PROPOSTA IN LAVORAZIONE —
  OGNI INTERVENTO»: ogni risposta in seduta termina con almeno un blocco
  `` ```decision ``; una misura senza cifra è già una clausola firmabile; se non
  c'è nulla di nuovo si aggiorna la misura esistente. Restano invariate le
  regole sui numeri (mai inventati) e la provenienza obbligatoria.

Invarianti conservati: Approva non firma; solo la firma accoda; la verifica del
motore resta obbligatoria prima della firma; la mossa scelta non è mai
`accepted`; le partite e i salvataggi non sono toccati (nessuna modifica a
schema o persistenza).

## Verifica

- Nuovo test frontend `councilPropostaFirmabile.test.ts` (11 casi): misura
  `proposed`, Art. 1 con la mossa, nessun segnaposto, riallineamento che rispetta
  correzione e firma tentata, nessuna bozza senza misure, cablaggio
  (`seedChosenRoad` + bozza dalla stanza seminata, `syncDraft` nel giro,
  `editedByPresident`, percorso diretto di `prepare`).
- Aggiornati i test-contratto che difendevano il comportamento vecchio
  (`t06-strada-scelta`, `proposalsSurface`, `councilOptions`,
  `advisorCouncilFlow`, `councilDiscussionIssue`): restano invariati l'apertura
  sulla questione (la issue inviata alla stanza resta senza `options`) e il
  divieto di firmare o accodare dal clic.
- Backend: nuovo caso in `ws-gov-dialogue-to-act.test.ts` per «OGNI INTERVENTO»
  e «misura senza cifra già firmabile». Suite backend **4.229/4.229**, frontend
  **2.214** (2.215 con 1 skip), entrambi i typecheck (sorgenti e test).
- Browser (mock, HTTP intercettati): nuovo
  `e2e/tests/council-proposta-firmabile.spec.mjs` a 390 px — mossa del Consulente
  → seduta con Art. 1 e firma già abilitata; l'intervento del ministro aggiunge
  Art. 2 nella **stessa** bozza senza fase `drafting`; la firma registra l'atto.
  Aggiornati `council-room.spec.mjs` (nessun giro di redazione) e
  `ws-gov-dialogue-to-act.spec.mjs` (la bozza si riallinea da sola a 90/10).
  Tutte le spec del Consiglio/Gov toccate passano: `council-room` 11/11,
  `ws-gov-dialogue-to-act` 1/1, `govux-*`, `council-proposal-card`,
  `council-debt-retirement`, `ws-gov-*` 64/64 (più i noti fallimenti
  preesistenti sotto).

## Limiti e prove mancanti

- **Non** è una prova con provider reale: il comportamento del modello (misura
  in ogni intervento) è verificato solo sul prompt, non su una partita vera.
- Restano 6 fallimenti e2e **preesistenti su `main`** (`4caaa30`), riprodotti
  identici su una copia pulita: 3 in `council-board-exits` (le due uscite della
  Tavola mobile misurate 40 px invece di 44 in questo Chrome) e 3 in
  `government-advisor-hub` / `government-situations` (le schede compatte del
  Consulente non mostrano i fatti verificati, che restano nel payload).
- La ri-verifica del motore avviene a ogni riallineamento: su giri con più
  ministri sono 1–3 chiamate `check-feasibility` in più per turno, non misurate
  con provider reale.
- Non misurato: latenza reale del primo atto e qualità delle misure proposte dal
  modello con il nuovo protocollo.
