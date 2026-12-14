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
- Build, controlli TypeScript e suite frontend superati (2217 passati, 1 saltato). Nella prima suite backend concorrente il test military-warfront-integrity n. 59 ha superato 60 s. Non è stato aumentato il timeout.
