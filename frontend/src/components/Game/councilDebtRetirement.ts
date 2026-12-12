/**
 * Task D2 — i confini puri della misura del Tesoro nella UI.
 *
 * Perché esiste: la scheda deve chiedere la misura **solo** quando il server ha
 * pubblicato un preventivo finito, e la modifica di una bozza approvata deve
 * accettare un importo al centesimo, anche con la virgola della tastiera del
 * telefono. Queste regole non sono cosmetiche: qui non si compone mai un numero
 * che il server non ha misurato.
 */
import type {
  CouncilProposalExecution,
  CouncilProposalMeasure,
  CouncilProposalView,
} from '../../services/api';

/** La chiave normalizzata conservata dal journal. */
const RETIREMENT_INTENT = 'tesoro rimborso nominale';

function normalizedIntent(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** La proposta è il rimborso tipizzato, non la preparazione storica. */
export function isDebtRetirementProposal(intentKey: string | null | undefined): boolean {
  if (typeof intentKey !== 'string' || !intentKey.trim()) return false;
  return normalizedIntent(intentKey) === RETIREMENT_INTENT;
}

function centsOf(value: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  return cents / 100 === value ? cents : null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Il preventivo è utilizzabile solo se è tipizzato, positivo, al centesimo e
 * con tutti i numeri/date che la scheda mostra. Un campo assente (`undefined`)
 * è un server vecchio, non un preventivo da interpretare.
 */
export function measuredQuote(
  measure: CouncilProposalMeasure | null | undefined,
): CouncilProposalMeasure | null {
  if (!measure || measure.kind !== 'debt_retirement') return null;
  const amountCents = centsOf(measure.amountMld);
  const maxCents = centsOf(measure.maxAmountMld);
  if (amountCents === null || amountCents < 1) return null;
  if (maxCents === null || maxCents < 1) return null;
  if (!finite(measure.cashBeforeMld) || !finite(measure.cashAfterMld)) return null;
  if (!finite(measure.grossDebtBeforeMld) || !finite(measure.grossDebtAfterMld)) return null;
  if (!finite(measure.netDebtBeforeMld) || !finite(measure.netDebtAfterMld)) return null;
  if (!finite(measure.annualSavingMld)) return null;
  if (typeof measure.earliestDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(measure.earliestDate)) return null;
  if (typeof measure.explanation !== 'string' || !measure.explanation.trim()) return null;
  return measure;
}

/**
 * Il criterio del SOLO tetto, se il server lo pubblica. Campo additivo e
 * facoltativo: un preventivo precedente non lo ha e il blocco non compare.
 * Non si ricalcola nulla: il testo è del server, non della UI.
 */
export function measuredMaxExplanation(
  measure: CouncilProposalMeasure | null | undefined,
): string | null {
  const quote = measuredQuote(measure);
  const text = quote?.maxExplanation;
  return typeof text === 'string' && text.trim() ? text.trim() : null;
}

/**
 * L'importo digitato, al centesimo. Accetta `0,50` (virgola mobile) e `0.50`,
 * ma non arrotonda un terzo decimale e non trasforma testo in zero.
 */
export function parseAmountInput(raw: string): number | null {
  const cleaned = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(cleaned)) return null;
  const value = Number(cleaned.replace(',', '.'));
  const cents = centsOf(value);
  if (cents === null || cents < 1) return null;
  return value;
}

/** La forma dell'input: virgola, due cifre, nessuna dipendenza da ICU. */
export function amountInput(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  return value.toFixed(2).replace('.', ',');
}

/** Il tetto è quello corrente del server, confrontato al centesimo esatto. */
export function quoteAllowsAmount(
  amountMld: number | null | undefined,
  measure: CouncilProposalMeasure | null | undefined,
): boolean {
  if (typeof amountMld !== 'number') return false;
  const amountCents = centsOf(amountMld);
  const quote = measuredQuote(measure);
  if (amountCents === null || !quote) return false;
  const maxCents = centsOf(quote.maxAmountMld);
  if (maxCents === null) return false;
  return amountCents >= 1 && amountCents <= maxCents;
}

/** L'importo conservato nel testo canonico già firmato/approvato. */
export function proposalAmountMld(action: string | null | undefined): number | null {
  if (typeof action !== 'string') return null;
  const match = /^Il Tesoro rimborsa (\d{1,3}),(\d{2}) miliardi di dollari di titoli di Stato al valore\s+nominale, prelevandoli dalla cassa disponibile: nessun nuovo titolo, nessuno scoperto\.$/.exec(action);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number(match[2]);
  return cents >= 1 ? cents / 100 : null;
}

/**
 * L'importo che la scheda mostra per una proposta. La prova tipizzata D1 è la
 * prima fonte (importo registrato), poi il testo canonico. **Mai** il tetto del
 * preventivo corrente: una scheda vecchia senza importo resta senza importo.
 */
export function displayedProposalAmountMld(
  proposal: Pick<CouncilProposalView, 'content' | 'execution'> | null | undefined,
): number | null {
  const executionAmount = proposal?.execution?.amountMld;
  if (typeof executionAmount === 'number'
    && finite(executionAmount)
    && centsOf(executionAmount) !== null
    && executionAmount >= 0.01) {
    return executionAmount;
  }
  return proposalAmountMld(proposal?.content.action);
}

/**
 * Vero solo se il testo digitato è un centesimo valido diverso dal valore
 * mostrato. Un testo non valido non è una modifica: è un errore da correggere.
 */
export function amountChanged(raw: string, currentMld: number | null | undefined): boolean {
  const parsed = parseAmountInput(raw);
  if (parsed === null) return false;
  if (typeof currentMld !== 'number' || !finite(currentMld)) return true;
  return Math.round(parsed * 100) !== Math.round(currentMld * 100);
}

/**
 * La spiegazione del «Perché?» è della PROPOSTA, non del preventivo massimo
 * corrente. Dopo una modifica il vecchio preventivo descriverebbe altri saldi:
 * qui si dice solo il meccanismo, condizionato alla cassa, e si rimanda alla
 * ricevuta per i numeri esatti. Una proposta storica non è un rimborso e non
 * riceve questo blocco.
 */
export function proposalReasoning(
  proposal: Pick<CouncilProposalView, 'intentKey' | 'content' | 'execution'> | null | undefined,
  amountMld?: number | null,
): string | null {
  if (!proposal || !isDebtRetirementProposal(proposal.intentKey)) return null;
  const amount = amountMld ?? displayedProposalAmountMld(proposal);
  if (amount === null || !finite(amount)) {
    return 'La proposta non pubblica un importo al centesimo: non ricostruiamo saldi o cifre dalla misura corrente. '
      + 'Costo ed effetto restano quelli dichiarati nella scheda.';
  }
  const amountText = amountInput(amount);
  return `Il rimborso di ${amountText} mld è finanziato solo se la cassa disponibile lo copre. `
    + `Se la prima chiusura utile lo applica, cassa e debito lordo scendono dello stesso importo (${amountText} mld) `
    + 'e il debito netto resta invariato. Costo ed effetto qui sopra sono ciò che la proposta dichiara, non saldi già misurati: '
    + 'i numeri esatti saranno quelli della ricevuta.';
}

/** La prova dell'atto leggibile per `actionId`, oppure `null`. */
export function executionForAction(
  executions: readonly CouncilProposalExecution[] | null | undefined,
  actionId: string | null | undefined,
): CouncilProposalExecution | null {
  if (!actionId || !executions?.length) return null;
  return executions.find(execution => execution.actionId === actionId) ?? null;
}

/** Parole per la spiegazione: il server la limita a ottanta. */
export function wordCount(text: string): number {
  return String(text ?? '').trim().split(/\s+/).filter(Boolean).length;
}
