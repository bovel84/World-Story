import React, { useState } from 'react';
import {
  addDaysIso,
  addMonthsIso,
  daysBetweenIso,
  formatItalianDate,
} from './simulationCalendar';

const PRESETS = [
  { label: '1 settimana', days: 7 },
  { label: '1 mese', months: 1 },
  { label: '3 mesi', months: 3 },
  { label: '6 mesi', months: 6 },
  { label: '12 mesi', months: 12 },
] as const;

interface TimeDeskProps {
  dateISO: string;
  loading: boolean;
  pendingOrdersCount: number;
  /** LW03 — gli ordini registrati, mostrati come «piano» prima del salto. */
  pendingOrders?: Array<{ id: string; text: string }>;
  /** LW04 — presenza del consiglio al momento della decisione. */
  council?: { tone: string; headline: string; detail: string } | null;
  ongoingProcesses?: Array<{
    id: string;
    title: string;
    summary: string;
    started_date: string;
    expected_date?: string | null;
  }>;
  activePlayback?: boolean;
  onTimeSkip: (days: number) => void;
  onClose: () => void;
}

/**
 * G4-A — Superficie operativa dedicata al tempo.
 * La cronaca rimane fuori da questa vista: qui si dichiara solo la destinazione
 * e si rende esplicito che cosa sarà preso in carico dal salto.
 */
export function TimeDesk({
  dateISO,
  loading,
  pendingOrdersCount,
  pendingOrders = [],
  council = null,
  ongoingProcesses = [],
  activePlayback = false,
  onTimeSkip,
  onClose,
}: TimeDeskProps) {
  const [customDate, setCustomDate] = useState('');
  const locked = loading || activePlayback;
  const customDays = customDate ? daysBetweenIso(dateISO, customDate) : null;
  const customValid = customDays !== null && customDays > 0 && customDays <= 36_500;

  const beginSkip = (days: number) => {
    if (locked) return;
    onTimeSkip(days);
  };

  return (
    <section className="time-desk-content" aria-labelledby="time-desk-title">
      <header className="time-desk-heading">
        <div>
          <p className="time-desk-kicker">Tempo fermo</p>
          <h2 id="time-desk-title">Avanza il tempo</h2>
          <p>Adesso: <strong>{formatItalianDate(dateISO) || dateISO}</strong></p>
        </div>
        <button type="button" className="time-desk-close" onClick={onClose} aria-label="Chiudi avanza il tempo">×</button>
      </header>

      {activePlayback ? (
        <div className="time-desk-checkpoint" role="status">
          <span aria-hidden="true">●</span>
          Un checkpoint attende la tua decisione. Continua o intervieni prima di avviare un nuovo salto.
        </div>
      ) : (
        <>
          {council && (
            <p className={`time-desk-council tone-${council.tone}`} title={council.detail}>
              <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 9l9-5 9 5H3zM5 9v8M9 9v8M15 9v8M19 9v8M3 20h18M5 17h14"/></svg> {council.headline}
            </p>
          )}

          <section className="time-desk-context" aria-label="Elementi che saranno presi in carico">
            <div className="time-desk-context-item">
              <span>Ordini pronti</span>
              <strong>{pendingOrdersCount}</strong>
              <small>{pendingOrdersCount === 1 ? 'sarà eseguito al salto' : 'saranno eseguiti al salto'}</small>
            </div>
            <div className="time-desk-context-item">
              <span>Processi in corso</span>
              <strong>{ongoingProcesses.length}</strong>
              <small>potrebbero maturare nel periodo</small>
            </div>
          </section>

          {pendingOrders.length > 0 && (
            <section className="time-desk-plan" aria-label="Piano in esecuzione al salto">
              <h3>Piano</h3>
              <ul>
                {pendingOrders.map((order, index) => (
                  <li key={order.id}>
                    <span className="time-desk-plan-index" aria-hidden="true">{index + 1}</span>
                    <span>{order.text}</span>
                  </li>
                ))}
              </ul>
              <p className="time-desk-plan-note">Gli ordini sono già registrati: il salto li prende in carico, non li riscrive.</p>
            </section>
          )}

          {ongoingProcesses.length > 0 && (
            <section className="time-desk-process-list" aria-label="Processi che potrebbero maturare">
              <h3>Processi in corso</h3>
              <ul>
                {ongoingProcesses.slice(0, 3).map((process) => (
                  <li key={process.id}>
                    <strong>{process.title}</strong>
                    <span>{process.summary}</span>
                    {process.expected_date && <small>Stimato: {formatItalianDate(process.expected_date)}</small>}
                  </li>
                ))}
              </ul>
              {ongoingProcesses.length > 3 && <p>+{ongoingProcesses.length - 3} altri processi</p>}
            </section>
          )}

          <div className="time-desk-rule"><span>scegli una destinazione</span></div>
          <button type="button" className="time-desk-next" onClick={() => beginSkip(0)} disabled={locked}>
            {pendingOrders.length > 0 ? 'Esegui piano e avanza' : 'Vai al prossimo evento importante'}
          </button>

          <div className="time-desk-presets" aria-label="Destinazioni rapide">
            {PRESETS.map((preset) => {
              // Stessa destinazione per l'etichetta e per il payload: nessun
              // passaggio da Date locale / toISOString.
              const target = 'months' in preset ? addMonthsIso(dateISO, preset.months) : addDaysIso(dateISO, preset.days);
              const days = target ? daysBetweenIso(dateISO, target) : null;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => days !== null && days > 0 && beginSkip(days)}
                  disabled={locked || days === null || days <= 0}
                >
                  <strong>{formatItalianDate(target) || '—'}</strong>
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>

          <div className="time-desk-custom">
            <label htmlFor="time-desk-date">Oppure scegli una data</label>
            <div>
              <input
                id="time-desk-date"
                type="date"
                min={dateISO}
                value={customDate}
                disabled={locked}
                onChange={(event) => setCustomDate(event.target.value)}
              />
              <button type="button" onClick={() => customDays !== null && beginSkip(customDays)} disabled={locked || !customValid}>Avanza</button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export default TimeDesk;