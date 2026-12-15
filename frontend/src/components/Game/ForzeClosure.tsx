/**
 * World Story — P1 Forze: la scheda che chiude i conti (Task E2)
 * =============================================================
 * Sei blocchi di sola lettura, sopra la sala operativa:
 *
 *  - uomini: totale = terra + equipaggi + eventuale residuo dichiarato;
 *  - spesa: totale = reparti + marina + eventuale residuo;
 *  - prontezza: media osservabile dei reparti ≠ dottrina del motore;
 *  - conteggi: reparti, armate, scafi, flotte, impianti per tipo;
 *  - industria: linee libere e perché lo 0% non è un guasto;
 *  - marina: scafi in manutenzione ≠ linee di manutenzione.
 *
 * Nessun calcolo nuovo: `forzeReadout` legge `objects.reconciliation` del
 * motore. Se il payload non la contiene, il componente non rende nulla.
 */
import { useState, type ReactNode } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { OperatingPicturePayload } from '../../services/api';
import { forzeReadout, type ReadoutLine } from './forzeReconciliation';

const tone = (value: string) => `tone-${value}`;

function LineList({ lines }: { lines: ReadoutLine[] }) {
  if (lines.length === 0) return null;
  return (
    <dl className="obj-facts">
      {lines.map(line => (
        <div key={line.label} className={tone(line.tone)}>
          <dt>{line.label}</dt>
          <dd>
            {line.value}
            {line.note && <small className="obj-note">{line.note}</small>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ClosureCard({ title, headline, lines, children, mobile, open, onToggle }: {
  title: string;
  headline: string;
  lines: ReadoutLine[];
  children?: ReactNode;
  mobile?: boolean;
  open?: boolean;
  onToggle?: (nextOpen: boolean) => void;
}) {
  if (mobile) {
    return (
      <details
        className="forze-closure-card forze-accordion"
        open={open}
        onToggle={event => onToggle?.(event.currentTarget.open)}
      >
        <summary>{title}</summary>
        <div className="forze-accordion-body">
          <p className="forze-closure-headline">{headline}</p>
          <LineList lines={lines} />
          {children}
        </div>
      </details>
    );
  }
  return (
    <article className="forze-closure-card">
      <h4>{title}</h4>
      <p className="forze-closure-headline">{headline}</p>
      <LineList lines={lines} />
      {children}
    </article>
  );
}

export function ForzeClosure({ picture }: { picture?: OperatingPicturePayload | null }) {
  const readout = forzeReadout(picture);
  const mobile = useIsMobile();
  const [openCard, setOpenCard] = useState<string | null>(null);
  if (!readout) return null;
  const accordion = (id: string) => mobile ? {
    mobile: true,
    open: openCard === id,
    onToggle: (nextOpen: boolean) => {
      if (nextOpen) setOpenCard(id);
      else setOpenCard(previous => (previous === id ? null : previous));
    },
  } : {};
  return (
    <section className="forze-closure" aria-label="Riconciliazione delle forze">
      <header className="forze-closure-header">
        <h3>I conti delle forze, chiusi</h3>
        <p>
          Gli stessi oggetti della sala operativa, letti dal lato dei totali: quello che il
          motore attribuisce, quello che resta non attribuito e le misure che sembrano
          diverse senza essere un errore.
        </p>
      </header>

      <div className="forze-closure-grid">
        <ClosureCard {...accordion('personnel')} title={readout.personnel.title} headline={readout.personnel.headline} lines={readout.personnel.lines}>
          {readout.personnel.legacy && (
            <p className="forze-closure-note">
              Partita legacy: il motore non tiene uno stock separato di equipaggi navali.
              La vista non li aggiunge e non li inventa.
            </p>
          )}
        </ClosureCard>

        <ClosureCard {...accordion('spend')} title={readout.spend.title} headline={readout.spend.headline} lines={readout.spend.lines} />

        <ClosureCard {...accordion('readiness')} title={readout.readiness.title} headline={readout.readiness.headline} lines={readout.readiness.lines}>
          <p className="forze-closure-note">
            La prontezza osservabile pesa ogni reparto per i suoi uomini; la dottrina è la
            misura complessiva del motore. Due domande, due numeri.
          </p>
        </ClosureCard>

        <ClosureCard {...accordion('counts')} title={readout.counts.title} headline={readout.counts.headline} lines={readout.counts.lines} />

        <ClosureCard {...accordion('industry')} title={readout.industry.title} headline={readout.industry.headline} lines={readout.industry.lines}>
          <p className="forze-closure-note">{readout.industry.explanation}</p>
        </ClosureCard>

        <ClosureCard {...accordion('naval')} title={readout.naval.title} headline={readout.naval.headline} lines={readout.naval.lines}>
          <p className="forze-closure-note">
            Una linea di manutenzione è domanda di capacità del cantiere, non uno scafo: i due numeri
            restano separati anche quando il quadro ne pubblica uno solo.
          </p>
        </ClosureCard>
      </div>

      {readout.notes.length > 0 && (
        <details className="obj-why">
          <summary>Note di lettura del motore</summary>
          <ul className="obj-conventions">
            {readout.notes.map(note => <li key={note}>{note}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}

export default ForzeClosure;
