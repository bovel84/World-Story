# Studio scenari — tutti i preset gestibili, partite protette

## Obiettivo

Nello Studio il proprietario gestisce **tutti** gli scenari, anche quelli distribuiti con World Story: crea, importa, modifica, duplica, esporta, archivia dal catalogo, ripristina. Non serve duplicare a mano un preset di serie per modificarlo. I cinque moduli del gioco non cambiano.

## Approcci

- **Modifica diretta dei pacchetti o cancellazione dei file:** semplice, ma sessione, risorse cartografiche, filoni e cataloghi strict leggono ancora file del template durante il gioco e il ripristino. Rischia di cambiare o rompere le partite già create e di perdere le modifiche a un deploy.
- **Duplicazione a mano:** protegge il pacchetto originale, ma non permette di modificare il preset con cui l'utente interagisce nel catalogo.
- **Versioni interne, un solo scenario visibile:** scelto. Lo scenario mantiene il suo posto nel catalogo; la nuova versione vale per nuove partite, ciascuna partita resta legata alla versione che ha usato.

## Esperienza

Nello «Studio scenari»: `Nuovo` · `Importa ZIP` · `Attivi` · `Archiviati`. Ogni scheda espone `Modifica`, `Duplica`, `Esporta`, `Archivia` o `Ripristina`. I preset di serie offrono anche `Ripristina versione originale`, con conferma e senza cancellare revisioni salvate. `Archivia` toglie dallo schermo di nuova partita e impedisce la generazione da una scelta divenuta obsoleta; il proprietario continua ad accedere al pacchetto e le partite in corso restano giocabili.

L'editor esistente modifica nome, descrizione, data, paesi, mappa, premessa, regole, lore, filoni e prompt. I file avanzati (registro storico, bandiere, cataloghi economici/militari `strict`) sono modificabili tramite esportazione e importazione di un pacchetto aggiornato, con diagnosi per campo; non si promette un nuovo editor visuale per ogni tabella. Data e mappa si possono modificare anche in Millennium Dawn, ma la pubblicazione richiede un registro compatibile oppure una scelta esplicita di variante alternativa senza la proiezione originale. Le calibrazioni specifiche non si trascinano a una data o identità incompatibile. Per i preset `strict` resta obbligatorio un catalogo completo e coerente.

## Confini tecnici e accettazione

- Lo scenario visibile conserva un ID logico. Campo additivo `worlds.scenario_revision_id` per i nuovi mondi; nessuna riscrittura di `template_id` o dei dati dei vecchi salvataggi. Un unico resolver per tutte le letture associate al mondo (caricamento a freddo, catalogo, mappa, bandiere, prompt, filoni, provenienza; includere le rotte e non solo `GameSession`). I mondi precedenti senza marcatore usano il pacchetto originario congelato se disponibile, altrimenti il consueto resolver legacy; **mai** l'override attivo. Impronta della revisione completa separata da quella del solo catalogo di simulazione: la cache e l'eventuale riuso di mondi non attraversano revisioni, anche per modifiche solo testuali.
- SQLite è fonte unica per revisione attiva, stato attivo/archiviato e puntatore alla baseline; pacchetti immutabili in un archivio configurabile accanto al DB, fuori dai percorsi copiati dal deploy. Il catalogo per nuove partite filtra sul server; la lista di gestione include gli archiviati, con la stessa politica di accesso del proprietario. Anche i legacy JSON pubblici sono gestibili; le fixture tecniche non entrano nello Studio.
- Per uno scenario di serie, «originale» è la baseline distribuita congelata quando lo scenario entra nella gestione, non una revisione ridefinita da un deploy. Un deploy non scavalca una revisione attiva scelta dal proprietario né riattiva un archiviato. Ripristinare cambia un puntatore; anche un'importazione con sovrascrittura crea una nuova revisione, non rimuove i file correnti. Per i custom, archiviare è reversibile; lo Studio non propone cancellazione fisica in questa prima fase. Usare il controllo proprietario esistente senza cambiare implicitamente la modalità d'accesso.
- Validare pacchetto, data, mappa, integrità storica e modalità di simulazione **prima** di promuovere la revisione. Un errore non cambia il catalogo attivo. Pubblicazione/archiviazione governate da un solo stato autorevole; nessun percorso alternativo diretto per avviare un preset archiviato. Lo Studio mostra il motivo del blocco senza perdere la bozza.
- Test: modificare un preset di serie e un custom; creare un mondo prima e dopo (anche `strict` di prova), confrontare regole/inventari e riaprire entrambi dopo il riavvio; archiviare e ripristinare senza cambiare i salvataggi; ZIP invalido o registro incoerente non sostituiscono la versione pubblicata. Verificare anche la variante storica di Millennium Dawn e la variante alternativa. Eseguire esclusivamente su SQLite e pacchetti isolati; deployment separato.
