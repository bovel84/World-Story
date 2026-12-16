# World Story — Proposte unificate e contestuali

**Base:** produzione e `origin/main` verificati su `b0b71250`. **Brief:** `world-story-proposte-unificate-16-dicembre.md`, con conferma del ritiro automatico basato su prove del motore.

## Obiettivo

I sette ministri italiani usano un unico registro persistente. Governo, seduta e Tavola mostrano la stessa proposta e la sua ultima revisione, non tre copie. Il Tesoro non ha una sezione né uno stato privilegiato; rimborso tipizzato, preventivi, ricevute e ordini firmati restano autentici. Nessun cambiamento ai cinque moduli, agli scenari, alle regole del motore o alla palette.

## Approcci

- **Solo UI:** riusare i pannelli esistenti con etichette uguali. Non risolve le proposte del browser che spariscono né il rewind.
- **Registro server + rotazione o scadenza fissa:** limita il volume, ma può tenere in alto una proposta superata o rimandare un'urgenza indipendentemente dallo stato.
- **Scelto: registro server + valutazione per fatti.** Estendere `council_proposals`, già con scope, revisione e firma. Un valutatore deterministico insieme agli adattatori del motore dice quando proporre, rivedere o ritirare. L'interfaccia si limita a proiettarne l'esito.

## Cadenza e fonti

1. Con la prima fotografia stabile della partita e dopo ogni avanzamento committato, valutare tutte le sedie (`tesoro`, `lavori`, `istruzione`, `sanita`, `esteri`, `interno`, `guerra`) con la stessa politica. Mai durante un'anteprima, una lettura GET, una domanda di stato o un turno abortito. La prova vede solo checkpoint già pubblicati, mai eventi futuri. La regola e i motivi delle assenze sono visibili in Governo.
2. Al massimo una proposta **spontanea** aperta per sedia. Scelta per urgenza, poi tie-break stabile; nessuna quota da riempire. Strade soltanto se pertinenti a una prova verificabile e a un'azione riconoscibile dal motore. Dato misurato e riferimento stabile al fatto, oggetto, perché ora, costo, durata, effetto e rischio; un dato assente è «Non verificato», non zero.
3. I segnali, gli atti già firmati, gli effetti verificati e i rifiuti pertinenti del ramo informano ogni scelta. Nessuna riscrittura semantica per aggirare un rifiuto: stesso bisogno e stessa azione rimangono deduplicati, salvo nuova evidenza operativa che cambia l'esito della valutazione e viene mostrata. Una richiesta esplicita in chat può aggiungere una misura distinta anche se esiste una proposta spontanea; se ripete quella aperta, riporta al suo ID. Salvataggio solo dopo risposta completa, validata e ancora pertinente allo scope: interruzioni o risposte non documentate non creano righe. Domande di stato, chat libera e apertura seduta non creano nuove proposte.

Le fonti esistenti, per sedia: Tesoro (cassa, saldo, servizio del debito e quote canoniche); Lavori (opere e carenze documentate dall'agenda e dal catalogo); Istruzione (atenei e segnali civili misurati); Sanità (stabilità e voci di sanità **e sostegno**, senza scorpori inventati); Esteri (relazioni e impegni effettivi); Interno (fazioni e pressioni registrate); Guerra (prontezza, unità e scorte misurate, piani accettati dal parser Forze). I dati da soli non autorizzano una firma: una strada con preventivo o effetto non verificato resta esplicitamente «Da verificare». Nessuna sedia accende una proposta solo per riempire l'elenco.

## Ciclo delle proposte non firmate

| Stato verificato al nuovo giorno | Esito |
| --- | --- |
| Problema ancora presente, urgenza mutata | Stesso ID. Cambiano priorità e spiegazione, non l'approvazione se le condizioni operative restano uguali. |
| Costo, durata, effetto o condizione operativa cambiano materialmente | Mostrare precedente e attuale. Sospendere la firma finché il Presidente approva la revisione esplicitamente; non cancellare correzioni del Presidente in silenzio. |
| Dati insufficienti o temporaneamente indisponibili | «Da verificare» con motivo, rimane in elenco; niente prova di risoluzione e niente nuovo costo fittizio. |
| Problema risolto o misura impraticabile con prova positiva | «Ritirata» con data di gioco, motivo, riferimento e autore; conservata nel registro. Ritiro e traccia sono un solo commit. |

Nessuna scadenza per età. Rivalutazione idempotente rispetto a riaperture, retry e doppia consegna. Per un cambio materiale si confrontano gli input e gli esiti operativi canonici (importi alla precisione effettivamente addebitata, durata, operazione, condizioni ed effetto), non la sola data, una riscrittura di testo o il punteggio d'urgenza. Una proposta ritirata è terminale: resta nel registro, libera lo spazio in attesa, non si riattiva; un nuovo ID è possibile solo con un nuovo fatto pertinente e motivato. L'avanzamento non riscrive né ritira atti firmati. **Approva** produce una bozza; **Modifica** non firma; **Firma**, solo esplicita, con versione, ancora e coda correnti. Un preventivo obsoleto non può essere firmato in una corsa fra due richieste. Stesso costo/preventivo in chat, Tavola e addebito; se la verifica canonica già prevista dal motore rifiuta l'atto, mostrare il rifiuto con ricevuta, non una notizia di successo.

## Superfici e salvataggi

- Governo: «Proposte», conteggio delle proposte che attendono una decisione, data e stato, costo/effetto sintetici, ordine per urgenza e data. Contare solo le proposte non firmate sulle quali il Presidente può decidere adesso, comprese le revisioni pronte da riapprovare. «Da verificare» è visibile ma non contato; firmate, rifiutate e ritirate sono nel registro e non gonfiano il conteggio. Aprire una riga indirizza l'ID esatto alla seduta dell'autore. L'intestazione attribuisce le proposte ai ministri; il Consulente orienta, non è il proponente di default.
- Seduta e Tavola: scheda condivisa, stessi comandi e motivi; la selezione della proposta carica la sua versione, non l'ultima riga della sedia. «Proposta attuale» mostra proponente, costo, durata ed effetti anche prima di approvare. Le domande e le bozze non firmate non appaiono come eseguite.
- Checkpoint nuovi: catturare le proposte e la memoria di decisioni rilevante al punto salvato (inclusi rifiuti e ritiri), anche nell'autosave unico. Ripristinare solo le righe del checkpoint, nello scope di destinazione, riancorate al turno e alla data del checkpoint; il futuro abbandonato resta in archivio e una firma non rivive come proposta aperta: la sua prova resta nel registro degli atti e delle ricevute. Non duplicare associazioni o esecuzioni per gli ordini firmati: ciascuna associazione a `actionId` rimane unica e basata su prove/autorizzazioni del motore. Checkpoint vecchi senza queste informazioni mantengono il comportamento di rewind attuale: si archivia il futuro e non si importano righe a posteriori per somiglianza di data. Un cambio di mandato non rende firmabile nel nuovo mandato una vecchia approvazione: attribuzione e traccia restano leggibili, ed eventuale nuova proposta va rivalutata.

## Collaudo e rilascio

Italia, Millennium Dawn 2000, Chromium mobile **390 px**. Verificare regola visibile per ciascuna sedia, tre proposte (Tesoro incluso), chat esplicita con una quarta sedia inizialmente senza proposte, passaggio da urgente a meno urgente e ritiro con traccia fra giorno 1 e giorno 20, avanzamento di un mese senza perdita silenziosa, due firme con costi/cronaca coerenti, concentrazione esatta Forze, Diplomazia, round-trip delle proposte. Qualsiasi ripristino avviene solo su database e revisioni isolati. Nessun deploy implicito; una futura release è solo da PR con check richiesto e identità build verificata.
