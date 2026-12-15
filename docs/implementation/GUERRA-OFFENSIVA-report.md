# Guerra offensiva — dichiarazione, marcia al confine, fronte

## Problema
Un atto di guerra firmato non produceva una guerra: l'ostilità dipendeva da una
`relationshipChange` del modello, i reparti veri potevano muoversi solo dentro il
paese e le battaglie nascono solo da un fronte (ostilità + confine + reparti nel
teatro). Il risultato erano eserciti fermi e nessuna battaglia.

## Correzione
- `core/simulation/WarOrders.ts` (puro): `extractWarTargets` riconosce solo atti
  espliciti e incondizionati («Dichiariamo guerra a…», «Invadi…», «Offensiva
  contro…»); negazioni, condizioni e piani non sono guerra. `planOffensive`
  sceglie la provincia di confine più vicina per ogni reparto libero.
- `GameSession.executeWarOrders` (percorso ordinario e playback): relazione
  ostile nei due sensi persistita; i reparti marciano col trasferimento esistente
  (percorso amico, costi, tempi) e ricevono l'ordine «attacco»; il fronte nasce al
  contatto e battaglie/conquiste restano del motore dei fronti. Se l'atto nomina
  reparti, partono solo quelli. Ogni blocco è una nota italiana.
- Un esito narrativo «respinto» non annulla la dichiarazione firmata (atto
  sovrano); il prompt di simulazione lo dice al modello.
- Verifica di fattibilità: `warPlan` in anteprima; la plancia delle conseguenze
  mostra dichiarazione, reparti, fronte e blocchi prima della firma.
- Ministro della Guerra: può dissentire, ma la proposta d'atto resta eseguibile.

## Verifica
- `tests/war-orders.test.ts`, `tests/war-offensive-session.test.ts`: dichiarazione,
  marcia, arrivo, apertura del fronte, combattimento con perdite reali, assenza di
  confine, ordini negati, reparti nominati, anteprima senza scritture.
- Frontend `consequenceBoardWar.test.ts`.
- Suite: backend 4265, frontend 2221 (+1 skipped).
