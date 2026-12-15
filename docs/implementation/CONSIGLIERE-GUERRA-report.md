# Consigliere di guerra — la chat esegue il motore

Base: `0114b6b` (Forze, 15 dicembre 2026). Questo intervento non cambia il
concetto, gli scenari né i cinque moduli.

## Che cosa non funzionava (riprodotto sul codice)
1. Gli ordini al ministro della Guerra erano **prosa**: firmati e avanzati non
   toccavano reparti, riserva o deposito.
2. La richiesta di stato non pubblicava riserva, massimo richiamabile, deposito
   e posizioni, e generava una proposta di spesa generica.
3. Una divisione impossibile (50.000 uomini con 45.000 di riserva, 10 carri con
   2 in deposito) non avvisava e produceva delta zero.
4. «Richiama 100.000» produceva un atto da 20,75 mld / 90 giorni senza toccare la
   riserva, mentre la cronaca diceva che il richiamo era avvenuto.
5. Fondare due brigate lasciava entrambe e aggiungeva un reparto fantasma.
6. Spostare un reparto e assegnare 100 fucili non aveva effetto.

## Che cosa fa ora il motore
- **Domanda di stato** (`ministerForceStateReply`): uomini (terra, marina, aria),
  riserva disponibile, bacino, tetto di richiamo e teste residue, reparti con
  provincia e stato, deposito e assegnato per tipo. Nessun blocco `decision`:
  chiedere non è ordinare, quindi nessuna proposta in Tavola.
- **Ordine in chat** (`previewForceIntent`): il testo del Presidente diventa
  operazioni risolte su id reali. L'anteprima mostra PRIMA → DOPO; se un limite
  reale è superato il rifiuto è in italiano e include la **correzione**
  calcolata (uomini e pezzi disponibili). La risposta porta l'ordine corretto in
  un blocco `decision`, quindi la Tavola prepara un atto firmabile.
- **Firma** (`applySignedForceOrders`): l'atto che contiene un ordine di forza
  viene eseguito **prima** del run narrativo, con le stesse primitive della UI,
  e non riceve il costo generico. Ogni passo produce una ricevuta; un blocco
  parziale è dichiarato, mai silenzioso.
- **Richiamo** (`recallReserves`): riserva addestrata ↑, bacino non addestrato ↓,
  tetto e bacino rispettati. Costo = un mese di spesa di difesa per uomo in armi,
  calcolato su `defenceBurdenPct` e PIL del paese; nessun prezzo inventato,
  nessun reparto nuovo.
- **Organizzazione**: crea/fondi/dividi/sciogli usano `planOrganization`; i
  totali nazionali restano la somma delle parti, i reparti svuotati non lasciano
  righe fantasma. «Dividila in due» ricorda l'ultimo reparto toccato.
- **Movimento e pezzi**: lo spostamento è un ordine di marcia (destinazione
  registrata, arrivo col tempo); i pezzi richiesti nello stesso messaggio
  vengono assegnati dal deposito **prima** della partenza.

## Verifica
- Backend: 353 file, **4303 test** verdi; `typecheck` e `typecheck:tests` puliti.
- Frontend: 247 file, **2230 test** verdi (1 skipped); `tsc` pulito.
- Nuovi test: `force-commands.test.ts` (11), `force-chat-session.test.ts` (10).
- Snapshot inventario endpoint rigenerato (nuova rotta di conferma).

## Limiti dichiarati
- Il richiamo è **immediato**: non c'è ancora un addestramento scaglionato nel
  tempo, quindi non esiste una data di completamento separata.
- Aeronautica (stormi con equipaggi) e marina restano oggetti esistenti: la chat
  non crea stormi o flotte.
- La conferma è la **firma dell'atto** sulla Tavola (come ogni delibera), non un
  pulsante separato dentro la bolla di chat.
- L'interpretazione dell'ordine è deterministica (stessi verbi e numeri del
  Presidente): il modello linguistico non sceglie le quantità, così non può
  inventarle.
