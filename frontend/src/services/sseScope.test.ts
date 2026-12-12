/**
 * Review A — un evento SSE tardivo non deve riaprire notizie di un ramo
 * abbandonato dopo un restore. La proprietà è gioco + ramo, mai il solo run.
 */
import { describe, expect, it } from 'vitest';
import { sseScopeAllows } from './sseScope';

describe('proprietà della sottoscrizione SSE', () => {
  it('pubblica solo finché gioco e ramo legati sono ancora quelli vivi', () => {
    const bound = { gameId: 'g1', branchId: 'b1' };
    expect(sseScopeAllows(bound, { gameId: 'g1', branchId: 'b1' })).toBe(true);
    expect(sseScopeAllows(bound, { gameId: 'g1', branchId: 'b2' })).toBe(false);
    expect(sseScopeAllows(bound, { gameId: 'g2', branchId: 'b1' })).toBe(false);
  });

  it('non tratta un proprietario o un ramo non ancora noto come abbandono', () => {
    const bound = { gameId: 'g1', branchId: 'b1' };
    expect(sseScopeAllows(bound, null)).toBe(true);
    expect(sseScopeAllows({ gameId: 'g1', branchId: null }, { gameId: 'g1', branchId: 'b1' })).toBe(true);
  });
});
