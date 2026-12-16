import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ForzeOrganize, previewIsFresh } from './ForzeOrganize';
import type { OrganizationImpactPayload, OrganizationRequest } from '../../services/api';

const preview: OrganizationImpactPayload = {
  applied: false, blocked: false, blockedReason: null,
  rows: [{ label: 'Riserva addestrata', before: 10_000, after: 8_000, unit: 'numero', tone: 'positive' }],
  note: 'Creata «Divisione X».', why: '', createdUnitId: null, removedUnitIds: [], costMld: 0, timeDays: 0, timing: 'effetto immediato',
};
const request: OrganizationRequest = { op: 'create', men: 2000, equipment: {}, name: 'Divisione X', regionId: 'r1' };

describe('Organizza forze — anteprima sempre aggiornata', () => {
  it('l’anteprima vale solo per gli stessi valori; cambiata una quantità non è più fresca', () => {
    const key = JSON.stringify(request);
    expect(previewIsFresh(key, preview, request)).toBe(true);
    expect(previewIsFresh(key, preview, { ...request, men: 2500 } as OrganizationRequest)).toBe(false);
    expect(previewIsFresh(key, preview, { ...request, name: 'Altra' } as OrganizationRequest)).toBe(false);
    expect(previewIsFresh(null, preview, request)).toBe(false);
    expect(previewIsFresh(key, { ...preview, blocked: true }, request)).toBe(false);
  });

  it('senza anteprima la conferma è disabilitata', () => {
    const html = renderToStaticMarkup(<ForzeOrganize arsenal={{ manpower: { availableReserve: 1000 }, unitDetails: [], catalog: [], stockpile: {} } as any} regions={[{ id: 'r1', name: 'Torino', owner: 'ITA' } as any]} onOrganize={async () => preview} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Crea divisione<\/button>/);
    expect(html).toContain('Organizza forze');
  });
});
