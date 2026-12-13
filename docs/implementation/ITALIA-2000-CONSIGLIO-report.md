# Italia 2000 — Consiglio: una risposta, una posizione

Punto 3 della prova del 13 dicembre. Base `2bbaa4c` (crescita/bilancio). Nessun deploy; build pubblica ancora `5482ee9`.

## Riproduzione

Nuovo test browser in `e2e/tests/council-proposal-card.spec.mjs` («Seduta del Tesoro 390/1280 — una risposta, una posizione»), con HTTP mockati: aprire la seduta del Tesoro dal roster, porre una domanda, ricevere una risposta in sei campi (~90 parole).

- Prima della correzione falliva a 390 e 1280 px: nel testo della pagina e nell'albero accessibile la risposta compariva **due volte**. La seconda copia era la regione `role="status"` (`sr-only`) di `CouncilRoomView`, che ripeteva fino a 600 caratteri dell'ultimo intervento: chi legge con uno screen reader o con un estrattore di testo vede la risposta duplicata verbatim. Lo stesso schema era in `MinisterChat`.
- La Tavola leggeva la posizione solo dal protocollo della conversazione (`room.positions`), il roster/scheda dal journal delle proposte: stessa sedia, due fonti, «In attesa / Non ha ancora dichiarato» contro «Favorevole».

## Correzione

- `CouncilRoomView.tsx`, `MinisterChat.tsx`: la regione accessibile annuncia solo chi ha concluso («Intervento 2 concluso: Ministro del Tesoro.»); la prosa vive in un solo articolo della seduta.
- `councilRoom.ts`: `councilBoardPosition` sceglie una sola fonte per sedia — journal del server, poi posizione dichiarata nella seduta, poi nessuna.
- `CouncilRoomBoard.tsx`, `GovernmentOffice.tsx`: nella seduta che si apre con la scheda del Tesoro la Tavola riceve la posizione dallo stesso journal del roster (`councilRosterStanceLabel`): «Favorevole — proposta il …», anche dopo firma o rifiuto del Presidente. Le altre sedie non cambiano. Lunghezza e formato della risposta del ministro (Titolo / Problema / Azione / Costo / Effetto atteso / Rischio, ≤120 parole) non sono toccati.

## Verifica

- Browser (mock): 26/29 tra `council-proposal-card`, `ws-gov-council-meetings`, `council-board-exits`, `council-board-layout`, `minister-reply-envelope`, inclusi i 2 nuovi. I 3 falliti sono in `council-board-exits` (controlli di uscita 40 px contro 44 attesi) e falliscono identici sulla base `2bbaa4c`.
- Frontend: 2.196 test in 243 file, tutti verdi dopo la build (il test del bundle si salta solo senza `dist`). Build coordinata riuscita.
- Non verificato con il provider reale: la qualità e la lunghezza effettiva delle risposte dei ministri.
