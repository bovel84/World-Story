# Chiusura stile: Nazione, Notizie, Diplomazia, Impostazioni, Salva (16 dic 2026)

Build di partenza: `0fe71dba`. Solo presentazione (nessuna meccanica, numero o salvataggio toccato).

## Cosa è cambiato

- **Nuovo foglio `styles/closure-style.css`** (importato per ultimo dopo `home-alignment.css`), con i token della home (`--bg`, `--surface`, `--surface-2`, `--ink`, `--ink-2`, `--muted`, `--primary`, `--accent`, `--bronze`, `--border`, `--bg-dark`; `--bronze` scurito a `#7a5a26` per ≥ 4,5:1 su crema e salvia). Usa `html body … !important` solo dove i fogli legacy vincono con `!important`.
- **Nazione e Crisi**: eliminati i fondi navy, il viola e i titoli sans. Header su `--surface-2` con occhiello mono bronzo, titolo serif, chiusura pill; tab pill salvia con attiva verde; metriche, sintesi, verdetto, crisi, fazioni, debito, bilancio, mercato risorse, agenda, catalogo armi e approfondimenti su carte `--surface` radius 16 con testi `--ink`/`--ink-2`, chip/badge pill outline, barre `--primary`/`--bronze`/`--accent`. Anche i dettagli aperti (Approfondimenti) sono nel sistema.
- **Notizie**: `.event-feed-list` non è più navy; fondo `--bg`, card `--surface` radius 16 con bordo semantico, data mono bronzo, chip categoria pill outline (niente viola/blu pastello), «In evidenza» e «Cronaca internazionale»/«Tempo manuale» in palette, articolo e NewsFlash in carta avorio (titolo serif 28px, kicker bronzo, «Chiudi» pill), pulsanti del sistema unico.
- **Diplomazia** (elenco, nuova chat, chat): via il bianco puro (`--bg`/`--surface`), header salvia con titolo serif senza sottolineatura, bolle avorio/salvia, composer avorio, textarea e input radius 12 con focus bronzo, invio verde, chip suggerimento pill, date mono bronzo, «sta scrivendo» salvia chiara con testo scuro, bandiere come immagini (`flagcdn`, `FlagIcon`) e non emoji.
- **Impostazioni tecniche**: modale avorio con header salvia, titolo serif, sottotitolo `--ink-2`, provider come card radius 12 (selezionato verde tenue), campi radius 12, etichette mono bronzo, footer con «Salva e usa» primario verde a tutta larghezza dentro la scheda (niente navy squadrato né taglio a 390 px), «Annulla» outline, «Verifica modello» con icona lineare.
- **Dialogo Salva**: header salvia, titolo serif, input radius 12, «Annulla» outline e «Salva» primario verde pieno radius 12, distinto a colpo d'occhio.
- **Overlay di avanzamento / Time desk**: contenitore e riquadri avorio radius 16, titoli serif, etichette mono bronzo, destinazioni rapide e input radius 12, pulsante «Vai al prossimo evento importante» e «Intervieni» nel sistema unico, spinner verde, banner di avanzamento su carta (niente nero/navy).
- **Trasversali**: icone lineari al posto delle emoji in menu di gioco (Salva/Carica/Mondo/Rivedi/Modello), ingranaggio, hamburger HUD, rail dei moduli, briefing (puntini di stato CSS), «Intervieni», «Verifica modello» e chiave API; controlli HUD pill/radius 12; badge viola → `--accent` con cifra bianca; focus ring bronzo 2px ovunque.

## Verifica

- Audit automatico a 390 px sulle schermate chiuse (Nazione 4 sezioni con dettagli aperti, Notizie, articolo, NewsFlash, Diplomazia elenco/nuova/chat, Impostazioni, Salva, menu, Time desk, avanzamento): **0 elementi navy/viola/bianco puro/nero puro**, **0 testi sotto 4,5:1**, **0 pulsanti/controlli squadrati** (esclusi i controlli di sistema già esclusi).
- Test frontend: 254 file / 2327 test (inclusi `closureStyle.test.ts`, aggiornati `CountrySelector.localization`, `GameMenu`, `hudMobileLayout`). Typecheck pulito. Backend non toccato.
