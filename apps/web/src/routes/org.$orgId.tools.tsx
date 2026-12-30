import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { useNavDrawer } from "@/components/NavDrawer";
import { MorePage } from "@/pages/MorePage";
import { ToolsPage } from "@/pages/ToolsPage";

/**
 * Ferramentas (docs/adr/doug-0055-redesign-vidro.md): every tool of the workspace as a tile. On a phone browser, Mais:
 * the tools and every setting (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30).
 */
export const Route = createFileRoute("/org/$orgId/tools")({
  component: function Tools() {
    const phone = useNavDrawer()?.mobileWeb;
    return <Main>{phone ? <MorePage /> : <ToolsPage />}</Main>;
  },
});
