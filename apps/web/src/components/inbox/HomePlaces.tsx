import { labShape } from "@contobot/client/boot";
import { Suspense } from "react";
import { useOrg } from "@/components/org-context";
import { allReady, readyLazy } from "@/lib/ready-lazy";

const LazyHomePage = readyLazy(() => import("@/pages/HomePage").then((m) => ({ default: m.HomePage })));
const LazyLabHome = readyLazy(() => import("@/pages/LabHome").then((m) => ({ default: m.LabHome })));

/** The summary's file here, or null when it already is. */
export const summaryReady = (membership: Parameters<typeof labShape>[0]) =>
  allReady([(labShape(membership) ? LazyLabHome : LazyHomePage).ready()]);

/**
 * What waits on me, what my agents are doing, my widgets (ADR 0108, ADR 0135): Início on a computer, Resumo in a
 * phone's and a tablet's menu. The lab's "Esperando por você" (docs/adr/doug-0045-simple-mode.md, addendum
 * 2026-11-26); Modo Dev keeps the full Início.
 */
export function Summary() {
  const { org } = useOrg();
  const Page = labShape(org) ? LazyLabHome : LazyHomePage;
  return (
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  );
}
