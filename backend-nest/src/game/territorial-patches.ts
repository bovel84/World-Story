import type { RegionState } from '../game-session';

/** Include engine-only changes in the checkpoint, never in the attribution
 * of a narrative event. Re-read touched provinces if the tick reversed one. */
export function territorialPatches(
  before: ReadonlyMap<string, RegionState>,
  current: ReadonlyMap<string, RegionState>,
  touched: Iterable<string> = [],
) {
  const reported = new Set(touched);
  const patches = [];
  for (const [id, r] of current) {
    const old = before.get(id);
    if (!reported.has(id) && old?.owner === r.owner && old.color === r.color && old.status === r.status
      && old.occupation?.sovereignId === r.occupation?.sovereignId
      && old.occupation?.sovereignColor === r.occupation?.sovereignColor) continue;
    patches.push({ id, name: r.name, owner: r.owner, color: r.color, status: r.status,
      occupation: r.occupation ?? null, objects: r.objects, population: r.population, gdp: r.gdp, militaryPower: r.militaryPower });
  }
  return patches;
}
