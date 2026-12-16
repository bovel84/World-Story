/**
 * Forze — «Organizza forze» (P1).
 * ===============================
 * Il dispiegamento è libero: nuova divisione con uomini e armi scelti, rinomina,
 * dividi, fondi, sciogli, riassegna uomini/armi tra reparti della stessa
 * provincia, organico autorizzato. Ogni operazione ha un'anteprima PRIMA→DOPO
 * del motore e la conferma manda lo stesso payload senza `dryRun`.
 */
import React from 'react';
import type { ArsenalResponse, OrganizationImpactPayload, OrganizationRequest } from '../../services/api';
import { formatNumber } from '../../utils/format';
import { displayPlaceName } from '../../utils/displayNames';
import type { Region } from '../../types';

export interface ForzeOrganizeProps {
  arsenal?: ArsenalResponse | null;
  regions?: Region[];
  onOrganize: (request: OrganizationRequest) => Promise<OrganizationImpactPayload>;
}

type Action = 'rename' | 'split' | 'merge' | 'dissolve' | 'reallocate' | 'establishment';

const ZERO: Record<string, number> = {};

/** Payload della nuova divisione (puro: la UI non inventa numeri). */
export function createDivisionRequest(input: {
  men: string | number; name: string; regionId: string; equipment: Record<string, number>;
}): OrganizationRequest {
  return {
    op: 'create',
    men: Math.max(0, Math.floor(Number(input.men) || 0)),
    equipment: input.equipment,
    name: input.name.trim() || undefined,
    regionId: input.regionId,
  };
}

/** Payload di un'operazione su un reparto esistente; `null` se manca il bersaglio. */
export function unitOrganizationRequest(input: {
  action: Action; unitId: string; name?: string; men?: string | number; target?: string; equipment?: Record<string, number>;
}): OrganizationRequest | null {
  const men = Math.max(0, Math.floor(Number(input.men) || 0));
  if (input.action === 'rename') return { op: 'rename', unitId: input.unitId, name: input.name ?? '' };
  if (input.action === 'split') return { op: 'split', unitId: input.unitId, men, equipment: input.equipment ?? {}, name: input.name?.trim() || undefined };
  if (input.action === 'merge') return input.target ? { op: 'merge', fromUnitId: input.unitId, intoUnitId: input.target } : null;
  if (input.action === 'dissolve') return { op: 'dissolve', unitId: input.unitId };
  if (input.action === 'reallocate') return input.target ? { op: 'reallocate', fromUnitId: input.unitId, toUnitId: input.target, men, equipment: input.equipment ?? {} } : null;
  return { op: 'establishment', unitId: input.unitId, men };
}

const equipmentInputs = (
  available: Record<string, number>,
  labels: Map<string, string>,
  value: Record<string, number>,
  onChange: (next: Record<string, number>) => void,
) => Object.entries(available)
  .filter(([, quantity]) => Number(quantity) > 0)
  .sort(([a], [b]) => a.localeCompare(b))
  .slice(0, 12)
  .map(([id, quantity]) => (
    <label key={id} className="forze-equipment-field">
      <span className="forze-field-head">
        <span className="forze-field-label">{labels.get(id) ?? id}</span>
        <small className="forze-chip">max {formatNumber(Number(quantity))}</small>
      </span>
      <span className="forze-number-field">
        <input
          type="number"
          min={0}
          max={Number(quantity)}
          value={value[id] ?? ''}
          placeholder="0"
          onChange={event => {
            const next = { ...value };
            const amount = Math.max(0, Math.min(Number(quantity), Math.floor(Number(event.target.value) || 0)));
            if (amount > 0) next[id] = amount;
            else delete next[id];
            onChange(next);
          }}
        />
        <span className="forze-input-unit" aria-hidden="true">pz</span>
      </span>
    </label>
  ));

/** L'anteprima corrisponde ancora ai valori attuali? (conferma solo se sì) */
export function previewIsFresh(
  previewKey: string | null,
  preview: OrganizationImpactPayload | null,
  request: OrganizationRequest | null,
): boolean {
  return Boolean(request && preview && previewKey !== null && previewKey === JSON.stringify(request) && !preview.blocked);
}

export function ForzeOrganize({ arsenal, regions = [], onOrganize }: ForzeOrganizeProps) {
  const units = arsenal?.unitDetails ?? [];
  const labels = React.useMemo(() => new Map((arsenal?.catalog ?? []).map(item => [item.id, item.name])), [arsenal?.catalog]);
  const depot = arsenal?.stockpile ?? {};
  const own = regions.filter(region => !region.owner || !arsenal?.polityId || region.owner === arsenal.polityId);
  const [create, setCreate] = React.useState({ name: '', men: '', regionId: '', equipment: ZERO as Record<string, number> });
  const [selected, setSelected] = React.useState<string>('');
  const [action, setAction] = React.useState<Action>('rename');
  const [form, setForm] = React.useState({ name: '', men: '', target: '', equipment: ZERO as Record<string, number> });
  const [preview, setPreview] = React.useState<OrganizationImpactPayload | null>(null);
  // Impronta della richiesta che ha prodotto l'anteprima: se i valori cambiano
  // l'anteprima è vecchia e la conferma resta spenta finché non è ricalcolata.
  const [previewKey, setPreviewKey] = React.useState<string | null>(null);
  const [previewCard, setPreviewCard] = React.useState<'create' | 'unit' | 'merge' | null>(null);
  const keyOf = (request: OrganizationRequest): string => JSON.stringify(request);
  const [mergeUnits, setMergeUnits] = React.useState<string[]>([]);
  const [mergeInto, setMergeInto] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);

  const regionId = create.regionId || own[0]?.id || '';
  const unit = units.find(item => item.id === selected) ?? null;
  const mergeSelection = units.filter(item => mergeUnits.includes(item.id));
  const mergeTarget = mergeInto || mergeSelection[0]?.id || '';
  const mergePayload = (): OrganizationRequest | null => mergeSelection.length >= 2 && mergeTarget
    ? { op: 'mergeMany', unitIds: mergeSelection.map(item => item.id), intoUnitId: mergeTarget }
    : null;

  const run = async (request: OrganizationRequest, confirm: boolean, card: 'create' | 'unit' | 'merge') => {
    setBusy(true);
    setMessage(null);
    try {
      if (!confirm) {
        const result = await onOrganize({ ...request, dryRun: true });
        setPreview(result);
        setPreviewKey(keyOf(request));
        setPreviewCard(card);
        if (result.blocked) setMessage(result.blockedReason);
      } else {
        const result = await onOrganize({ ...request, dryRun: false });
        setPreview(result);
        setPreviewKey(null);
        setPreviewCard(null);
        setMessage(result.blocked ? result.blockedReason : result.note);
        if (result.applied) {
          setForm({ name: '', men: '', target: '', equipment: ZERO });
          setCreate({ name: '', men: '', regionId: '', equipment: ZERO });
        }
      }
    } catch (error: any) {
      setMessage(String(error?.message || 'Operazione non riuscita.'));
    } finally {
      setBusy(false);
    }
  };

  const createPayload = createDivisionRequest({ ...create, regionId });

  const unitPayload = (): OrganizationRequest | null => (unit
    ? unitOrganizationRequest({
      action, unitId: unit.id, name: form.name, men: form.men, target: form.target, equipment: form.equipment,
    })
    : null);

  const unitRequest = unitPayload();
  const mergeRequest = mergePayload();
  const createFresh = previewIsFresh(previewKey, preview, createPayload);
  const unitFresh = previewIsFresh(previewKey, preview, unitRequest);
  const mergeFresh = previewIsFresh(previewKey, preview, mergeRequest);
  const previewedRequest = previewCard === 'create' ? createPayload : previewCard === 'unit' ? unitRequest : previewCard === 'merge' ? mergeRequest : null;
  const previewStale = Boolean(preview && previewKey !== null && (!previewedRequest || keyOf(previewedRequest) !== previewKey));

  return (
    <section className="forze-organize" aria-label="Organizza forze">
      <header>
        <h4>Organizza forze</h4>
        <p className="forze-hint">
          Uomini dalla riserva, armi dal deposito, nessun numero creato dal nulla. Ogni operazione mostra
          prima e dopo; i totali nazionali si aggiornano subito. Le operazioni di organizzazione hanno
          costo 0 ed effetto immediato all’esecuzione dell’atto.
        </p>
      </header>

      <div className="forze-organize-grid">
        <article className="forze-card">
          <h5>Nuova divisione</h5>
          <label className="forze-field">
            <span>Nome</span>
            <input value={create.name} onChange={event => setCreate({ ...create, name: event.target.value })} placeholder="es. Divisione Milano" />
          </label>
          <label className="forze-field">
            <span>Uomini dalla riserva<samp>{formatNumber(arsenal?.manpower?.availableReserve ?? 0)} disponibili</samp></span>
            <input type="number" min={0} value={create.men} onChange={event => setCreate({ ...create, men: event.target.value })} />
          </label>
          <label className="forze-field">
            <span>Provincia</span>
            <select value={regionId} onChange={event => setCreate({ ...create, regionId: event.target.value })}>
              {own.map(region => <option key={region.id} value={region.id}>{displayPlaceName(region.name, arsenal?.polityId)}</option>)}
            </select>
          </label>
          <div className="forze-equipment">
            {equipmentInputs(depot, labels, create.equipment, equipment => setCreate({ ...create, equipment }))}
          </div>
          <div className="forze-organize-actions">
            <button type="button" disabled={busy || !regionId} onClick={() => { void run(createPayload, false, 'create'); }}>Anteprima</button>
            <button type="button" className="forze-primary" disabled={busy || !regionId || !createFresh} onClick={() => { void run(createPayload, true, 'create'); }}>Crea divisione</button>
          </div>
        </article>

        <article className="forze-card">
          <h5>Reparto esistente</h5>
          <label className="forze-field">
            <span>Reparto</span>
            <select value={selected} onChange={event => { setSelected(event.target.value); setPreview(null); setMessage(null); }}>
              <option value="">Scegli un reparto</option>
              {units.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name} · {formatNumber(item.personnel)} uomini · {item.regionName ? displayPlaceName(item.regionName, arsenal?.polityId) : 'senza provincia'}
                </option>
              ))}
            </select>
          </label>
          {unit && (
            <>
              <p className="forze-hint">
                Organico autorizzato: {formatNumber(unit.establishmentPersonnel ?? 0)} · Armi: {Object.entries(unit.equipment)
                  .filter(([, quantity]) => Number(quantity) > 0)
                  .map(([id, quantity]) => `${labels.get(id) ?? id} ${formatNumber(Number(quantity))}`).join(' · ') || 'nessuna'}
              </p>
              <label className="forze-field">
                <span>Operazione</span>
                <select value={action} onChange={event => { setAction(event.target.value as Action); setPreview(null); }}>
                  <option value="rename">Rinomina</option>
                  <option value="split">Dividi</option>
                  <option value="merge">Fondi con un’altra</option>
                  <option value="dissolve">Sciogli</option>
                  <option value="reallocate">Riassegna uomini/armi</option>
                  <option value="establishment">Cambia organico</option>
                </select>
              </label>
              {(action === 'rename' || action === 'split') && (
                <label className="forze-field">
                  <span>{action === 'rename' ? 'Nuovo nome' : 'Nome del distaccamento'}</span>
                  <input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />
                </label>
              )}
              {(action === 'split' || action === 'reallocate' || action === 'establishment') && (
                <label className="forze-field">
                  <span>Uomini<small>{formatNumber(unit.personnel)} nel reparto</small></span>
                  <input type="number" min={0} value={form.men} onChange={event => setForm({ ...form, men: event.target.value })} />
                </label>
              )}
              {(action === 'merge' || action === 'reallocate') && (
                <label className="forze-field">
                  <span>{action === 'merge' ? 'Fondi in' : 'Riassegna a'}</span>
                  <select value={form.target} onChange={event => setForm({ ...form, target: event.target.value })}>
                    <option value="">Scegli il reparto</option>
                    {units.filter(item => item.id !== unit.id).map(item => (
                      <option key={item.id} value={item.id}>{item.name} · {item.regionName ? displayPlaceName(item.regionName, arsenal?.polityId) : 'senza provincia'}</option>
                    ))}
                  </select>
                </label>
              )}
              {(action === 'split' || action === 'reallocate') && (
                <div className="forze-equipment">
                  {equipmentInputs(unit.equipment, labels, form.equipment, equipment => setForm({ ...form, equipment }))}
                </div>
              )}
              <div className="forze-organize-actions">
                <button type="button" disabled={busy} onClick={() => { const payload = unitPayload(); if (payload) void run(payload, false, 'unit'); }}>Anteprima</button>
                <button
                  type="button"
                  className={action === 'dissolve' ? 'forze-danger' : 'forze-primary'}
                  disabled={busy || !unitFresh}
                  onClick={() => { if (unitRequest && unitFresh) void run(unitRequest, true, 'unit'); }}
                >
                  {action === 'dissolve' ? 'Conferma scioglimento' : 'Conferma'}
                </button>
              </div>
            </>
          )}
        </article>

        <article className="forze-card">
          <h5>Fondi più reparti</h5>
          <p className="forze-hint">
            Una sola operazione, un solo piano: i reparti scelti confluiscono in quello di destinazione
            e uomini e armi restano la loro somma esatta.
          </p>
          <div className="forze-merge-list" role="group" aria-label="Reparti da fondere">
            {units.map(item => (
              <label key={item.id} className="forze-field forze-merge-item">
                <input
                  type="checkbox"
                  checked={mergeUnits.includes(item.id)}
                  onChange={event => {
                    setMergeUnits(current => event.target.checked
                      ? [...current, item.id]
                      : current.filter(id => id !== item.id));
                    setPreview(null);
                  }}
                />
                <span className="forze-merge-main">
                  <b>{item.name}</b>
                  <small>{formatNumber(item.personnel)} uomini · {item.regionName ? displayPlaceName(item.regionName, arsenal?.polityId) : 'senza provincia'}</small>
                </span>
              </label>
            ))}
          </div>
          {mergeSelection.length >= 2 && (
            <label className="forze-field">
              <span>Confluiscono in</span>
              <select value={mergeTarget} onChange={event => { setMergeInto(event.target.value); setPreview(null); }}>
                {mergeSelection.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
          )}
          <div className="forze-organize-actions">
            <button type="button" disabled={busy || !mergePayload()} onClick={() => { const payload = mergePayload(); if (payload) void run(payload, false, 'merge'); }}>Anteprima</button>
            <button type="button" className="forze-primary" disabled={busy || !mergeFresh} onClick={() => { if (mergeRequest && mergeFresh) void run(mergeRequest, true, 'merge'); }}>Fondi selezionati</button>
          </div>
        </article>
      </div>

      {message && <p className="forze-message" role="status">{message}</p>}
      {previewStale && (
        <p className="forze-hint forze-preview-stale" role="alert">
          Valori cambiati: ricalcola l’anteprima prima di confermare. La conferma resta disabilitata finché l’anteprima non corrisponde ai valori attuali.
        </p>
      )}
      {preview && (
        <div className="forze-preview" role="group" aria-label="Anteprima prima e dopo">
          <table className="forze-table">
            <thead><tr><th scope="col">Effetto</th><th scope="col" className="num">Prima</th><th scope="col" className="num">Dopo</th></tr></thead>
            <tbody>
              {preview.rows.map(row => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  <td className="num">{formatNumber(row.before)}</td>
                  <td className="num">{formatNumber(row.after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="forze-hint">
            Costo: {preview.costMld ? `${formatNumber(preview.costMld)} mld` : '0'} ·{' '}
            {(preview.timeDays ?? 0) > 0 ? `${formatNumber(preview.timeDays ?? 0)} giorni` : 'effetto immediato'}.
            {' '}{preview.why}
          </p>
        </div>
      )}
    </section>
  );
}

export default ForzeOrganize;
