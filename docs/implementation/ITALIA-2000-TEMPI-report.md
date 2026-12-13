# Italia 2000 — Tempi di avanzamento

Punto 5 della prova del 13 dicembre. Base `904f070`. Nessun deploy: la build pubblica resta `5482ee9`.

## Dove andava il tempo (partita reale del 13/12, sola lettura)

Partita `a48837a6ef51` nel DB live, letta in sola consultazione (`mode=ro`), più il log del backend:

| Salto | Generazione del modello (job) | Checkpoint (ora di creazione) | Durata del run |
| --- | --- | --- | --- |
| 01/01 → 18/01, poi «Intervieni» | 04:16:14 → 04:16:40 (26 s) | 08/01 04:16:40 · 18/01 04:16:57 | 43 s |
| 18/01 → 01/02 | 04:18:54 → 04:19:22 (28 s) | 24/01 04:19:22 · 27/01 04:19:35 · 30/01 04:20:47 · 01/02 04:21:58 | 3 min 05 s |
| 01/02 → 01/03 | 04:22:39 → 04:23:08 (29 s) | 10/02 04:23:08 · 18/02 04:23:21 · 24/02 04:24:33 · 28/02 04:25:45 · 01/03 04:25:56 | 3 min 16 s |

Il log mostra ogni checkpoint scritto nella stessa riga successiva alla `POST …/next`: il server risponde subito. Gli intervalli tra i checkpoint (13–72 s) sono quindi il tempo fra un click e l'altro su «Evento successivo», non lavoro del server. Gennaio è stato spezzato in due blocchi dall'«Intervieni» del 18/01 e dalla seduta del Consiglio che ne è seguita (04:16:57 → 04:18:54). Con il provider reale la generazione di un mese è stata 26–29 s; il resto dei 3 minuti erano letture obbligatorie, un click per evento.

## Correzione

- `useSimulationPlayback.ts` `handleSkipToDestination`, `SimulationEventReader.tsx`: nel lettore, finché restano eventi, compare «Salta al 1 marzo 2000 · N eventi nelle Notizie» (≥ 44 px a 390 px). Un solo click autorizza i checkpoint rimanenti **uno per uno con la stessa POST canonica `/next`**: nessuna scorciatoia lato server, nessun checkpoint saltato, eventi e bollettini restano nelle Notizie. Durante l'operazione il pulsante principale dice «Avanzo fino al …». Si ferma se cambia partita o run e al primo errore. «Evento successivo», «Intervieni nel governo» e l'attesa con fase e tempo trascorso non cambiano.
- Stima con i tempi misurati: un mese passa da circa 28 s di generazione più un click per evento a circa 28 s più un click.

## Verifica

- Nuovo test nel browser (HTTP mockati) `e2e/tests/salta-eventi.spec.mjs`: falliva prima (pulsante assente), ora 3/3 — un click porta a 01/02 con esattamente 3 `POST /next` per 3 checkpoint, a 390 e 1280 px; all'ultimo evento resta solo «Procedi fino al …».
- Browser 59/59 tra `lettore-ricentra`, `avanzamento-riprova`, `wait-feedback`, `mappa-opere-eventi`, `salta-eventi`; frontend 2.202/2.202.
- Non misurato: un mese reale con provider dopo la modifica, né la riduzione del tempo di generazione (26–29 s, già sotto l'obiettivo di 2 minuti).
