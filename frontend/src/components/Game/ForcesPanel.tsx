/**
 * World Story — Pannello «Forze» (decisione D-1)
 * ==============================================
 * La **sala operativa** del paese — `ObjectsBoard` — esce dal Dossier nazionale
 * e ottiene un pannello proprio, raggiungibile dalla barra comandi.
 *
 * Il motivo è lo stesso che ha fatto uscire le sfide in V01: il Dossier è un
 * **documento di stato** (cifre, toni, andamento), mentre creare reparti,
 * comprare equipaggiamento e impartire ordini sono **azioni**. Nella lente di
 * Victoria 3 i pannelli si leggono, le azioni si fanno in una superficie
 * dedicata.
 *
 * Contratto dei dati (invariante V5 del piano V): questo pannello **non**
 * aggiunge nulla al motore. Monta le stesse props che il dossier riceveva —
 * `arsenal`, `snapshotKey`, `onPreviewFormation`, `onRaiseFormation`,
 * `onUnitAction`, `onUnitOrder` — e le stesse funzioni già testate.
 *
 * Le tre azioni che erano raggiungibili **solo** dal dossier — creare reparti
 * (`raise_formation`), comprare equipaggiamento (`procure`), commerciare
 * (`trade`) — restano raggiungibili: da qui. Le altre (azioni di reparto e
 * ordini) sono anche nel `ProvinceInspector` sulla mappa.
 */
import type { ArsenalResponse, FormationImpactPayload, OrganizationImpactPayload, OrganizationRequest, UnitActionImpactPayload, UnitActionRequest, UnitOrderImpactPayload, UnitOrderRequest } from '../../services/api';
import type { Region } from '../../types';
import { ForzeOverview } from './ForzeOverview';
import { ForzeClosure } from './ForzeClosure';
import { ObjectsBoard } from './ObjectsBoard';
import { EmptyState } from './NationDock/widgets';
import { countTroubledUnits } from './operationalObjects';

export interface ForcesPanelProps {
  arsenal?: ArsenalResponse | null;
  /** MAP P4.1 — identità dello snapshot canonico (invalida le preview PRIMA→DOPO). */
  snapshotKey?: string;
  onPreviewFormation?: (options: { formations?: number; armyId?: string | null; name?: string }) => Promise<FormationImpactPayload>;
  onRaiseFormation?: (options: { formations?: number; armyId?: string | null; name?: string }) => Promise<unknown>;
  onUnitAction?: (request: UnitActionRequest) => Promise<UnitActionImpactPayload>;
  onUnitOrder?: (request: UnitOrderRequest) => Promise<UnitOrderImpactPayload>;
  /** P1 Forze — organizzazione libera delle divisioni. */
  onOrganize?: (request: OrganizationRequest) => Promise<OrganizationImpactPayload>;
  /** Produzione/importazione dal modulo Forze, con quantità. */
  onProcure?: (mode: 'build' | 'buy', equipmentId: string, quantity: number) => Promise<void>;
  /** P1 Forze — Arruola / Richiama dal bacino. */
  onRecall?: (men: number, dryRun?: boolean) => Promise<import('../../services/api').ForceRecallPreview | import('../../services/api').ForceRecallResult>;
  /** Registro degli ordini di forza. */
  receipts?: import('../../services/api').ForceReceiptPayload[] | null;
  /** Province del paese per lo schieramento delle nuove divisioni. */
  regions?: Region[];
}

export function ForcesPanel({
  arsenal,
  snapshotKey,
  onPreviewFormation,
  onRaiseFormation,
  onUnitAction,
  onUnitOrder,
  onOrganize,
  onProcure,
  onRecall,
  receipts = null,
  regions = [],
}: ForcesPanelProps) {
  const objects = arsenal?.objects ?? null;
  const troubled = countTroubledUnits(objects);

  return (
    <div className="forces-panel">
      <header className="forces-panel-header">
        <div>
          <div className="forces-panel-kicker">Forze</div>
          <div className="forces-panel-title">
            {!objects
              ? 'Quadro operativo non disponibile'
              : troubled === 0
              ? 'Nessuna criticità operativa segnalata'
              : `${troubled} ${troubled === 1 ? 'reparto richiede' : 'reparti richiedono'} attenzione`}
          </div>
        </div>
        <p className="forces-panel-note">
          La sala operativa del paese: uomini e armi in testa, poi le divisioni che crei,
          dividi, fondi o sciogli e l’equipaggiamento che produci. Ogni cifra e ogni azione
          sono del motore; qui si legge e si decide.
        </p>
      </header>

      <ForzeOverview arsenal={arsenal} regions={regions} onOrganize={onOrganize} onProcure={onProcure} onRecall={onRecall} receipts={receipts} />

      <ForzeClosure picture={objects} />

      {objects && arsenal ? (
        <ObjectsBoard
          arsenal={arsenal}
          onPreviewFormation={onPreviewFormation}
          onRaiseFormation={onRaiseFormation}
          onUnitAction={onUnitAction}
          onUnitOrder={onUnitOrder}
          snapshotKey={snapshotKey}
          busy={false}
        />
      ) : (
        <EmptyState>Il motore non ha ancora pubblicato gli oggetti del paese.</EmptyState>
      )}
    </div>
  );
}

export default ForcesPanel;
