# Avvio degli scenari senza stime valide

> **For agentic workers:** implementare in worktree isolato; test di regressione rosso prima della modifica.

**Obiettivo:** un errore del provider o una stima incompleta non deve bloccare un nuovo scenario non-strict che dispone di una base deterministica valida.

**Evidenza:** Millennium Dawn/ITA: risposta 401 o 429; Millennium Dawn/CAN: sezione nazionale senza campi validi. `GameSession.initializeCountryProfiles` richiede una stima completa; la coda classifica il rifiuto come bootstrap fallito.

**Contratto:** stessa stima preferita quando disponibile. Solo sul rifiuto della stima, scegliere un profilo deterministico del motore, validarlo prima di scrivere e dichiararne la provenienza. Non allentare la validazione LLM né scambiare assenza di dati per evidenza. Preservare gli inventari authored, i valori calibrati, gli scenari strict, i salvataggi esistenti e la scadenza della coda. Nessun provider reale o deploy in questo intervento.

- [x] Riprodurre con sessioni/SQLite isolati: provider non autenticato e sezione nazionale incompleta. Verificare che profilo, apertura e caricamento siano coerenti.
- [x] Modificare `game-session.ts`: ripiego solo sull’errore tipizzato della stima; niente stime NPC aggiuntive in quel percorso. Conservare il firewall e fallire con dati non validabili.
- [x] Limitare le capacità inferite del ripiego ai tetti della validazione, che non scendono sotto l’inventario authored. Il ripiego non usa le ancore di compatibilità legacy.
- [x] Rieseguire test di coda, stima, profili, restore e build. Nessun accesso in scrittura a produzione.

**Verifica:** 196 test backend mirati in 12 suite, typecheck e build backend. Con Express compilato, SQLite temporaneo e provider simulato, Italia (HTTP 401, 390 px) e Canada (risposta nazionale vuota, 1280 px) arrivano alla schermata di gioco il 1° gennaio 2000. Il profilo nazionale indica il ripiego; l’Italia conserva la cassa calibrata di 22,92 mld. Nessun deploy.
