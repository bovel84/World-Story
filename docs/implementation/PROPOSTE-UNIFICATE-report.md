# Proposte unificate e contestuali (16 dicembre 2026)

Base `b0b71250`. Nessuna modifica a concept, cinque moduli, scenari, palette o motore di simulazione.

## Cosa è cambiato

- **Un solo registro**: \`council_proposals\` conserva una revisione contestuale (provenienza, priorità, prove, preventivo, esito). La lista aperta non è più troncata dalle righe terminali e ritrova anche proposte aperte più vecchie.
- **Nessun binario Tesoro**: rimossi «Proposta del Tesoro» e «Richiesta del Tesoro». Il rimborso tipizzato resta un caso del motore, con preventivo, ricevuta e firma propri, ma si presenta nella stessa scheda degli altri ministri.
- **Rivalutazione al punto stabile**: dopo il bootstrap riuscito e ogni avanzamento committato (incluso il playback e la chiusura/interruzione del salto) tutte e sette le sedie sono valutate sugli stessi fatti. Al massimo una proposta spontanea aperta per sedia; nessuna scadenza per età.
- **Giorno 1 → giorno 20**: problema ancora presente ma meno urgente = stesso ID con priorità e motivo aggiornati; prova assente = «Da verificare»; prova di risoluzione o impraticabilità = «Ritirata» con data, motivo e fonti, conservata nel registro. Costo/durata/effetto diversi = «Da riapprovare» con confronto prima/dopo; la firma resta bloccata finché il Presidente non riapprova.
- **Un solo preventivo**: chat, elenco, seduta, Tavola e firma usano lo stesso preventivo del motore. Per gli ordini civili la stima è quella canonica del motore ed è salvata sulla proposta al momento della firma; per Forze e rimborso non esiste stima generica.
- **Firma esatta**: la UI invia l'ancora del contesto caldo, la versione coda e il fingerprint del preventivo; il server ricontrolla tutto e, se il preventivo è cambiato, riporta la proposta aggiornata da riapprovare invece di firmare. Le bozze legacy senza revisione e i client vecchi restano sul contratto precedente: il fence scatta quando i campi sono dichiarati.
- **Chat**: solo una richiesta esplicita («fammi una proposta…») può registrare una misura, dopo una risposta completa e con prove esplicite del motore; domande di stato, chat libera, interruzioni e apertura seduta non scrivono nulla. La stessa misura non entra due volte.
- **Salvataggi**: il checkpoint contiene le proposte non firmate e la loro revisione; il ripristino archivia il futuro e riporta solo le righe salvate, **riancorate al turno e alla data del checkpoint** (senza questo, ogni decisione successiva rispondeva «contesto cambiato»). Le prove degli atti firmati restano uniche per `actionId` e si leggono nel Registro degli atti; la proposta firmata non rivive come proposta aperta. I checkpoint vecchi mantengono il comportamento precedente, senza ricostruzioni retroattive.
- **Interfaccia**: Governo apre «Proposte» con conteggio, stato, autore, data, costo/effetto e motivi; una riga apre l'ID esatto nella seduta dell'autore e nella Tavola. Il numero in attesa distingue le proposte da verificare. Il roster mostra lo stato dal registro per ogni sedia.

## Verifica (locale, API simulate dove indicato)

- Backend: 356 file, 4343 test (inclusi journal, policy, richieste in chat, rotte, ripristino). La suite completa è verde dopo l'aggiornamento dei due test di memoria del Consiglio, che davano per scontata l'assenza di proposte contestuali.
- Frontend: 259 file, 2329 test; `tsc` pulito.
- Browser 390 px (`e2e/tests/proposte-unificate.spec.mjs`): proposta non-Tesoro in elenco → seduta → Tavola con lo stesso ID, costo e comandi; rimborso Tesoro approvato e firmato con `queueVersion` e `quoteFingerprint` esatti.
- Le vecchie spec `council-proposal-card` e `council-debt-retirement` descrivevano la sezione esclusiva del Tesoro e sono state sostituite dalla nuova spec.

## Limiti dichiarati

- Il messaggio in chat instrada una richiesta di proposta con l'analisi del ministro: la proposta nasce solo se la risposta porta una scheda con prove ammesse. Una sedia senza fatti pertinenti resta senza proposta e lo dichiara.
- Le prove di risoluzione disponibili oggi sono: debito estinto (debito misurato a zero), relazioni non più ostili, e ritorno del segnale sociale sotto la soglia di salienza per Istruzione e Sanità. Altri casi restano «Da verificare».
- Il collaudo reale su una partita Italia Millennium Dawn non è stato eseguito in questa sessione: le prove sono su fixture e API simulate.
- La revisione indipendente ha chiesto un test della modifica dell'importo al centesimo e dei tetti cumulativi: la copertura e2e del rimborso è ora più stretta (due spec legacy sostituite da una spec unificata). La logica resta coperta dai test backend del rimborso.
- Nessuna pubblicazione: build e deploy restano da fare su richiesta esplicita.
