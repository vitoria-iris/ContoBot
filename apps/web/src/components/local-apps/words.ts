import { errorText } from "@contobot/client/lib/errors";
import { brandWords } from "@contobot/i18n/brand";
import { useTranslation } from "react-i18next";

/**
 * Copy for Mini-apps (docs/adr/doug-0133-mini-apps.md), in Portuguese and English with English fallback.
 * All user-facing strings keep the ContoBot brand and avoid semicolons.
 */
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const en = {
  title: "Mini-apps",
  subtitle: "Interactive tools saved from chat pages and ready-made workspace templates",
  saveAsApp: "Save as app",
  saving: "Saving...",
  openApp: "Open app",
  openInWorkspace: "Open",
  openWindow: "Open in window",
  openChat: "Go to chat",
  back: "Mini-apps",
  rename: "Rename",
  renameHint: "Click to rename",
  saveName: "Save name",
  savedName: "Name updated",
  remove: "Remove",
  removed: (name: string) => `${name} removed`,
  undo: "Undo",
  restored: "App restored",
  installApp: "Install app",
  uninstallApp: "Uninstall app",
  installed: "App installed in applications",
  uninstalled: "App uninstalled from applications",
  addToDesktop: "Add to Desktop",
  removeFromDesktop: "Remove from Desktop",
  addedToDesktop: "Shortcut added to Desktop",
  removedFromDesktop: "Shortcut removed from Desktop",
  search: "Search mini-apps",
  clearSearch: "Clear search",
  filterLabel: "Filter mini-apps",
  sortLabel: "Sort mini-apps",
  sort: {
    recent: "Recent",
    name: "Name A–Z",
  },
  sections: {
    saved: "Saved by your team",
    samples: "Ready-made templates",
    samplesHint: "Sample data",
    savedCount: (n: number) => plural(n, "app", "apps"),
    samplesCount: (n: number) => plural(n, "template", "templates"),
  },
  cta: {
    title: "Create an app from chat",
    text: "When an agent builds a calculator or dashboard in HTML, click Save as app.",
  },
  moreActions: "More actions",
  tabs: {
    all: "All",
    saved: "Saved",
    samples: "Samples",
  },
  badges: {
    sample: "Sample",
    saved: "Saved",
    pinned: "Pinned",
    installed: "Installed",
    desktop: "Desktop",
    readsOnly: "Read-only",
    savesState: "Saves data",
  },
  empty: {
    allTitle: "No mini-apps yet",
    allText: "Save any HTML page or interactive block from chat as its own app.",
    filteredTitle: "Nothing found",
    filteredText: "Try another word or clear the filters.",
    reset: "Clear filters",
  },
  versions: {
    label: "Version",
    latest: "Latest",
    revision: (rev: number) => `v${rev}`,
    pin: "Pin this version",
    unpin: "Follow latest",
    pinnedToast: (rev: number) => `Pinned to v${rev}`,
    unpinnedToast: "Following latest version",
  },
  connectors: {
    label: (n: number) => plural(n, "connector", "connectors"),
    title: "Connected apps available",
  },
  preview: {
    ledger: { kpi: "Monthly flow", tag: "Finance" },
    cohorts: { kpi: "Client margin", tag: "Margin" },
    fleet: { kpi: "Monthly checklist", tag: "Obligations" },
    bigtable: { kpi: "Client directory", tag: "Directory" },
    saved: { tag: "Saved app" },
  },
  frame: {
    loading: "Loading mini-app...",
    failed: "Could not load this mini-app.",
    sourceDeleted: "The original chat block was deleted, but this saved copy keeps running.",
    notFoundTitle: "Mini-app not found",
    notFoundText: "It may have been removed from this workspace.",
    backToApps: "See mini-apps",
    disabledTitle: "Mini-apps are turned off",
    disabledText: "This server does not have installable mini-apps enabled.",
  },
  meta: {
    sample: "Workspace template",
    count: (n: number) => plural(n, "mini-app", "mini-apps"),
  },
};

const pt: typeof en = {
  title: "Mini-apps",
  subtitle: "Ferramentas interativas salvas das conversas e modelos prontos do espaço",
  saveAsApp: "Salvar como app",
  saving: "Salvando...",
  openApp: "Abrir app",
  openInWorkspace: "Abrir",
  openWindow: "Abrir em janela",
  openChat: "Ir para o chat",
  back: "Mini-apps",
  rename: "Renomear",
  renameHint: "Clique para renomear",
  saveName: "Salvar nome",
  savedName: "Nome atualizado",
  remove: "Remover",
  removed: (name: string) => `${name} removido`,
  undo: "Desfazer",
  restored: "App restaurado",
  installApp: "Instalar app",
  uninstallApp: "Desinstalar app",
  installed: "App instalado nos aplicativos",
  uninstalled: "App removido dos aplicativos",
  addToDesktop: "Adicionar à Área de Trabalho",
  removeFromDesktop: "Remover da Área de Trabalho",
  addedToDesktop: "Atalho criado na Área de Trabalho",
  removedFromDesktop: "Atalho removido da Área de Trabalho",
  search: "Buscar mini-apps",
  clearSearch: "Limpar busca",
  filterLabel: "Filtrar mini-apps",
  sortLabel: "Ordenar mini-apps",
  sort: {
    recent: "Recentes",
    name: "Nome A–Z",
  },
  sections: {
    saved: "Salvos pela equipe",
    samples: "Modelos prontos",
    samplesHint: "Dados fictícios",
    savedCount: (n: number) => plural(n, "app", "apps"),
    samplesCount: (n: number) => plural(n, "modelo", "modelos"),
  },
  cta: {
    title: "Crie um app a partir do chat",
    text: "Quando um agente gerar uma calculadora ou painel em HTML, clique em Salvar como app.",
  },
  moreActions: "Mais ações",
  tabs: {
    all: "Todos",
    saved: "Salvos",
    samples: "Exemplos",
  },
  badges: {
    sample: "Exemplo",
    saved: "Salvo",
    pinned: "Fixada",
    installed: "Instalado",
    desktop: "Área de Trabalho",
    readsOnly: "Somente leitura",
    savesState: "Salva dados",
  },
  empty: {
    allTitle: "Nenhum mini-app ainda",
    allText: "Salve qualquer página HTML ou bloco interativo do chat como um app próprio.",
    filteredTitle: "Nada encontrado",
    filteredText: "Tente outra palavra ou limpe os filtros.",
    reset: "Limpar filtros",
  },
  versions: {
    label: "Versão",
    latest: "Mais recente",
    revision: (rev: number) => `v${rev}`,
    pin: "Fixar nesta versão",
    unpin: "Seguir mais recente",
    pinnedToast: (rev: number) => `Fixado na v${rev}`,
    unpinnedToast: "Seguindo a versão mais recente",
  },
  connectors: {
    label: (n: number) => plural(n, "conector", "conectores"),
    title: "Apps conectados disponíveis",
  },
  preview: {
    ledger: { kpi: "Fluxo mensal", tag: "Financeiro" },
    cohorts: { kpi: "Margem por cliente", tag: "Margem" },
    fleet: { kpi: "Checklist do mês", tag: "Obrigações" },
    bigtable: { kpi: "Carteira ativa", tag: "Diretório" },
    saved: { tag: "App salvo" },
  },
  frame: {
    loading: "Carregando mini-app...",
    failed: "Não foi possível carregar este mini-app.",
    sourceDeleted: "O bloco original do chat foi excluído, mas esta cópia salva continua funcionando.",
    notFoundTitle: "Mini-app não encontrado",
    notFoundText: "Ele pode ter sido removido deste workspace.",
    backToApps: "Ver mini-apps",
    disabledTitle: "Mini-apps desativados",
    disabledText: "Este servidor não está com os mini-apps instaláveis habilitados.",
  },
  meta: {
    sample: "Modelo do workspace",
    count: (n: number) => plural(n, "mini-app", "mini-apps"),
  },
};

export type LocalAppsWords = typeof en;

export function localAppsWords(lang?: string): LocalAppsWords {
  return brandWords(lang?.toLowerCase().startsWith("pt") ? pt : en);
}

/** Mini-apps copy resolved from the active i18next language. */
export function useLocalAppsWords(): LocalAppsWords {
  const { i18n } = useTranslation();
  return localAppsWords(i18n.language);
}

/** Maps an API/RPC error to localized user-facing copy. */
export function useLocalAppError(): (error: unknown) => string {
  const { t } = useTranslation();
  return (error: unknown) => errorText(t, error);
}
