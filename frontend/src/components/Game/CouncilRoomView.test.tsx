import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CouncilRoomView } from './CouncilRoomView';
import { createCouncilRoom } from './councilRoom';

function room() {
  return {
    ...createCouncilRoom({ id: 'council-1', scopeKey: 'turn-1', initiatorMinister: 'tesoro' }),
    topic: 'La cassa regge?',
    participants: ['tesoro' as const],
  };
}

function view(props: Partial<Parameters<typeof CouncilRoomView>[0]> = {}) {
  return renderToStaticMarkup(
    <CouncilRoomView
      room={room()}
      evidenceIndex={{}}
      onFocusEvidence={() => {}}
      nationalName="Italia"
      isMobile={false}
      busy={true}
      speaking="tesoro"
      streamText=""
      input=""
      target="council"
      onInput={() => {}}
      onTarget={() => {}}
      onSend={() => {}}
      onInterrupt={() => {}}
      onConvene={() => {}}
      onBack={() => {}}
      onClose={() => {}}
      onConclude={() => {}}
      onSheetChange={() => {}}
      board={null}
      draftPrepared={false}
      {...props}
    />
  );
}

describe('CouncilRoomView — attesa del ministro senza prosa', () => {
  it('mostra il tempo trascorso mentre il ministro prepara il primo intervento', () => {
    const html = view();
    expect(html).toContain('Il ministro sta preparando il suo intervento');
    expect(html).toContain('Tempo trascorso: 0 s');
  });

  it('non duplica il tempo trascorso quando la prosa è già arrivata', () => {
    const html = view({ streamText: 'La cassa regge, ma il margine è ridotto.' });
    expect(html).toContain('La cassa regge, ma il margine è ridotto.');
    expect(html).not.toContain('Tempo trascorso:');
  });
});

describe('CouncilRoomView — una risposta è una voce', () => {
  it('la regione accessibile annuncia chi ha concluso, senza ripetere la prosa', () => {
    const prose = 'Titolo: Rimborso. Effetto atteso: debito lordo a 1.248,14 mld.';
    const withReply = { ...room(), messages: [{ id: 'm1', role: 'assistant' as const, kind: 'speech' as const, seat: 'tesoro' as const, content: prose }] };
    const html = view({ room: withReply, busy: false, speaking: null });
    expect(html.split('Effetto atteso: debito lordo').length - 1).toBe(1);
    expect(html).toContain('Intervento 1 concluso: Ministro del Tesoro.');
  });
});
