import { describe, expect, test } from "bun:test";
import { SETTINGS_SECTION_IDS } from "../../../apps/web/src/pages/settings-route";
import { resolveTeamSettingsGroups, TEAM_SETTINGS_GROUPS, teamSettingsGroupOf } from "../src/lib/settings-nav";
import { normalizeSearchText, SETTINGS_SEARCH_ITEMS, searchSettingsAndAgents } from "../src/lib/settings-search";

const NAMES: Record<string, string> = {
  start: "Geral",
  general: "Empresa",
  privacy: "Privacidade",
  account: "Você",
  notifications: "Notificações",
  approvals: "Pedidos de autorização",
  download: "Apps do ContoBot",
  support: "Suporte",
  about: "Sobre o ContoBot",
  governance: "Regras do time",
  access: "Agentes e acesso",
  skills: "Habilidades",
  usage: "Modelos de IA",
  voice: "Voz",
  billing: "Plano e cobrança",
  connectors: "Apps e integrações",
  integrations: "Integrações",
  apps: "Apps de IA",
  mcps: "MCPs das CLIs",
  portal: "Clientes do portal",
  devices: "Dispositivos",
  members: "Pessoas",
  invites: "Convites",
  roles: "Cargos",
  media: "GIFs e figurinhas",
  storage: "Seus dados",
  vault: "Senhas e acessos",
  import: "Importar e exportar",
  developer: "Avançado",
  audit: "Histórico",
  companies: "Pedidos de empresas",
};

const ITEMS: Record<string, string> = {
  "instinct.title": "Modo Instinto",
  "captcha.title": "Captchas",
  "places.settings.devMode": "Modo Dev",
  "settings.keysTitle": "Chaves de API",
  "settings.defaultBudgetTitle": "Orçamento padrão",
};

const t = (key: string) => ITEMS[key] ?? "";
const groupLabel = (id: string) => NAMES[id] ?? id;
const sectionLabel = (id: string) => NAMES[id] ?? id;
const sectionText = () => "";

describe("31 sections → 9 lean pages mapping", () => {
  test("every single one of the 31 current sections is mapped exactly once", () => {
    const mapped = TEAM_SETTINGS_GROUPS.flatMap((g) => g.sections);
    expect(new Set(mapped).size).toBe(mapped.length);
    expect(mapped.sort()).toEqual([...SETTINGS_SECTION_IDS].sort());
    expect(SETTINGS_SECTION_IDS.length).toBe(31);
  });

  test("without billing, a full team owner gets exactly 9 pages", () => {
    const open = SETTINGS_SECTION_IDS.filter((id) => id !== "billing");
    const groups = resolveTeamSettingsGroups(open);
    expect(groups.map((g) => g.id)).toEqual([
      "start",
      "account",
      "governance",
      "usage",
      "connectors",
      "devices",
      "members",
      "storage",
      "developer",
    ]);
    expect(groups.length).toBe(9);
  });

  test("every section id is present in SETTINGS_SEARCH_ITEMS", () => {
    const searchable = new Set(SETTINGS_SEARCH_ITEMS.map((item) => item.section));
    for (const id of SETTINGS_SECTION_IDS) {
      expect(searchable.has(id)).toBe(true);
      expect(teamSettingsGroupOf(id)).not.toBeNull();
    }
  });

  test("member without governance/storage keeps Regras do time (skills) and Seus dados (vault)", () => {
    const memberOpen = [
      "start",
      "account",
      "notifications",
      "approvals",
      "download",
      "about",
      "skills",
      "usage",
      "connectors",
      "apps",
      "mcps",
      "devices",
      "members",
      "vault",
      "developer",
    ];
    const groups = resolveTeamSettingsGroups(memberOpen);
    const byId = new Map(groups.map((g) => [g.id, g]));
    expect(byId.get("governance")?.entry).toBe("skills");
    expect(byId.get("storage")?.entry).toBe("vault");
  });
});

describe("searchSettingsAndAgents", () => {
  const all = new Set<string>(SETTINGS_SECTION_IDS);
  const agents = [
    { id: "a1", name: "Ada", role: "Engenharia" },
    { id: "a2", name: "Breno Conteúdo", role: "Redação" },
    { id: "a3", name: "Clara Antiga", role: "Design", former: true },
  ];

  test("normalizes accents and case", () => {
    expect(normalizeSearchText("  Conteúdo   PADRÃO ")).toBe("conteudo padrao");
  });

  test("finds AI models when searching 'modelo'", () => {
    const res = searchSettingsAndAgents({
      query: "modelo",
      allowedSections: all,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(res.settings[0]?.section).toBe("usage");
  });

  test("finds budget/limits when searching 'limite'", () => {
    const res = searchSettingsAndAgents({
      query: "limite",
      allowedSections: all,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(res.settings.some((s) => s.section === "usage")).toBe(true);
  });

  test("finds settings by accent-insensitive word ('orcamento', 'voce')", () => {
    const b = searchSettingsAndAgents({
      query: "orcamento",
      allowedSections: all,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(b.settings.some((s) => s.id === "item-budget")).toBe(true);
    const y = searchSettingsAndAgents({
      query: "voce",
      allowedSections: all,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(y.settings[0]?.section).toBe("account");
  });

  test("finds active agents by name and excludes former agents", () => {
    const ada = searchSettingsAndAgents({
      query: "ada",
      allowedSections: all,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(ada.agents.map((h) => h.agent.name)).toEqual(["Ada"]);

    const breno = searchSettingsAndAgents({
      query: "conteudo",
      allowedSections: all,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(breno.agents.map((h) => h.agent.name)).toEqual(["Breno Conteúdo"]);

    const clara = searchSettingsAndAgents({
      query: "clara",
      allowedSections: all,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(clara.agents).toEqual([]);
  });

  test("filters out settings the viewer may not open", () => {
    const restricted = new Set(["account", "usage", "devices"]);
    const res = searchSettingsAndAgents({
      query: "auditoria",
      allowedSections: restricted,
      agents,
      t,
      groupLabel,
      sectionLabel,
      sectionText,
    });
    expect(res.settings).toEqual([]);
  });
});
