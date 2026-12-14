# Mappa, reparti e controllo — verifica locale

Ramo feat/mappa-controllo, base eef381a. Nessuna pubblicazione. Tutte le prove usano mondi locali temporanei.

- Inizialmente F e G di map-p2-military fallivano con la risposta mock già aggiornata: la camera tornava alla patria. Ora si aspetta la revisione militare e si segue il reparto fino all’arrivo. La rotta usa giorni del gioco, non un timer grafico. Gli ordini testuali accettati con nome esatto e univoco di un reparto persistente riusano il trasferimento di Forze. Nessuna scelta automatica tra omonimi.
- Il filtro agisce sulla proiezione della mappa, non sull’inventario. Una mobilitazione con cityName deve coincidere con una città della provincia avente coordinate reali. Il provider deve fornire il luogo nell’evento strutturato. Il posizionamento non autorizza da solo il reclutamento di una quantità richiesta.
- owner rimane il controllore. occupation conserva sovrano e colore originari. L’avanzamento della simulazione può cambiare controllo senza un evento cartografico esplicito: anche questi cambi viaggiano nella risposta del checkpoint. Effetti espliciti e non ambigui per occupazione, restituzione, annessione provinciale o nazionale. La mera occupazione non annette. Il trasferimento generico precedente resta compatibile.
- game_regions: aggiunte nullable occupation e region_status. Prima di qualsiasi rilascio, copiare insieme DB e archivio .scenario-revisions. Nessuna conversione degli scenari o dei vecchi salvataggi.

## Prove

- Test mirati: 140 backend controllo, fronti e mappa; ulteriori 21 su patch e playback. 52 frontend modelli e 40 proiezione/store. Conteggi parzialmente sovrapposti.
- Browser mock: 23/23 avanzamento e marker; 2/2 politica a 390 e 1280 px. La prova verifica il layer di occupazione renderizzato e la scomparsa dell'etichetta nazionale.
- Browser reale: npm run build, poi da e2e eseguire node_modules/.bin/playwright test --config=playwright.control.config.mjs. Due processi Node separati e SQLite temporaneo. Il primo prepara i checkpoint usando i servizi del motore; il secondo offre le route Express reali su una porta di loopback effimera. La UI riapre avvio → tappa → arrivo → tappa a entrambe le larghezze. Baseline: la longitudine della città era sostituita dal centroide. Build modificata: 1/1. Questo prova il ripristino di checkpoint, non la qualità di un provider esterno, né il comando di rewind di una partita in produzione.
- Build, controlli TypeScript e suite frontend superati (2217 passati, 1 saltato). Nella prima suite backend concorrente il test military-warfront-integrity n. 59 ha superato 60 s. Non è stato aumentato il timeout; rieseguito da solo passa in 22,2 s.

## Correzioni dopo la revisione indipendente

- Un reparto creato da Forze riceve `mapDeployment` già alla nascita: prima solo il primo trasferimento lo rendeva visibile, quindi una formazione pagata restava assente dalla mappa. Test in military-units n. 11.
- La mappa distingue i nomi politici esatti dagli alias fuzzy: `Italia` risolve, `Ital` no. L'annessione nazionale risolve sovrano e nuovo proprietario con la stessa tabella di alias (codice, registro, nome italiano), senza creare proprietari fantasma. Test in map-features.
- Un `complete_mobilization` con una città non attestata non perde più la formazione già pianificata: conserva il punto della mobilitazione esistente. Una `spawn_unit` con località non valida resta rifiutata, perché una nascita non verificabile non va inventata. Test in world-mutation-service.
- Un eco testuale di `move_unit` su un reparto persistente non produce più «Movimento non eseguito» accanto alla marcia reale: il movimento persistente ha un solo esecutore. Test in military-p6.
- La lettura pubblica espone `occupation.sovereignName` con la stessa fonte dei nomi politici, e la bandiera torna quella dello scenario quando il sovrano occupato coincide con l'apertura; dopo l'annessione la bandiera segue il nuovo proprietario. Test in routes-playback.
- Verifica mirata dopo le correzioni: 154 backend, 246 frontend, TypeScript e typecheck dei test puliti, 17 browser mock (incluse occupazione/liberazione/annessione a 390 e 1280 px e rewind).

## Seconda revisione (d5b53ed)

- `mapDeployment` segue il `regionId` finale del reparto, non solo il piazzamento legacy: un reparto con una regione è sempre proiettato, anche senza `addArmyObject`.
- Gli alias politici esatti includono codice, nome del registro, nome italiano curato e alias canonici del mondo verificato: un'annessione nominata «Poland» o «Repubblica di Polonia» risolve, mentre un prefisso come «Ital» resta rifiutato. Il test di annessione usa il nome del registro, non quello italiano.
- Aggiunto il verso opposto del filtro: l'eco di movimento di un reparto persistente viene scartato, ma l'eco di un oggetto legacy diverso arriva ancora al servizio di mutazione.
- Il `transfer` legacy senza effetto territoriale mantiene di proposito il resolver tollerante (compatibilità con i salvataggi e con i mondi esistenti); solo gli effetti territoriali espliciti e `annex_polity` richiedono alias esatti. Resta un'incoerenza dichiarata, non una regressione.
- Verifica: 155 test backend mirati, entrambi i typecheck puliti. Suite backend completa: 4243/4243 in 346 file. Browser reale di controllo: 1/1 a 390 e 1280 px.
