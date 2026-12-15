import { describe, expect, it } from 'vitest';
import { diplomaticChatTitle } from './diplomaticChatTitle';

describe('titolo della chat diplomatica', () => {
  it('mette i partecipanti prima dell’argomento', () => {
    expect(diplomaticChatTitle(['Francia'], 'Accordo sui transiti')).toBe('Francia · Accordo sui transiti');
    expect(diplomaticChatTitle(['Francia', 'Germania'], 'Vertice')).toBe('Francia · Germania · Vertice');
  });

  it('senza argomento mostra solo i partecipanti, senza trattino finale', () => {
    expect(diplomaticChatTitle(['Francia'], '  ')).toBe('Francia');
    expect(diplomaticChatTitle([], '')).toBe('Trattativa diplomatica');
  });
});
