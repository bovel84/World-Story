import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { councilMeasureDisplay } from './CouncilRoomBoard';
import { industryOperatingPicture } from './industryOperatingPicture';
import { nationalSynthesis } from './nationalSynthesis';
import { treasuryAct } from './treasuryAct';
import { nationalVerdict } from './governmentDossier';
import { formatDateLong, formatMeasureAmount, formatMeasureShare, formatMeasureText } from '../../utils/format';
import { trendLabel } from './accountTrend';
import { CRISIS_DIMENSION_LABEL } from './crisisPanel';
import type { NationalProcess } from './nationDossier';

describe('Residui 15/12 — date italiane, numeri coerenti', () => {
  it('l’epilogo mostra la data estesa invece dell’ISO', () => {
    // AccessibleDialog usa un portale su document: verifichiamo la regola nel componente
    // e il formattatore condiviso che usa.
    const source = fs.readFileSync(path.resolve(__dirname, 'GameOverOverlay.tsx'), 'utf8');
    expect(source).toContain('formatDateLong(date)');
    expect(source).not.toMatch(/\{date\}/);
    expect(formatDateLong('2000-01-01')).toBe('1 gennaio 2000');
  });

  it('la sintesi della nazione e l’industria non mostrano date ISO', () => {
    const process = { id: 'p1', title: 'Ferrovia', summary: '', started_date: '2025-06-01', expected_date: '2026-03-01', progress: 60 } as NationalProcess;
    const synthesis = nationalSynthesis({
      picture: { domains: [] } as any,
      processes: [process],
      commitments: { attention: [{ id: 'c1', description: 'Patto', type: 'treaty', deadline: '2026-02-01' } as any] },
    });
    const text = synthesis.items.map(item => item.urgency).join(' ');
    expect(text).toContain('1 marzo 2026');
    expect(text).toContain('1 febbraio 2026');
    expect(text).not.toMatch(/2026-0[23]-01/);

    const industry = industryOperatingPicture({
      account: { factories: 2 },
      productionOrders: [{
        id: 'o1', equipmentId: 'x', name: 'Carri', domain: 'terra', quantity: 2, progress: 10,
        spentMln: 0, startedTurn: 1, startedDate: '2026-01-01', status: 'in_progress', note: '',
        qualityLoss: 0, updatedDate: '2026-01-01', expectedDate: '2026-02-01',
      } as any],
      arsenal: { industrialCapacity: { total: 2, used: 1, free: 1, utilizationPct: 50, demand: 1, satisfactionPct: 100, overflowFactor: 1, saturated: false, blocked: false, allocations: [{ id: 'o1', kind: 'military_production', label: 'Carri ×2', capacityDemand: 1, sector: 'Corazzati', basis: '' }], byKind: {}, defenceSharePct: 0, totalBasis: '' } } as any,
    });
    expect(industry.assignments[0].detail).toContain('1 gennaio 2026');
    expect(industry.assignments[0].detail).toContain('1 febbraio 2026');
    expect(industry.assignments[0].detail).not.toContain('2026-01-01');
  });

  it('le misure della Tavola usano separatore e virgola italiani', () => {
    const measure = { id: 'm1', label: 'Linee', kind: 'allocation' as const, amount: 5430, unit: 'u', status: 'proposed' as const, source: 'minister' as const };
    expect(councilMeasureDisplay(measure)).toBe('5.430 u');
    expect(councilMeasureDisplay({ ...measure, amount: undefined, sharePct: 41.6, unit: undefined })).toBe('41,6%');
    expect(councilMeasureDisplay({ ...measure, amount: undefined, value: '108.4', unit: '%' })).toBe('108,4 %');
    expect(formatMeasureShare(108.4)).toBe('108,4%');
    expect(formatMeasureAmount(1000)).toBe('1.000');
    expect(formatMeasureText('41.6')).toBe('41,6');
  });

  it('i segnali della Nazione usano la virgola anche per 1,8% / 41,6% / 108,4%', () => {
    const verdict = nationalVerdict(
      { nominalGdpUsdBillions: 100, monthlyBalance: -1, annualGrowthRate: 0.018, stability: 50, socialTension: 30 },
      null,
      { ratioPct: 108.4, servicePct: 41.6 },
    );
    const text = verdict.signals.join(' · ');
    expect(text).toContain('Debito pubblico 108,4% del PIL');
    expect(text).toContain('interessi 41,6% delle entrate');
    expect(text).toContain('Crescita annua +1,8%');
    expect(text).not.toMatch(/108\.4|41\.6|1\.8/);
  });
});


describe('Residui 16/12 — Nazione e rapporti senza gergo inglese né «vs»', () => {
  const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), 'utf8');
  // I commenti non sono visibili: il divieto vale per etichette e testi resi.
  const withoutComments = (source: string) => source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  it('nessuna etichetta visibile usa «vs», «RNG», «briefing» o «default»', () => {
    const checks: Array<[string, RegExp]> = [
      ['LiveNationalDossier.tsx', /attuale\s+vs|vs\s+inizio/i],
      ['consequenceBoard.ts', /\bRNG\b/],
      ['GameOpeningBriefing.tsx', /Salta il briefing/i],
      ['StrategicBriefingCard.tsx', /Briefing strategico/i],
      ['CompactBriefing.tsx', /Briefing strategico|Nascondi il briefing/i],
      ['NationDock.tsx', /rivolta,\s*default/i],
      ['accountTrend.ts', /'vs\s/i],
      ['GameOverOverlay.tsx', /Default sovrano|Default sul debito/],
      ['crisisPanel.ts', /Default sul debito/],
    ];
    for (const [file, forbidden] of checks) {
      expect(withoutComments(read(file)), `${file} espone ancora «${forbidden}»`).not.toMatch(forbidden);
    }
  });

  it('usa le etichette italiane concordate', () => {
    expect(read('LiveNationalDossier.tsx')).toContain("confronto con l'inizio");
    expect(read('LiveNationalDossier.tsx')).not.toContain('attuale vs inizio');
    expect(read('consequenceBoard.ts')).toContain('o sorteggi.');
    expect(read('GameOpeningBriefing.tsx')).toContain('Salta il rapporto');
    expect(read('StrategicBriefingCard.tsx')).toContain('Rapporto strategico');
    expect(read('CompactBriefing.tsx')).toContain('Rapporto strategico');
    expect(read('NationDock.tsx')).toContain('rivolta, insolvenza, invasione');
    expect(trendLabel(['1951-01-01', '1951-02-01'])).toBe('rispetto al mese scorso');
    expect(trendLabel(['1951-01-01'])).toBe('rispetto alla rilevazione precedente');
    expect(CRISIS_DIMENSION_LABEL.insolvency).toBe('Insolvenza sul debito');
  });
});
