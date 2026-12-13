/**
 * World Story — Template Selector Component
 * ======================================
* Permette di scegliere template/scenario del mondo prima di iniziare la partita.
* Fase 5: preset come pacchetti — badge della fonte, icone delle funzionalità,
* esportazione in zip e importazione del preset da archivio zip.
 */

import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { templatesApi } from '../../services/api';
import type { TemplateInfo } from '../../services/api';
import type { WorldTemplate } from '../../types';
import { formatDateNumeric } from '../../utils/format';
const PresetEditorModal = lazy(() => import('./PresetEditorModal').then(mod => ({ default: mod.PresetEditorModal })));

import { ConfirmDialog } from '../ui/ConfirmDialog';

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
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadTemplates();
  }, []);

  const loadTemplates = async () => {
    try {
      setLoading(true);
      const response = await templatesApi.list();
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
  const visibleTemplates = query
    ? templates.filter(t =>
        t.name.toLowerCase().includes(query) || t.description.toLowerCase().includes(query))
    : templates;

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
        <p className="template-empty">Nessuno scenario corrisponde alla ricerca.</p>
      )}

      <div className="template-grid">
        {visibleTemplates.map(template => (
          <article key={template.id} className="template-card">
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
              onClick={() => handleSelect(template.id)}
            >
              <div className="template-card-top">
                <div className="template-name">{template.name}</div>
                <span className={`template-badge ${template.source === 'preset' ? 'preset' : 'legacy'}`}>
                  {template.source === 'preset' ? 'Pacchetto' : 'Base'}
                </span>
              </div>
              <div className="template-description">
                {expandedId === template.id ? template.description : pitch(template.description)}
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
            {template.description.length > PITCH_MAX && (
              <button
                type="button"
                className="template-description-toggle"
                onClick={() => setExpandedId(expandedId === template.id ? null : template.id)}
                aria-expanded={expandedId === template.id}
              >
                {expandedId === template.id ? 'Leggi meno' : 'Leggi di più'}
              </button>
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
      {showOverwriteConfirm && (
        <ConfirmDialog
          open={true}
          onClose={() => setShowOverwriteConfirm(null)}
          onConfirm={handleOverwriteConfirmed}
          title="Scenario già esistente"
          message="Un preset con questo ID esiste già. Sovrascrivere?"
          confirmLabel="Sovrascrivi"
          cancelLabel="Annulla"
          variant="destructive"
        />
      )}
    </div>
  );
};

export default TemplateSelector;
