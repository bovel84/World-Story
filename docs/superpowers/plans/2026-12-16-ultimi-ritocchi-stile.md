# Ultimi ritocchi di stile — piano

> Esecuzione inline; checklist di verifica.

**Obiettivo:** rifinire i sei punti richiesti, senza cambiare meccaniche o dati.
**Spec:** `docs/superpowers/specs/2026-12-16-ultimi-ritocchi-stile-design.md`.
**Architettura:** aggiornare la cascata esistente, separare il contenuto scorrevole di Nazione dalle schede, mantenere la ricerca controllata.

- [x] Riprodotto il contrasto insufficiente del salto (1,11:1 e 1,52:1) e il mancato scroll separato di Nazione a 390 px.
- [x] Applicati i token ai fogli esistenti, sostituite cartella Home e X nativa della ricerca mappa. Le relazioni estere rimangono in fondo, nello stesso corpo scorrevole di Nazione.
- [x] Build TypeScript/Vite e due prove Playwright a 390 px con API simulate. Non eseguita la suite completa né la regressione su un salvataggio reale.
- [x] Salvataggio nel branch locale, senza pubblicazione.

**Punti da controllare:** schede su più righe, raggiungibilità del fondo e tab ancora visibile; contrasto sia del testo principale sia della nota «eventi nelle Notizie»; focus della ricerca e pulizia query senza navigare; icone decorative con etichette dei comandi intatte; niente modifiche fuori dal frontend.
