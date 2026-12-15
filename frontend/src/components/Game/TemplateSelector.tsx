/**
 * World Story — Template Selector Component
 * ======================================
* Permette di scegliere template/scenario del mondo prima di iniziare la partita.
* Fase 5: preset come pacchetti — badge della fonte, icone delle funzionalità,
* esportazione in zip e importazione del preset da archivio zip.
 */

import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { readableApiError, templatesApi } from '../../services/api';
import type { ScenarioPublicationAction, TemplateInfo } from '../../services/api';
import type { WorldTemplate } from '../../types';
import { formatDateNumeric } from '../../utils/format';
const PresetEditorModal = lazy(() => import('./PresetEditorModal').then(mod => ({ default: mod.PresetEditorModal })));

import { ConfirmDialog } from '../ui/ConfirmDialog';

/**
 * Traduzione italiana delle descrizioni che il preset fornisce in inglese.
 * I dati e gli id del server restano invariati: cambia solo il testo mostrato.
 */
export const ITALIAN_DESCRIPTION_BY_ID: Readonly<Record<string, string>> = Object.freeze({
  modern_world_provinces: `Tutto ciò che precede la data di inizio è accaduto storicamente.

Ogni politia dovrebbe comportarsi in modo realistico e logico.

Questa partita specifica include anche una mappa della Luna in una dimensione diversa. Meccanicamente quella mappa funziona come quella terrestre, tranne per il fatto che ogni regione rappresenta una formazione del lato visibile della Luna. Poiché non esistono nomi ben stabiliti per gli altopiani del polo nord e del polo sud lunari, né per molte formazioni del lato nascosto, quelle intere sezioni della mappa lunare prendono semplicemente il nome dell'intera regione del polo nord, della regione degli altopiani del sud e del lato nascosto della Luna. Devi prestare attenzione alle regioni del lato visibile della Luna, dove le politie interagiranno qualora la partita arrivi a uno stato in cui l'interazione e l'occupazione di regioni lunari siano possibili. Le regioni lunari sono elencate separatamente da quelle della dimensione predefinita, cioè la Terra. Al primo turno tutte le regioni lunari restano senza proprietario.
Ciò significa che nella tua simulazione devi seguire le seguenti linee guida:

Le regioni «Lato nascosto della Luna», «Regione polare nord lunare» e «Altopiani del sud lunare» non dovrebbero quasi mai essere occupate o possedute da una politia, a meno che quella politia abbia effettivamente stabilito l'occupazione dell'INTERA REGIONE del lato nascosto della Luna, dell'intera regione polare nord o dell'intera regione degli altopiani del sud lunare, definita come tutta la terra compresa tra la linea degli 82 gradi sud e quella dei 60 gradi sud, ovvero tutto ciò che non è costituito dai crateri e dalle regioni chiave attorno al polo sud lunare. Quindi, se un paese interagisce semplicemente con una di queste 3 enormi regioni, rappresentalo con un evento ben formulato o un elemento della mappa. Non trasferire la proprietà dell'intera regione, a meno che, di nuovo, l'intera regione non sia stata effettivamente occupata da una politia. Tutto questo è possibile solo in uno stato di gioco in cui logicamente le politie sarebbero in grado persino di stabilire un'«occupazione» di regioni lunari, che sia tramite costruzioni o persino con un esercito. In uno stato di gioco in cui ciò non sarebbe realisticamente possibile, non c'è bisogno di trasferire la proprietà di alcuna regione. Questa regola si adatta anche alla difficoltà, naturalmente: impossibile dovrebbe avere più difficoltà in tutto quanto sopra, la modalità normale una difficoltà realistica e molto facile poter fare qualsiasi cosa in qualsiasi momento.`,
});

/** Descrizione mostrata: italiano per i preset tradotti, originale per gli altri. */
export function localizedTemplateDescription(template: Pick<TemplateInfo, 'id' | 'description'>): string {
  return ITALIAN_DESCRIPTION_BY_ID[template.id] ?? template.description;
}

interface TemplateSelectorProps {
  onSelect: (template: WorldTemplate) => void;
  onBack: () => void;
}

export const TemplateSelector: React.FC<TemplateSelectorProps> = ({ onSelect, onBack }) => {
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [showOverwriteConfirm, setShowOverwriteConfirm] = useState<{ file: File } | null>(null);
  const [editor, setEditor] = useState<{ templateId?: string; cloneFromTemplateId?: string } | null>(null);
  const [search, setSearch] = useState('');
  const [studioMode, setStudioMode] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [studioView, setStudioView] = useState<'active' | 'archived'>('active');
  const [pendingAction, setPendingAction] = useState<{ template: TemplateInfo; action: ScenarioPublicationAction } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadTemplates();
  // Lo Studio legge anche gli archiviati; il catalogo di gioco solo gli attivi.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studioMode]);

  const loadTemplates = async () => {
    try {
      setLoading(true);
      const response = await templatesApi.list({ studio: studioMode });
      setTemplates(response.templates);
      setError(null);
    } catch (e) {
      console.error('[TemplateSelector] Failed to load templates:', e);
      setError('Impossibile caricare gli scenari');
    } finally {
      setLoading(false);
    }
  };

  const handleSelect = async (templateId: string) => {
    try {
      const template = await templatesApi.get(templateId);
      onSelect(template);
    } catch (e) {
      console.error('[TemplateSelector] Failed to load template:', e);
      setError('Impossibile caricare i dettagli dello scenario');
    }
  };

  /** Esporta il preset in zip — stopPropagation, così il clic non seleziona il template */
  const handleExport = async (e: React.MouseEvent, templateId: string) => {
    e.stopPropagation();
    try {
      await templatesApi.exportPreset(templateId);
    } catch (err) {
      console.error('[TemplateSelector] Errore esportazione scenario:', err);
      setImportError(`Errore esportazione: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** Archivia/ripristina/originale: nessuna cancellazione, le partite restano. */
  const runPublication = async (template: TemplateInfo, action: ScenarioPublicationAction) => {
    setBusyId(template.id);
    setImportError(null);
    try {
      await templatesApi.setPublication(template.id, action);
      await loadTemplates();
    } catch (err) {
      setImportError(readableApiError(err, 'Operazione sullo scenario non riuscita.'));
    } finally {
      setBusyId(null);
    }
  };

  const requestPublication = (template: TemplateInfo, action: ScenarioPublicationAction) => {
    if (action === 'restore') void runPublication(template, action);
    else setPendingAction({ template, action });
  };

  /** Clic su «Importa scenario» — apriamo il selettore file nascosto */
  const handleImportClick = () => {
    setImportError(null);
    fileInputRef.current?.click();
  };

  /** File scelto — lo inviamo al server; azzeriamo value per poter riscegliere lo stesso file */
  const handleFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await doImport(file, false);
  };

/** Import vero e proprio; in caso di conflitto (EXISTS) — confirm e retry con overwrite */
  const doImport = async (file: File, overwrite: boolean): Promise<void> => {
    setImporting(true);
    setImportError(null);
    try {
      const result = await templatesApi.importPreset(file, overwrite);
      await loadTemplates();
      // Il preset importato lo selezioniamo subito — è il motivo per cui l'abbiamo importato
      await handleSelect(result.template.id);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'EXISTS' && !overwrite) {
        // 409 — il preset esiste già: chiediamo conferma della sovrascrittura
        setImporting(false);
        setShowOverwriteConfirm({ file });
        return;
      }
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleOverwriteConfirmed = async () => {
    if (!showOverwriteConfirm) return;
    const { file } = showOverwriteConfirm;
    setShowOverwriteConfirm(null);
    await doImport(file, true);
  };

  // Pitch di card: massimo 160 caratteri per righe confrontabili.
  const PITCH_MAX = 160;
  const pitch = (description: string): string =>
    description.length > PITCH_MAX
      ? `${description.slice(0, PITCH_MAX).trimEnd()}…`
      : description;

  const query = search.trim().toLowerCase();
  const inView = studioMode
    ? templates.filter(t => Boolean(t.archived) === (studioView === 'archived'))
    : templates.filter(t => !t.archived);
  const archivedCount = templates.filter(t => t.archived).length;
  const visibleTemplates = query
    ? inView.filter(t =>
        t.name.toLowerCase().includes(query) || localizedTemplateDescription(t).toLowerCase().includes(query))
    : inView;

  if (loading) {
    return (
      <div className="template-selector">
        <div className="loading">Apertura dell’archivio scenari…</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="template-selector">
        <div className="error">{error}</div>
        <button className="btn-primary" onClick={loadTemplates}>Riprova</button>
      </div>
    );
  }

  return (
    <div className="template-selector">
      <div className="selector-header">
        <button className="btn-back" onClick={onBack}>← Indietro</button>
        <h2>Scegli lo scenario</h2>
        <input
          className="template-search"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Cerca per nome o epoca…"
          aria-label="Cerca scenario"
        />
        <button
          type="button"
          className={`btn-studio-toggle${studioMode ? ' active' : ''}`}
          onClick={() => setStudioMode(v => !v)}
          aria-pressed={studioMode}
        >
          Studio scenari
        </button>
      </div>

      {studioMode && (
        <div className="studio-scenari-bar">
          <p className="studio-scenari-note">Ogni scenario è modificabile, anche quelli di serie. Le modifiche valgono per le nuove partite: quelle già iniziate restano sulla loro versione. Archiviare toglie lo scenario dal catalogo senza cancellare nulla.</p>
          <div className="studio-scenari-tabs" role="tablist" aria-label="Scenari dello Studio">
            <button type="button" role="tab" aria-selected={studioView === 'active'} onClick={() => setStudioView('active')}>Attivi</button>
            <button type="button" role="tab" aria-selected={studioView === 'archived'} onClick={() => setStudioView('archived')}>Archiviati ({archivedCount})</button>
          </div>
        </div>
      )}

      {studioMode && (
        <div className="import-controls">
          <button className="btn-new-preset" onClick={() => setEditor({})}>
            ＋ Nuovo preset
          </button>
          <button
            className="btn-import"
            onClick={handleImportClick}
            disabled={importing}
          >
            {importing ? (
              <>
                <span className="import-spinner" />
                Importa…
              </>
            ) : (
              '📦 Importa scenario'
            )}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip"
            style={{ display: 'none' }}
            onChange={handleFileChosen}
          />
        </div>
      )}

      {importError && (
        <div className="import-error">{importError}</div>
      )}

      {visibleTemplates.length === 0 && (
        <p className="template-empty">{studioMode && studioView === 'archived' && !query ? 'Nessuno scenario archiviato.' : 'Nessuno scenario corrisponde alla ricerca.'}</p>
      )}

      <div className="template-grid">
        {visibleTemplates.map(template => (
          <article key={template.id} className={`template-card${template.archived ? ' archived' : ''}`}>
            {studioMode && (
            <div className="template-card-actions">
              <button
                type="button"
                className="template-edit-btn"
                title="Modifica preset"
                aria-label={`Modifica preset ${template.name}`}
                onClick={() => setEditor({ templateId: template.id })}
              >
                ✎
              </button>
              <button
                type="button"
                className="template-copy-btn"
                title="Crea un preset a partire da questo scenario"
                aria-label={`Crea un preset a partire da ${template.name}`}
                onClick={() => setEditor({ cloneFromTemplateId: template.id })}
              >
                ⧉
              </button>
              <button
                type="button"
                className="template-export-btn"
                title="Esporta zip"
                aria-label={`Esporta scenario ${template.name}`}
                onClick={(e) => handleExport(e, template.id)}
              >
                ⬇
              </button>
            </div>
            )}
            <button
              type="button"
              className="template-card-select"
              aria-label={`Apri scenario ${template.name}`}
              disabled={template.archived}
              title={template.archived ? 'Scenario archiviato: ripristinalo per iniziare una nuova partita' : undefined}
              onClick={() => handleSelect(template.id)}
            >
              <div className="template-card-top">
                <div className="template-name">{template.name}</div>
                <span className={`template-badge ${template.source === 'preset' ? 'preset' : 'legacy'}`}>
                  {template.source === 'preset' ? 'Pacchetto' : 'Base'}
                </span>
              </div>
              <div className="template-description">
                {(() => { const description = localizedTemplateDescription(template); return expandedId === template.id ? description : pitch(description); })()}
              </div>
              <div className="template-meta">
                <span>📅 {formatDateNumeric(template.start_date, template.start_date)}</span>
                <span>🌍 {template.country_count} paesi</span>
                {template.has_rules && (
                  <span title="Regole di simulazione personalizzate">⚙</span>
                )}
                {template.has_map && (
                  <span title="Mappa personalizzata">🗺</span>
                )}
                {template.flags_count > 0 && (
                  <span title={`Bandiere: ${template.flags_count}`}>🚩×{template.flags_count}</span>
                )}
              </div>
            </button>
            {localizedTemplateDescription(template).length > PITCH_MAX && (
              <button
                type="button"
                className="template-description-toggle"
                onClick={() => setExpandedId(expandedId === template.id ? null : template.id)}
                aria-expanded={expandedId === template.id}
              >
                {expandedId === template.id ? 'Leggi meno' : 'Leggi di più'}
              </button>
            )}
            {studioMode && (
            <div className="template-publication-actions">
              {template.archived
                ? <button type="button" disabled={busyId === template.id} onClick={() => requestPublication(template, 'restore')}
                    aria-label={`Ripristina nel catalogo ${template.name}`}>Ripristina nel catalogo</button>
                : <button type="button" disabled={busyId === template.id} onClick={() => requestPublication(template, 'archive')}
                    aria-label={`Archivia ${template.name}`}>Archivia</button>}
              {template.canRestoreOriginal && (
                <button type="button" disabled={busyId === template.id} onClick={() => requestPublication(template, 'original')}
                  aria-label={`Versione originale di ${template.name}`}>Versione originale</button>
              )}
            </div>
            )}
          </article>
        ))}
      </div>

      {editor && (
        <Suspense fallback={<div className="loading" role="status">Apertura studio preset…</div>}>
        <PresetEditorModal
          templateId={editor.templateId}
          cloneFromTemplateId={editor.cloneFromTemplateId}
          onClose={() => setEditor(null)}
          onSaved={loadTemplates}
        />
        </Suspense>
      )}
      {pendingAction && (
        <ConfirmDialog
          open={true}
          onClose={() => setPendingAction(null)}
          onConfirm={() => { const next = pendingAction; setPendingAction(null); void runPublication(next.template, next.action); }}
          title={pendingAction.action === 'archive' ? 'Archiviare lo scenario?' : 'Tornare alla versione originale?'}
          message={pendingAction.action === 'archive'
            ? `«${pendingAction.template.name}» non comparirà fra i nuovi scenari. Le partite già iniziate restano giocabili e puoi ripristinarlo dagli Archiviati.`
            : `Le nuove partite di «${pendingAction.template.name}» useranno di nuovo la versione originale. Le versioni modificate restano conservate e le partite in corso non cambiano.`}
          confirmLabel={pendingAction.action === 'archive' ? 'Archivia' : 'Ripristina originale'}
          cancelLabel="Annulla"
          variant="primary"
        />
      )}
      {showOverwriteConfirm && (
        <ConfirmDialog
          open={true}
          onClose={() => setShowOverwriteConfirm(null)}
          onConfirm={handleOverwriteConfirmed}
          title="Scenario già esistente"
          message="Uno scenario con questo ID esiste già. L’importazione crea una nuova versione per le nuove partite; quelle in corso e la versione precedente restano conservate."
          confirmLabel="Importa come nuova versione"
          cancelLabel="Annulla"
          variant="destructive"
        />
      )}
    </div>
  );
};

export default TemplateSelector;
