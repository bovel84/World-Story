import { describe, expect, it } from 'vitest';
import type { ChatSummaryData } from '../../services/api';
import {
  findActiveBilateralChat, pickDiplomaticTargetIds, isNewDiplomaticMessagePersisted, diplomaticSendFailure,
  isPendingUnknownSameThread, pendingUnknownFor, reconcileUnknownSend, reconciledDraft, type PendingUnknownSend,
} from './diplomaticChatNavigation';

const chat = (id: string, others: string[], archived = false): ChatSummaryData => ({
  id, polityId: others[0] || 'RWA', polityName: others[0] || 'RWA',
  polityColor: '#fff', archived, unread: 0,
  participants: [
    { id: 'UGA', name: 'Uganda', color: '#111', role: 'player' },
    ...others.map(id => ({ id, name: id, color: '#999', role: 'polity' as const })),
  ],
} as ChatSummaryData);

describe('DIPLOMACY — reuse the right live bilateral conversation', () => {
  it('resumes a live negotiation by polity ID and never mixes similarly named provinces', () => {
    const rows = [chat('kigali', ['RWA']), chat('congo', ['COD'])];
    expect(findActiveBilateralChat(rows, 'UGA', 'COD')?.id).toBe('congo');
    expect(findActiveBilateralChat(rows, 'UGA', 'RWA')?.id).toBe('kigali');
  });
  it('never opens an archived thread or an unrelated group discussion', () => {
    const rows = [chat('old', ['RWA'], true), chat('group', ['RWA', 'COD'])];
    expect(findActiveBilateralChat(rows, 'UGA', 'RWA')).toBeUndefined();
  });
  it('does not select conversations with a different player or the player themself', () => {
    const wrong = { ...chat('wrong', ['RWA']),
      participants: [{ id: 'FRA', role: 'player' as const, name: 'Francia', color: '#111' },
        { id: 'RWA', role: 'polity' as const, name: 'Rwanda', color: '#fff' }] };
    expect(findActiveBilateralChat([wrong], 'UGA', 'RWA')).toBeUndefined();
    expect(findActiveBilateralChat([chat('a', ['UGA'])], 'UGA', 'UGA')).toBeUndefined();
  });
});
describe('DIPLOMACY — canonical targets for new chats', () => {
  it('sends polity IDs, never province or display names', () => {
    const targets = [
      { id: 'RWA', name: 'Kigali' },
      { id: 'COD', name: 'Kigali' },
      { id: 'KEN', name: 'Kenya' },
    ];
    expect(pickDiplomaticTargetIds(targets, new Set(['COD', 'KEN']))).toEqual(['COD', 'KEN']);
    expect(pickDiplomaticTargetIds(targets, new Set<string>())).toEqual([]);
  });
});

describe('DIPLOMACY — persisted messages after failed LLM reply', () => {
  it('recognizes a newly saved diplomatic note and avoids sending it twice', () => {
    const before = new Set(['old']);
    const messages = [
      { id: 'old', role: 'player' as const, content: 'Ripetiamo la richiesta' },
      { id: 'new', role: 'player' as const, content: 'Ripetiamo la richiesta' },
    ];
    expect(isNewDiplomaticMessagePersisted(before, messages, 'Ripetiamo la richiesta')).toBe(true);
    expect(isNewDiplomaticMessagePersisted(new Set(['old', 'new']), messages, 'Ripetiamo la richiesta')).toBe(false);
    expect(isNewDiplomaticMessagePersisted(before, [{ id: 'npc', role: 'polity', content: 'Ripetiamo la richiesta' }], 'Ripetiamo la richiesta')).toBe(false);
  });
});

describe('P0.1a — esito di un invio fallito, senza dettagli del provider', () => {
  it('distingue una nota già registrata da una bozza mai inviata', () => {
    expect(diplomaticSendFailure('persisted').retry).toBe('continue');
    expect(diplomaticSendFailure('draft').retry).toBe('resend');
    expect(diplomaticSendFailure('unknown').retry).toBe('reconcile');
    expect(diplomaticSendFailure('persisted').notice).toMatch(/nota è stata registrata/i);
    expect(diplomaticSendFailure('draft').notice).toMatch(/non inviato/i);
  });

  it('mostra solo italiano semplice: nessun corpo del provider, JSON o stack', () => {
    for (const kind of ['persisted', 'draft', 'unknown'] as const) {
      const failure = diplomaticSendFailure(kind);
      expect(failure.retryLabel).toBe('Riprova');
      expect(failure.notice).not.toMatch(/\bLLM\b|provider|stack|sk-|\{|\}|\bat\s+\w+\(/i);
    }
  });
});

describe('P0.1a — retry del dialogo automatico senza corpo del provider', () => {
  it('propone di proseguire il dialogo, mai di rinviare una nota', () => {
    const failure = diplomaticSendFailure('auto');
    expect(failure.retry).toBe('auto');
    expect(failure.retryLabel).toBe('Riprova');
    expect(failure.notice).toMatch(/nazioni/i);
    expect(failure.notice).not.toMatch(/nota è stata registrata/i);
    expect(failure.notice).not.toMatch(/\bLLM\b|provider|stack|sk-|\{|\}/i);
  });
});

describe('P0.1a — riconciliazione di un esito ignoto', () => {
  const pending: PendingUnknownSend = {
    chatId: 'c1', text: 'Riapriamo i transiti.', previousIds: ['old'],
    gameId: 'game-1',
  };
  const playerRow = (id: string, content: string) => ({ id, role: 'player' as const, content });
  const polityRow = (id: string, content: string) => ({ id, role: 'polity' as const, content });

  it('riconosce la nota consegnata e non cancella un testo digitato in autonomia', () => {
    const messages = [playerRow('old', 'Vecchia nota.'), playerRow('new', 'Riapriamo i transiti.'),
      polityRow('r1', 'Accettiamo i controlli congiunti.')];
    expect(reconcileUnknownSend(pending, messages)).toEqual({ delivered: true, replyArrived: true });
    expect(reconciledDraft('delivered', 'Riapriamo i transiti.', pending.text)).toBe('');
    expect(reconciledDraft('delivered', 'Testo nuovo e diverso.', pending.text)).toBe('Testo nuovo e diverso.');
  });

  it('ripristina la stessa nota solo quando è confermata non inviata', () => {
    const messages = [playerRow('old', 'Vecchia nota.')];
    expect(reconcileUnknownSend(pending, messages)).toEqual({ delivered: false, replyArrived: false });
    expect(reconciledDraft('unsent', '', pending.text)).toBe('Riapriamo i transiti.');
    expect(reconciledDraft('unsent', 'Riapriamo i transiti.', pending.text)).toBe('Riapriamo i transiti.');
    expect(reconciledDraft('unsent', 'Altro testo già digitato.', pending.text)).toBe('Altro testo già digitato.');
  });

  it('riconosce una replica arrivata senza la nota nuova', () => {
    const messages = [playerRow('old', 'Vecchia nota.'), polityRow('r1', 'Accettiamo.')];
    expect(reconcileUnknownSend(pending, messages)).toEqual({ delivered: false, replyArrived: true });
  });

  it('lega l’esito ignoto alla partita e alla chat, non alla generazione dei comandi', () => {
    // Un nuovo turno o una revisione non risolve l'incertezza: la nota può
    // essere già sul server, quindi il thread va interrogato prima di sbloccare
    // il composer, altrimenti la stessa bozza verrebbe inviata due volte.
    expect(isPendingUnknownSameThread(pending, { chatId: 'c1', gameId: 'game-1' })).toBe(true);
    expect(isPendingUnknownSameThread(pending, { chatId: 'c2', gameId: 'game-1' })).toBe(false);
    expect(isPendingUnknownSameThread(pending, { chatId: 'c1', gameId: 'game-2' })).toBe(false);
  });

  it('non applica né lascia in guardia un esito ignoto di un’altra partita', () => {
    const byChat = { c1: pending };
    expect(pendingUnknownFor(byChat, 'c1', 'game-1')).toBe(pending);
    expect(pendingUnknownFor(byChat, 'c1', 'game-2')).toBeUndefined();
    expect(pendingUnknownFor(byChat, 'c2', 'game-1')).toBeUndefined();
    expect(pendingUnknownFor(byChat, null, 'game-1')).toBeUndefined();
  });
});
