import { and, type Database, eq, inArray, schema } from "@contobot/db";
import cashFlowHtml from "./starters/cash-flow.html" with { type: "text" };
import clientListHtml from "./starters/client-list.html" with { type: "text" };
import clientMarginHtml from "./starters/client-margin.html" with { type: "text" };
import obligationsHtml from "./starters/obligations.html" with { type: "text" };

const { localApps, localAppVersions, localAppRemovedStarters } = schema;

/**
 * Built-in starter sample Mini-Apps seeded once per workspace and remembered permanently if removed: pages in
 * Portuguese for an accounting office, with made-up data. The ids are the first samples' own, so a workspace that
 * removed one keeps it removed, and one that still has it gets today's page in its place (`refreshStarters`).
 * The seeding is adapted from OpenMausBot (`server/local-apps/starters.ts`, Copyright 2026 Milind Soni and OpenMausBot contributors,
 * Apache-2.0).
 */

export interface StarterAppDef {
  id: string;
  name: string;
  description: string;
  html: string;
}

// Bun types `.html` imports as HTMLBundle in TS; `with { type: "text" }` evaluates to string at runtime.
const htmlText = (mod: unknown) => String(mod);

export const STARTER_APPS: readonly StarterAppDef[] = [
  {
    id: "la_starter_ledger__",
    name: "Fluxo de caixa",
    description: "Entradas, saídas e saldo por mês, com gráfico comparativo e dados fictícios",
    html: htmlText(cashFlowHtml),
  },
  {
    id: "la_starter_cohorts_",
    name: "Rentabilidade por cliente",
    description: "Honorário, horas e margem por cliente com barras visuais e dados fictícios",
    html: htmlText(clientMarginHtml),
  },
  {
    id: "la_starter_fleet___",
    name: "Painel de obrigações",
    description: "Obrigações do mês por cliente, progresso da equipe e situação com dados fictícios",
    html: htmlText(obligationsHtml),
  },
  {
    id: "la_starter_bigtable",
    name: "Carteira de clientes",
    description: "Diretório com busca, distribuição por regime tributário e dados fictícios",
    html: htmlText(clientListHtml),
  },
];

/** The names the samples had before: a sample still under one takes its new name, a renamed one keeps the person's. */
const FORMER_NAMES = ["Ledger", "Cohort Studio", "Fleet Telemetry", "BigTable"];

const STARTER_IDS = new Set(STARTER_APPS.map((s) => s.id));

export const isStarterAppId = (id: string) => STARTER_IDS.has(id);

/** Gives a sample seeded by an earlier version today's page. Its description says which page it holds. */
async function refreshStarters(
  db: Database,
  orgId: string,
  rows: Pick<typeof localApps.$inferSelect, "id" | "name" | "manifest">[],
) {
  for (const starter of STARTER_APPS) {
    const row = rows.find((r) => r.id === starter.id);
    if (!row || row.manifest?.description === starter.description) continue;
    await db.transaction(async (tx) => {
      await tx
        .update(localApps)
        .set({
          name: FORMER_NAMES.includes(row.name) ? starter.name : row.name,
          manifest: { description: starter.description, uses: [] },
        })
        .where(and(eq(localApps.orgId, orgId), eq(localApps.id, starter.id)));
      await tx
        .update(localAppVersions)
        .set({ html: starter.html })
        .where(and(eq(localAppVersions.orgId, orgId), eq(localAppVersions.appId, starter.id)));
    });
  }
}

/**
 * Ensures any starter apps not previously removed by `orgId` exist in the workspace.
 * Safe under concurrent requests (uses `onConflictDoNothing`).
 */
export async function ensureStarterApps(db: Database, orgId: string): Promise<void> {
  const starterIds = STARTER_APPS.map((s) => s.id);
  const [removedRows, existingRows] = await Promise.all([
    db
      .select({ starterId: localAppRemovedStarters.starterId })
      .from(localAppRemovedStarters)
      .where(and(eq(localAppRemovedStarters.orgId, orgId), inArray(localAppRemovedStarters.starterId, starterIds))),
    db
      .select({ id: localApps.id, name: localApps.name, manifest: localApps.manifest })
      .from(localApps)
      .where(and(eq(localApps.orgId, orgId), inArray(localApps.id, starterIds))),
  ]);
  await refreshStarters(db, orgId, existingRows);

  const removed = new Set(removedRows.map((r) => r.starterId));
  const existing = new Set(existingRows.map((r) => r.id));
  const missing = STARTER_APPS.filter((s) => !removed.has(s.id) && !existing.has(s.id));
  if (missing.length === 0) return;

  await db.transaction(async (tx) => {
    for (const starter of missing) {
      const inserted = await tx
        .insert(localApps)
        .values({
          orgId,
          id: starter.id,
          name: starter.name,
          sample: true,
          manifest: { description: starter.description, uses: [] },
        })
        .onConflictDoNothing({ target: [localApps.orgId, localApps.id] })
        .returning({ id: localApps.id });

      if (inserted.length === 0) continue;

      await tx
        .insert(localAppVersions)
        .values({
          orgId,
          appId: starter.id,
          rev: 1,
          html: starter.html,
          sourceVersion: null,
          uses: [],
        })
        .onConflictDoNothing({ target: [localAppVersions.orgId, localAppVersions.appId, localAppVersions.rev] });
    }
  });
}
