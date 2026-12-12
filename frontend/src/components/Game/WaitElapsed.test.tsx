import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WaitElapsed } from './WaitElapsed';

afterEach(() => {
  vi.useRealTimers();
});

describe('WaitElapsed — tempo trascorso, non una percentuale', () => {
  it('parte da zero e si presenta come timer senza annunci per ogni tick', () => {
    const html = renderToStaticMarkup(<WaitElapsed operationKey="council:tesoro" />);

    expect(html).toContain('Tempo trascorso: 0 s');
    expect(html).toMatch(/role="timer"/);
    expect(html).toContain('aria-live="off"');
    // Nessun traguardo o percentuale simulati.
    expect(html).not.toContain('%');
    expect(html).not.toMatch(/quasi|manca poco|ultimi ritocchi/i);
  });

  it('accetta una classe per il posizionamento nel contenitore esistente', () => {
    const html = renderToStaticMarkup(<WaitElapsed className="chat-elapsed" />);
    expect(html).toContain('wait-elapsed chat-elapsed');
  });

  it('riprende dall’istante reale dell’operazione, non dall’ultimo montaggio', () => {
    // Orologio deterministico: il componente deve mostrare 3 s reali anche se
    // viene montato adesso, perché l’operazione era già iniziata.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(20_000));
    const html = renderToStaticMarkup(<WaitElapsed operationKey="transiti:send" startedAt={16_500} />);

    expect(html).toContain('Tempo trascorso: 3 s');
  });
});
