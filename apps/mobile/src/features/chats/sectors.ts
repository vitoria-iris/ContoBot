import { bySector, type Sector, sectorOfTab, sectorsWith } from "@contobot/client/lib/lab-list";
import { type LabRow, labKeyOf } from "./lab-list";
import type { ConversationRow } from "./logic";

/*
 * The team's sectors in Conversas (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-09), the web's on the phone: a
 * sector (an agent group, ADR 0083) the person sees an agent of is a chip after Todas and Não lidas, its agents alone;
 * where Todas is grouped by type, each sector is a part that opens and closes. The rules themselves are the web's
 * (`@contobot/client/lib/lab-list`). Pure, so it is unit-tested.
 */

/** A sector's part, as the web's sidebar names it (`group:<id>`). */
export const sectorPart = (sectorId: string) => `group:${sectorId}`;

/**
 * The sectors with an agent the list shows, in the workspace's order: a sector of nobody the person sees has no chip
 * and no part. `rows` are the list's conversations (`useLabSource`).
 */
export function sectorsShown<S extends Sector>(sectors: readonly S[], rows: readonly ConversationRow[]): S[] {
  const keys = rows.flatMap((r) => {
    const key = labKeyOf(r);
    return key ? [{ key, name: "", at: null }] : [];
  });
  return sectorsWith(sectors, keys);
}

/** The sector a chip stands for, among the ones shown; null for Todas, Não lidas, a category, or a sector gone. */
export function openSectorOf<S extends Sector>(tab: string | null, sectors: readonly S[]): S | null {
  const id = tab ? sectorOfTab(tab) : null;
  return id ? (sectors.find((s) => s.id === id) ?? null) : null;
}

/**
 * Todas in parts: each sector with its rows (newest first, as they came), then the rest. Null where the list stays one
 * list: no sector has a row in it.
 */
export function labParts<S extends Sector>(
  rows: readonly LabRow[],
  sectors: readonly S[],
): { sectors: { sector: S; rows: LabRow[] }[]; rest: LabRow[] } | null {
  const grouped = bySector(rows, sectors);
  return grouped.sectors.length > 0 ? grouped : null;
}
