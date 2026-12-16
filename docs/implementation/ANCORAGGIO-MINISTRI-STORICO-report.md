# Ancoraggio dei ministri alla realtà storica (16 dicembre 2026)

Base `4cde9b71`. Nessuna modifica a concept, cinque moduli, meccaniche o salvataggi.

## Cosa è cambiato

- **Scheda storica autorata** `backend-nest/data/presets/millennium_dawn/historical-sheet.json`: al 1º gennaio 2000, con provenienza dichiarata, per **Italia** e **Germania**. Contiene popolazione, economia (debito, crescita), moneta e appartenenze, istituzioni, reti (autostrade/ferrovie), porti e aeroporti reali, difesa (leva, basi, spesa), sanità (SSN 833/1978), scuola, colli di bottiglia, fonti. Non è generata dal modello.
- **Regola dei registri vuoti** (`HISTORICAL_GROUNDING_RULES`): un registro vuoto o non seminato significa «non modellato», mai «inesistente». Vietate le conclusioni di inesistenza, le proposte «da zero» e i blocchi «il registro è vuoto»; le proposte infrastrutturali partono dalla rete reale.
- **Cifre separate dai fatti**: gli indici del motore (prontezza %, tensione /100, criminalità /10, gettito in scala) vanno detti come indici interni; per popolazione, debito, crescita e spesa vale la scheda, con scostamento dichiarato («nella simulazione: X; nel 2000 reale: Y»).
- **Porti derivati esclusi**: le infrastrutture generate dalla capacità nazionale (`metadata.derivedFrom = national_capacity`, id `derived-*`) non vengono più presentate come impianti nominati nel contesto dei ministri. Se un fatto di infrastruttura è interamente derivato, il campo sparisce dal registro fattuale passato al ministro.
- **Contesto**: la scheda entra nel contesto ministeriale (chat e streaming, apertura e sedute) insieme alla baseline storica narrativa. Se lo scenario non ha scheda, il contesto lo dichiara e vieta di inventare.

## Verifica

- Nuovo test di coerenza storica (`backend-nest/tests/historical-coherence.test.ts`): sei domande sonda (infrastrutture, forze armate, sanità, scuola, economia per l'Italia; infrastrutture e difesa per la Germania). Verifica che i fatti chiave siano nel contesto (6.400 km di autostrade, 16.000 km FS, Genova/Trieste/Fiumicino/Malpensa, leva 10 mesi e legge 331/2000, basi di Pratica di Mare/Sigonella/Aviano, SSN 833/1978, ~57 milioni, debito ~109%, crescita ~3,5–4%, Germania ~82 milioni, Autobahn, Wehrpflicht, Francoforte, Amburgo) e che le frasi di inesistenza da registro vuoto siano riconosciute come errore. Le risposte corrette non ne contengono.
- Nuovo test della scheda e del filtro dei derivati (`historical-sheet.test.ts`).
- Backend: 358 file, 4363 test verdi; typecheck pulito. Frontend non toccato.

## Limiti dichiarati

- La scheda è autorata per **Italia e Germania**; le altre nazioni di Millennium Dawn ricevono un contesto che dichiara l'assenza e vieta di inventare fatti. Coprirle richiede fonti verificabili, non generazione automatica.
- Il controllo di coerenza è sul **contesto** e sulla regola, non su una generazione reale del modello: un test che dipendesse dal provider sarebbe instabile. La verifica con domande reali ai ministri resta un collaudo manuale.
- Il tetto di token del test JEV-W3 è passato da 5000 a 6000 perché la scheda aggiunge ~620 token di fatti; il prompt resta limitato e non contiene la cronologia.
- Nessun deployment in questa fase.
