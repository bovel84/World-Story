# Mappa — opere, lettore e nomi

Base: `origin/main` `d983ea5`. Implementazione locale, nessun push/deploy, nessun accesso al database dei salvataggi live.

- **Opere:** catalogo visivo condiviso. Tocco/Enter/Spazio aprono nome, regione, stato e fase disponibile senza aprire la provincia; il comportamento delle città rimane invariato. Bordo tratteggiato per un cantiere, indicatore di completamento solo nei 30 giorni dopo una data oggetto-specifica valida. «Non pubblicato» non significa «non operativo». Supportati tipi legacy e `ft_*` del catalogo, con ripiego statico leggibile.
- **Lettore:** gli ID delle regioni realmente mutate dal singolo evento prevalgono sulla prosa. Nessuna attribuzione dalla geografia del lotto, da un'anteprima o da un titolo duplicato. Eventi senza mutazione possono ancora avere un luogo testuale non ambiguo. Se un evento non è localizzabile, la camera resta dov'è e il contorno precedente si spegne. Nessun ricentro dal bollettino; archivio con comando esplicito, valido per più regioni dell'evento.
- **Nomi:** alias esatti, confermati dal codice paese; la mappa di selezione non mostra più il campo interno russo e il selettore ricerca anche le etichette italiane senza accenti. Esempi: `S. Sudan` → Sud Sudan, `Dem. Rep. Congo` → Repubblica Democratica del Congo. Nessuna riscrittura di nomi storici o identità degli scenari.
- **Persistenza:** `regionIds` opzionale nel JSON timeline/outbox; nessuna tabella/colonna aggiunta per questo campo. Indice per partita/data dopo la migrazione legacy di `date`, con test su un database temporaneo già popolato prima della migrazione.

## Verifica

- Frontend: 2.147 test in 237 file; build/TypeScript passati.
- Backend: 31 controlli mirati (schema legacy, regione del singolo evento, titoli identici, SSE e outbox, replay, timeline), `typecheck:tests` e build passati nella verifica finale. La suite completa di lavorazione ha avuto 4.143/4.144 pass: un timeout del test militare lungo, passato in isolamento; non è un via libera per un rilascio.
- Chrome: 23/23 nei due nuovi spec, con API simulate, a 390 e 1280 px. Prova WebGL Italia → Francia → pagina ambigua e ripiego SVG; nuovi marker, tocchi successivi, tastiera, ricaricamento e archivio. In due suite mappa preesistenti sono passati anche 15 controlli del contesto e 7 degli asset.
- Il confronto con `d983ea5` ha riprodotto 6 errori preesistenti in due spec adiacenti (5 visibilità delle schede Governo/mappa, 1 profilo del marker risorsa al refresh). Non modificati da questo intervento.
- Nessun test con provider reale: scenari e date dei browser sono fixture; i test backend usano SQLite temporaneo e il vero percorso di applicazione.
