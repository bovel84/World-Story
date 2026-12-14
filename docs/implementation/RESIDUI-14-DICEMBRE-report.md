# Residui 14 dicembre — P0 salvataggio, P1 Notizie, P2 lingua/mappa

Build di partenza: `b7a6168` (14/12/2026 19:37 UTC).

## P0 — la partita non compariva in «Continua partita»

**Causa riprodotta (sola lettura).** `GET /api/saves` restituiva 110 righe:
109 snapshot interni `__rewind__` e un solo salvataggio utente. La partita
Italia 2000 (`3d1dce279267`, turno 3, 01/03/2000) aveva solo il rewind del
turno 2: il motore scriveva il rewind **prima** del salto e non salvava mai lo
stato raggiunto; la creazione non produceva alcun record. Non era un filtro
UI: il salvataggio visibile non esisteva.

**Correzione.**
- `__autosave__` riservato ma visibile: uno per partita, sovrascritto in una
  transazione (DELETE della sola riga autosave + INSERT); mai un salvataggio
  utente toccato.
- Autosave alla creazione (bootstrap riuscito) e a ogni avanzamento concluso
  (`processAllPendingActions`, `processWorldAdvance`, `processNextAction`);
  una pausa non è un punto stabile.
- Un errore di autosave non annulla il turno: log con build, evento SSE
  `autosave_failed`, toast italiano e `autosaveError` nel risultato.
- `GET /api/saves` aggiunge `nation` (da `players.name`), `scenario` (da
  `worlds.name`, senza timestamp di creazione) e `kind`
  (`autosave`/`user`). Dati assenti restano `null`, mai inventati.
- Home e archivio mostrano «Salvataggio automatico», nazione e scenario;
  l'autosave resta senza pulsante Elimina (e il backend risponde 403).

## P1 — Notizie

- Il badge conta **dispacci visibili** (gruppi), non copie né singole edizioni.
- Un titolo è un solo dispaccio anche fra mesi; le edizioni con corpo diverso
  restano consultabili. La riga principale è la più recente, con le date delle
  altre edizioni; le precedenti stanno in «N aggiornamenti precedenti».
- Copie equivalenti fuse, lettura condivisa; i bollettini periodici con le sole
  cifre cambiate restano lo stesso dispaccio.

## P2 — lingua, mappa, leggibilità

- «Intervene» → «Intervieni», «Timeline» → «Cronaca», `T{turn}` → «Mese {turn}»;
  «Cronaca del salto» nel lettore.
- Mappa: chip e camera usano la stessa `resolveEventLocation`. Se il titolo nomina
  una città esplicita che l'attribuzione del motore non comprende (es. Baghdad
  con effetti a Washington), vince la scena del titolo; un attore-Paese non
  sovrascrive l'attribuzione. Apertura e fine mese ricentrano sulla nazione
  giocata quando non c'è un movimento da seguire.
- «Salta il briefing» leggibile; date dell'articolo non troncate; footer mobile
  icona + etichetta con altezza rail coerente; badge Forze spiegato in
  `aria-label`/`title` («N reparti con criticità o avviso»).
- Plurali territorio/territori, «Regno» → «Nazione», spazi in
  «Per il Governo di …» e «includono …», percentuali con virgola.
- Dopo la firma il Governo rilegge coda e prove dello stesso scope: il Registro
  degli atti non può dire «Nessun atto firmato» mentre l'atto è in coda o ha
  una ricevuta.

## Verifica eseguita

- Frontend: `244` file, `2219` test passati, `1` skipped; typecheck e build OK.
- Backend: `4243` test passati; `military-warfront-integrity` test 59 supera i
  60 s (timeout del test, non una regressione). Typecheck e typecheck test OK.
- Test mirati P0: persistenza autosave (una sola riga, utente intatto) ed elenco
  con nazione/scenario/kind.

## Limiti

- Il vecchio salvataggio perso prima della correzione non viene ricostruito:
  non esisteva alcuno stato raggiunto da cui ricavarlo. Nessun salvataggio
  esistente è stato modificato o ripristinato.
- Non è stata eseguita una validazione real-provider in produzione; prima del
  deploy resta il backup di DB e archivio scenari.
