# Consigliere di guerra — dalla chat al motore (P0)

Data: 15 dicembre 2026 · base `0114b6b`

## Obiettivo
Il ministro della Guerra in chat deve fare ciò che fa «Organizza forze»: leggere
lo stato reale, validare un ordine su riserva/bacino/deposito/province, mostrare
PRIMA → DOPO, e applicarlo solo dopo la firma. Nessun atto narrativo generico,
nessun costo riciclato (47,42 mld / 120 giorni), nessun numero inventato.

## Passi
1. **Parser deterministico** (`core/simulation/ForceCommands.ts`): domanda di
   stato vs ordine; crea, concentra, fondi, dividi, sciogli, sposta, produci/
   importa, rinforza, richiama; numeri italiani; pezzi e luoghi.
2. **Anteprima di motore** (`MilitaryService.previewForceIntent`): piani puri
   (`planOrganization`) su reparti/riserva/deposito reali; correzione calcolata
   sui limiti (uomini, pezzi); recall con costo derivato dai conti del paese.
3. **Esecuzione** (`MilitaryService.executeForceOperations` + `recallReserves`):
   stesse operazioni della UI, una ricevuta per passo, blocco esplicito.
4. **Chat** (`GameSession.getMinisterReply` / rotta stream): la sedia `guerra`
   risponde con i numeri del motore, senza direttive di spesa; l'ordine viaggia
   come blocco `decision` e diventa la bozza firmabile della Tavola.
5. **Atto firmato** (`GameSession.applySignedForceOrders`): un testo d'atto che
   è un ordine di forza viene eseguito prima del run narrativo e non riceve il
   costo generico; i blocchi restano nel registro in italiano.
6. Test: parser (11), sessione/chat/atto firmato (10), suite intere.

## Fuori perimetro dichiarato
- Addestramento scaglionato nel tempo (il richiamo è immediato, costo di un mese
  di difesa per uomo in armi, nessun reparto nuovo).
- Stormi aeronautici con equipaggi e flotte create dalla chat.
- Conferma con pulsante dedicato nella chat: la conferma è la firma dell'atto,
  come per ogni altra delibera del Consiglio.
