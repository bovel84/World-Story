# Ultimi ritocchi di stile

Base verificata: `6415de70`. Solo frontend, senza modifiche a meccaniche, dati o salvataggi.

**Scelta:** correggere gli stili all'origine e aggiungere solo i selettori locali necessari. Un nuovo foglio globale aumenterebbe i conflitti. Per Nazione, lasciare testata e schede nel flusso sopra il corpo scorrevole evita un offset fisso che si rompe quando le schede vanno a capo; non serve misurare il DOM via JavaScript.

- Cronaca: serif per il titolo, Salta come secondario verde su avorio, contrasto minimo 4,5:1.
- Nazione: inset e testo avvolgibile per pillole e diciture, barra neutra bronzo, testata e schede sempre visibili senza coprire il corpo.
- Focus, icone, salvia: usare i token esistenti, sostituire solo i residui indicati; X esplicita nella ricerca mappa con nome accessibile.
- Verifica ridotta come richiesto: build frontend, una prova browser mirata a 390 px con API simulate e nessun accesso alla banca dati live.
