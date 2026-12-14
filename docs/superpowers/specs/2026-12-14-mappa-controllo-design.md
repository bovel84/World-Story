# Mappa, reparti e controllo territoriale — 14 dicembre 2026

Comportamento confermato dall'utente, relativo alla mappa del gioco World Story.

## Cosa vede il giocatore

- Nessun marker di esercito iniziale sulla mappa politica. Il modulo Forze continua a mostrare l'organico completo. Non si cancellano né si ricreano unità per modificare l'aspetto della mappa.
- Solo una mobilitazione o un trasferimento confermato dal motore fa comparire il relativo reparto. «Mobilita 30.000 uomini a Milano» deve indicare Milano, non il centro convenzionale della provincia. Se il luogo o il reparto non è identificabile, o il motore non convalida la richiesta, nessun marker inventato. Una bozza, una firma ancora in coda e un messaggio del consulente non sono esecuzione.
- Con i giorni di gioco il marker segue le tappe effettivamente raggiunte. Si vedono percorso restante e destinazione. All'arrivo resta il marker, non la rotta. Il lettore degli eventi mantiene la priorità. Non cambiano zoom, hitbox o filtri per simulare il movimento.
- L'occupazione temporanea lascia riconoscibile la nazione sovrana e sovrappone un tratteggio del colore dell'occupante. La liberazione ripristina la situazione sovrana. Il transito non occupa e l'occupazione dell'ultima provincia non equivale ad annessione.
- L'annessione confermata integra la provincia nel colore e nei confini del nuovo Stato. Per l'annessione nazionale completa spariscono nome, bandiera e confini nazionali dello Stato assorbito, non i nomi delle città o i limiti amministrativi interni. L'identità dei reparti non cambia in base al terreno.
- Stesse regole per giocatore e IA, salvataggi, riapertura, riavvolgimento e cambio di ramo. Conservare inventari, scenari, mondi strict e partite precedenti. Nessuna deduzione retroattiva sulla sovranità da un vecchio colore o da testo narrativo.

## Perché intervenire sia nel motore che nella vista

Un filtro generale nasconderebbe anche i reparti richiesti. Un'animazione locale inventerebbe tappe. Oggi il parser rende equivalenti occupy e annex, e lo stato regionale dinamico non memorizza la sovranità precedente: cambiare solo i colori non consentirebbe di distinguere una liberazione da un'annessione dopo la riapertura.

Criterio di accettazione: una partita locale isolata mostra l'intero ciclo anche dopo riavvio a 390 px e su desktop. Nessun test può caricare partite di produzione, scrivere negli archivi reali o richiedere un deploy.
