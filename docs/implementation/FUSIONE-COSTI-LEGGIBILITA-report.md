# Fusione in chat, costi coerenti e leggibilità mobile — 15 dicembre 2026

Build di partenza: **8a722ff7** (15 dic 2026, 14:15 UTC). Riprodotti prima della
correzione, sulla partita dell'audit (`7d55e2b7fb4d`, stessa build pubblicata):

- «Fondi 1ª e 2ª Brigata»: il parser non riconosceva «e» come elenco, l'ordine
  finiva al modello linguistico, che scriveva l'atto in prosa
  «Fusione 1ª e 2ª Brigata corazzata inDivisione Torino»; la cronaca lo narrava
  («Il Ministro della Guerra fonde le brigate corazzate…») e il 1° aprile la
  tesoreria perdeva ~47 mld di costo generico (32,4 → −14 mld) senza alcuna fusione.
- Creazione e richiamo eseguiti producevano la riga «⚑ Ordine eseguito…» nei
  conti del turno, ma `dispatchComposer` la classificava «routine» e Notizie non
  la mostrava: cronaca assente per le operazioni vere, presente per quella falsa.
- «Riserve mobilitate: 0» nel Quadro nazionale contava le formazioni richiamate,
  non la riserva addestrata (161.000): da lì la prosa «riserve a zero».

## P0 — Fusione in chat collegata al motore

- `ForceCommands.parseForceIntent`: nuova intenzione `mergeMany` per elenchi
  («1ª e 2ª Brigata», «A, B e C nella D», «Fusione … inDivisione Torino»);
  l'ordinale nudo eredita il nome dell'ultimo elemento; «Fondi tutte le brigate»
  e «Concentra tutte le forze terrestri» = concentramento.
- `MilitaryService.previewForceIntent`: fusione singola, multipla e
  concentramento producono **una** operazione `mergeMany`, la stessa del pulsante
  «Fondi selezionati»; anteprima con nomi reali, uomini per reparto, somma,
  reparti PRIMA→DOPO e uomini nel reparto risultante. Nomi risolti a parole
  intere («1ª Brigata» non trova «11ª Brigata»); un omonimo porta la sede
  («Divisione Nord · Roma»).
- Atto firmato: `forceActSentences` legge solo il testo operativo (dopo
  «Ordine di forza:», senza «Art. 1»/«Proponenti»), una frase per operazione.
  Un atto che parla di fondere/sciogliere/creare reparti ma non è risolvibile
  viene **respinto** con la causa (mai narrato, mai addebitato), e il ministro
  in chat chiede i nomi esatti invece di scrivere un atto in prosa.

## P0 — Costi, durate e cronaca coerenti

- Un solo costo e una sola durata per operazione, dal motore: chat, Tavola
  (`/actions/check-feasibility` risponde con l'anteprima Forze), atto firmato e
  addebito. Il richiamo porta nel testo firmato il costo dell'anteprima
  («costo 0,183 mld, effetto immediato») ed è quello addebitato.
  Operazioni organizzative: «Costo 0 · Effetto immediato all'esecuzione dell'atto».
  Marcia: partenza immediata, arrivo in N giorni. Produzione: dal prossimo ciclo
  mensile fino alla consegna.
- Tavola: con un ordine di forza gli «Effetti diretti» sono Costo, Durata e le
  righe PRIMA→DOPO del motore; spariscono stima della strada (47 mld / 120
  giorni) e avvisi da ordine in prosa.
- Ricevute persistenti (`game_force_receipts`, `GET /military/receipts`) per
  ogni operazione eseguita da chat, atto o pulsanti di Forze, con diff verificato,
  costo addebitato (anche la riga Tesoreria prima→dopo) e durata. In Forze:
  «Registro degli ordini». Il ministro, alla domanda di stato, elenca gli ultimi
  ordini, compresi i respinti con la causa.
- Cronaca fedele: una voce per operazione **avvenuta**, generata dalla ricevuta
  (`Nuova divisione — Creata «Brigata Aosta»…`, `Richiamo dal bacino — …`), anche
  nel playback a tappe; nessuna voce per operazioni respinte.
- «Riserve mobilitate» → «Formazioni richiamate» nel Quadro e nei contesti del
  modello; il ministro riceve i numeri Forze letti dal motore.

## P1 — Leggibilità a 390 px

Forze a carte (reparti e armi senza scroll orizzontale, accordion una carta alla
volta); contrasti ≥ 4,5:1 («Salta il briefing» 7,73:1, stati, conti Forze,
badge bianchi su rosso 20 px); barra superiore su due righe con data compatta;
padding inferiore per footer/composer; Organizza con chip «max N» separata e
unità «pz», righe di fusione toccabili da 64 px; Diplomazia con primario fisso
in basso e Annulla come testo; numeri it-IT senza letter-spacing; mappa: nome
del paese sopra il simbolo della capitale (non più coperto), etichette parziali
nascoste, «Cerca luogo»; niente codici ISO né bandiere segnaposto;
«conditions» → «condizioni»; titoli di sezione Diplomazia scuri; riga
d'attenzione su due righe invece di tagliarsi.

## Verifica

- Backend: 353 file, 4320 test; frontend: 252 file, 2253 test; typecheck puliti.
- Copia isolata del DB, partita Italia `6885bb7ba04f`, playback reale:
  fusione 12 → 11 (31.160 uomini), creazione Divisione Torino (riserva
  65.000 → 55.000, deposito 19.804 → 14.799, reparti 11 → 12), richiamo 100.000
  (riserva 55.000 → 155.000, costo 0,183 mld uguale in chat, Tavola, ricevuta e
  tesoreria), concentramento 12 → 1 (197.575 uomini), oltre tetto ridimensionato.
- Limite noto, non introdotto qui: in ambiente isolato senza stima del modello il
  profilo iniziale deterministico dà 108.000 attivi / 97.200 riserva (identico
  fra due partite e fra build 8a722ff7 e nuova); i 195.000 / 65.000 vengono dalla
  stima del modello in produzione.
