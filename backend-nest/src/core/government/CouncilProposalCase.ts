/**
 * Task 2 — Il primo caso supportato del registro: preparazione del Tesoro.
 *
 * Il server genera i sei campi; il client non scrive fatti, costi o effetti.
 * Questo caso è deliberatamente una **preparazione**, non una vendita di
 * beni né una manovra di debito:
 *
 *  - usa solo i numeri già misurati nella proiezione calda (`debtRatioPct`,
 *    saldo mensile) e non ricalcola nulla;
 *  - `cost` ed `expectedEffect` restano `null`: senza un catalogo o una stima
 *    verificata non esiste un numero onesto da scrivere;
 *  - la chiave d'intento è stabile e semantica, non deriva dal titolo né dal
 *    testo del client;
 *  - se debito o saldo mensile non sono misurati, non si inventa una scheda.
 *
 * Modulo **puro**: nessun database, nessun provider, nessun effetto.
 */
import type { CouncilProposalContent } from './CouncilProposal';
import type { CouncilProposalFacts } from './CouncilProposalView';
import { formatGovernmentNumber } from './GovernmentNumberFormat';

/** La chiave semantica del caso; il repository la normalizza, non la tronca. */
export const TESORO_PREPARATION_INTENT_KEY = 'tesoro:preparazione-rientro:debito';

export type CouncilProposalCaseDraft =
  | {
      readonly ok: true;
      readonly intentKey: string;
      readonly content: CouncilProposalContent;
    }
  | {
      readonly ok: false;
      /** I fatti necessari non sono misurati: nessuna proposta. */
      readonly reason: 'facts_unavailable';
    };

/**
 * Prepara la scheda del Tesoro dai soli fatti correnti. Debito e saldo mensile
 * devono essere misure finite; la cassa non è obbligatoria perché la scheda non
 * promette una spesa, ma resta disponibile nel contesto per la UI.
 */
export function buildTesoroPreparationProposal(
  facts: CouncilProposalFacts,
): CouncilProposalCaseDraft {
  const debtRatioPct = facts.debtRatioPct;
  const balance = facts.monthlyBalanceUsdBillions;
  if (
    typeof debtRatioPct !== 'number' || !Number.isFinite(debtRatioPct)
    || typeof balance !== 'number' || !Number.isFinite(balance)
  ) {
    return { ok: false, reason: 'facts_unavailable' };
  }

  const debt = formatGovernmentNumber(debtRatioPct, 'percent');
  const monthly = formatGovernmentNumber(balance, 'money');

  return {
    ok: true,
    intentKey: TESORO_PREPARATION_INTENT_KEY,
    content: {
      title: 'Preparare un piano di rientro del debito',
      problem:
        `Il debito pubblico è al ${debt}% del PIL e il saldo mensile è ${monthly} miliardi di dollari: `
        + 'il Tesoro deve dire come intende rientrare senza vendere beni pubblici.',
      action:
        'Chiedere al Tesoro di preparare un piano di rientro del debito: elencare leve, tempi e '
        + 'vincoli di cassa senza vendere beni pubblici né impegnare nuove spese.',
      // Non misurati: la scheda lo dice restando `null`, mai zero o una stima.
      cost: null,
      expectedEffect: null,
      risk:
        'La preparazione non riduce il debito: senza una misura successiva approvata e coperta, '
        + 'i conti restano quelli misurati.',
    },
  };
}
