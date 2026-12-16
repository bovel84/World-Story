import { useMemo, type ReactNode } from 'react';
import type { ActiveModule } from '../../stores/moduleState';
import type { RailItem } from '../Game/nationalContext';

// V05 — `ActiveModule` e `RailItem` erano dichiarati **due volte**: qui e,
// rispettivamente, in `stores/moduleState.ts` e `components/Game/nationalContext.ts`.
// Due verità parallele sullo stesso elenco di moduli: aggiungerne uno richiedeva
// di ricordarsi di entrambe (V01 l'ha dovuto fare). Ora la barra importa le
// definizioni canoniche; qui resta solo il contratto del componente.

interface CommandRailProps {
  items: RailItem[];
  activeModule: ActiveModule;
  onModuleClick: (module: ActiveModule) => void;
  collapsed?: boolean;
}


/** Icone lineari dei moduli (mai emoji). */
function RailGlyph({ id }: { id: string }) {
  const common = { className: 'line-icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true } as const;
  switch (id) {
    case 'orders': return <svg {...common}><path d="M3 9l9-5 9 5H3zM5 9v8M9 9v8M15 9v8M19 9v8M3 20h18"/></svg>;
    case 'forze': return <svg {...common}><path d="M5 19L19 5M14 5h5v5M19 19L5 5M10 5H5v5"/></svg>;
    case 'diplomacy': return <svg {...common}><path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/></svg>;
    case 'news': return <svg {...common}><path d="M5 4h14v16H5z"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>;
    case 'nation': return <svg {...common}><path d="M4 11l8-7 8 7v9H4z"/><path d="M10 20v-6h4v6"/></svg>;
    default: return null;
  }
}

export function CommandRail({
  items,
  activeModule,
  onModuleClick,
  collapsed = false,
}: CommandRailProps) {
  const railItems = useMemo(
    () =>
      items.map((item: RailItem) => ({
        ...item,
        active: item.id === activeModule,
      })),
    [items, activeModule],
  );

  return (
    <div className={`command-rail${collapsed ? ' collapsed' : ''}`} role="toolbar" aria-label="Comandi rapidi">
      <div className="rail-brand" aria-hidden="true">
        <span className="rail-logo">WS</span>
        {!collapsed && <span className="rail-title">World Story</span>}
      </div>
      <ul className="rail-list" role="list">
        {railItems.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className={`rail-btn${item.active ? ' active' : ''}`}
              onClick={() => onModuleClick(item.id)}
              aria-pressed={item.active}
              aria-label={item.badgeLabel ? `${item.label}: ${item.badgeLabel}` : item.label}
              title={item.badgeLabel ? `${item.label} — ${item.badgeLabel}` : item.label}
            >
              <span className="rail-icon" aria-hidden="true"><RailGlyph id={item.id} />{!["orders","forze","diplomacy","news","nation"].includes(item.id) ? item.icon : null}</span>
              {!collapsed && <span className="rail-label">{item.label}</span>}
              {!!item.badge && item.badge > 0 && !item.active && (
                <span className="rail-badge" title={item.badgeLabel}>{item.badge > 99 ? '99+' : item.badge}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {!collapsed && <div className="rail-footer" aria-hidden="true" />}
    </div>
  );
}

export default CommandRail;