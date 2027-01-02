/**
 * Shared pure search over settings sections, common in-page setting items, and workspace agents.
 * Used by both web and mobile Settings pages so words like "modelo", "limite", or an agent's name
 * always return the same ranked, permission-filtered results.
 */

export interface SettingsSearchItem {
  id: string;
  /** Settings section id this result opens. Always checked against the viewer's allowed sections. */
  section: string;
  /** Parent team settings group id (matches `TEAM_SETTINGS_GROUPS[].id`). */
  group: string;
  /** Optional anchor hash inside the target section (e.g. "keys", "sec-captcha"). */
  hash?: string;
  /** Optional i18n key for an item inside a section; when omitted, the section's own name is used. */
  labelKey?: string;
  /** Search synonyms (pt-BR + EN + technical acronyms). Localized titles/descriptions are also always matched. */
  terms?: readonly string[];
}

export interface SearchableAgent {
  id: string;
  name: string;
  role?: string | null;
  /** Truthy when the agent is archived/deleted (e.g. `boolean` or `"archived" | "deleted"`). */
  former?: boolean | string | null | undefined;
}

export interface SettingsSearchHit {
  id: string;
  section: string;
  group: string;
  hash?: string;
  label: string;
  /** Short context line (e.g. the parent page name, or section name for an in-page item). */
  context: string;
  score: number;
}

export interface AgentSearchHit {
  agent: SearchableAgent;
  score: number;
}

export interface SettingsSearchResults {
  settings: SettingsSearchHit[];
  agents: AgentSearchHit[];
}

/** Accent-insensitive, lowercased, whitespace-collapsed normalization for matching. */
export function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Every searchable settings section (all 31) plus high-value in-page items people look for by word.
 * Ordering within the same score tier follows this list (most common pages first).
 */
export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  // Geral
  {
    id: "start",
    section: "start",
    group: "start",
    terms: ["geral", "general", "empresa", "company", "workspace", "inicio", "basico", "tema", "theme", "notificacoes"],
  },
  {
    id: "general",
    section: "general",
    group: "start",
    terms: [
      "empresa",
      "company",
      "workspace",
      "nome",
      "name",
      "logo",
      "fuso",
      "horario",
      "timezone",
      "utc",
      "contexto",
      "context",
      "memoria",
      "memory",
      "lider",
      "atualizacao",
      "update",
      "telemetria",
      "telemetry",
      "apagar",
      "excluir",
      "recomecar",
      "delete",
      "reset",
    ],
  },
  {
    id: "item-instinct",
    section: "general",
    group: "start",
    labelKey: "instinct.title",
    terms: ["instinto", "instinct", "compra", "limite", "limit", "orcamento", "budget", "automatico"],
  },
  {
    id: "item-captcha",
    section: "general",
    group: "start",
    hash: "sec-captcha",
    labelKey: "captcha.title",
    terms: ["captcha"],
  },
  {
    id: "item-devmode",
    section: "start",
    group: "start",
    labelKey: "places.settings.devMode",
    terms: ["dev", "modo dev", "avancado", "advanced"],
  },
  {
    id: "privacy",
    section: "privacy",
    group: "start",
    terms: ["privacidade", "privacy", "rota", "route", "ia", "modelo", "model", "decisao", "provedor"],
  },
  // Você
  {
    id: "account",
    section: "account",
    group: "account",
    terms: [
      "voce",
      "you",
      "perfil",
      "profile",
      "conta",
      "account",
      "tema",
      "theme",
      "escuro",
      "dark",
      "claro",
      "light",
      "automatico",
      "idioma",
      "language",
      "fuso",
      "timezone",
      "densidade",
      "atividade",
      "sair",
    ],
  },
  {
    id: "notifications",
    section: "notifications",
    group: "account",
    terms: ["notificacoes", "notifications", "aviso", "avisos", "alerta", "alerts", "push", "sino", "bell", "som"],
  },
  {
    id: "approvals",
    section: "approvals",
    group: "account",
    terms: ["aprovacao", "aprovacoes", "approval", "autorizacao", "delegar", "delegate", "substituto", "cover"],
  },
  {
    id: "download",
    section: "download",
    group: "account",
    terms: [
      "baixar",
      "download",
      "instalar",
      "mac",
      "windows",
      "desktop",
      "celular",
      "mobile",
      "iphone",
      "android",
      "app",
    ],
  },
  {
    id: "support",
    section: "support",
    group: "account",
    terms: ["suporte", "support", "ajuda", "help", "email", "whatsapp"],
  },
  {
    id: "about",
    section: "about",
    group: "account",
    terms: ["sobre", "about", "agpl", "licenca", "license", "versao", "version", "codigo", "source"],
  },
  // Regras do time
  {
    id: "governance",
    section: "governance",
    group: "governance",
    terms: [
      "regras",
      "rules",
      "time",
      "team",
      "governanca",
      "governance",
      "guardrails",
      "politica",
      "policy",
      "pausar",
      "kill switch",
    ],
  },
  {
    id: "access",
    section: "access",
    group: "governance",
    terms: ["acesso", "access", "permissao", "permissoes", "permission", "ferramenta", "tool", "agentes", "matriz"],
  },
  {
    id: "skills",
    section: "skills",
    group: "governance",
    terms: ["habilidade", "habilidades", "skill", "skills", "playbook", "github", "biblioteca"],
  },
  // Modelos de IA
  {
    id: "usage",
    section: "usage",
    group: "usage",
    terms: [
      "modelo",
      "modelos",
      "model",
      "models",
      "ia",
      "ai",
      "uso",
      "usage",
      "gasto",
      "spend",
      "custo",
      "cost",
      "limite",
      "limites",
      "limit",
      "limits",
      "orcamento",
      "budget",
      "cota",
      "quota",
      "token",
      "tokens",
      "api",
      "chave",
      "chaves",
      "openai",
      "claude",
      "anthropic",
      "gemini",
      "ip fixo",
      "carteira",
      "wallet",
    ],
  },
  {
    id: "item-keys",
    section: "usage",
    group: "usage",
    hash: "keys",
    labelKey: "settings.keysTitle",
    terms: [
      "chave",
      "chaves",
      "key",
      "keys",
      "api",
      "provedor",
      "provider",
      "openai",
      "anthropic",
      "claude",
      "gemini",
      "openrouter",
      "endpoint",
    ],
  },
  {
    id: "item-budget",
    section: "usage",
    group: "usage",
    hash: "sec-default-budget",
    labelKey: "settings.defaultBudgetTitle",
    terms: [
      "limite",
      "limites",
      "limit",
      "limits",
      "orcamento",
      "budget",
      "teto",
      "cap",
      "cota",
      "quota",
      "usd",
      "padrao",
    ],
  },
  {
    id: "voice",
    section: "voice",
    group: "usage",
    terms: ["voz", "voice", "audio", "mic", "microfone", "ligacao", "call", "gpt-live", "tts", "stt", "elevenlabs"],
  },
  // Plano e cobrança
  {
    id: "billing",
    section: "billing",
    group: "billing",
    terms: ["plano", "plan", "cobranca", "billing", "fatura", "invoice", "cartao", "card", "assinatura", "stripe"],
  },
  // Apps e integrações
  {
    id: "connectors",
    section: "connectors",
    group: "connectors",
    terms: [
      "app",
      "apps",
      "conectado",
      "conector",
      "connector",
      "mcp",
      "oauth",
      "composio",
      "integracao",
      "slack",
      "gmail",
      "github",
      "notion",
    ],
  },
  {
    id: "integrations",
    section: "integrations",
    group: "connectors",
    terms: ["integracao", "integracoes", "integration", "bot", "bots", "canal", "webhook", "api"],
  },
  {
    id: "apps",
    section: "apps",
    group: "connectors",
    terms: ["app", "apps", "ia", "claude", "cursor", "codex", "token", "mcp"],
  },
  {
    id: "mcps",
    section: "mcps",
    group: "connectors",
    terms: ["mcp", "mcps", "cli", "clis"],
  },
  {
    id: "portal",
    section: "portal",
    group: "connectors",
    terms: ["portal", "cliente", "clientes", "client", "link"],
  },
  // Dispositivos
  {
    id: "devices",
    section: "devices",
    group: "devices",
    terms: [
      "dispositivo",
      "dispositivos",
      "device",
      "computador",
      "computer",
      "maquina",
      "machine",
      "runner",
      "mac",
      "linux",
      "windows",
      "celular",
      "iphone",
      "android",
      "phone",
      "parear",
    ],
  },
  // Pessoas
  {
    id: "members",
    section: "members",
    group: "members",
    terms: ["pessoas", "people", "membros", "members", "time", "team", "equipe", "usuarios", "users"],
  },
  {
    id: "invites",
    section: "invites",
    group: "members",
    terms: ["convite", "convites", "invite", "invites", "convidar", "link", "email"],
  },
  {
    id: "roles",
    section: "roles",
    group: "members",
    terms: ["cargo", "cargos", "role", "roles", "permissao", "permission", "admin", "administrador"],
  },
  {
    id: "media",
    section: "media",
    group: "members",
    terms: ["gif", "gifs", "figurinha", "figurinhas", "sticker", "stickers", "midia", "tenor", "giphy"],
  },
  // Seus dados
  {
    id: "storage",
    section: "storage",
    group: "storage",
    terms: [
      "dados",
      "data",
      "armazenamento",
      "storage",
      "arquivo",
      "arquivos",
      "files",
      "s3",
      "r2",
      "bucket",
      "drive",
      "disco",
    ],
  },
  {
    id: "vault",
    section: "vault",
    group: "storage",
    terms: ["cofre", "vault", "senha", "senhas", "password", "secret", "segredo", "login", "chave", "key", "env"],
  },
  {
    id: "import",
    section: "import",
    group: "storage",
    terms: ["importar", "import", "exportar", "export", "backup", "json", "zip", "dados"],
  },
  // Avançado
  {
    id: "developer",
    section: "developer",
    group: "developer",
    terms: ["avancado", "advanced", "desenvolvedor", "developer", "tecnico", "webhook", "api", "mcp", "cli"],
  },
  {
    id: "audit",
    section: "audit",
    group: "developer",
    terms: ["historico", "history", "auditoria", "audit", "log", "logs", "registro", "atividade"],
  },
  {
    id: "companies",
    section: "companies",
    group: "developer",
    terms: ["pedidos", "empresas", "leads", "requests"],
  },
];

function scoreTokens(primary: string, secondary: string, tokens: readonly string[]): number {
  if (tokens.length === 0) return 0;
  const hay = `${primary} ${secondary}`;
  for (const tok of tokens) {
    if (!hay.includes(tok)) return 0;
  }
  const joined = tokens.join(" ");
  if (primary === joined) return 100;
  if (primary.startsWith(joined)) return 80;
  if (tokens.every((tok) => primary.includes(tok))) return 60;
  if (primary.includes(tokens[0] ?? "")) return 40;
  return 20;
}

export function searchSettingsAndAgents<A extends SearchableAgent>({
  query,
  allowedSections,
  agents,
  t,
  groupLabel,
  sectionLabel,
  sectionText,
}: {
  query: string;
  /** Section ids the viewer may open on this server/platform. */
  allowedSections: ReadonlySet<string>;
  /** Workspace agents (former agents are automatically excluded). */
  agents: readonly A[];
  /** Translator returning `""` or the key itself when a key is absent. */
  t: (key: string, opts: { defaultValue: string }) => string;
  groupLabel: (groupId: string) => string;
  sectionLabel: (sectionId: string) => string;
  sectionText: (sectionId: string) => string;
}): SettingsSearchResults {
  const norm = normalizeSearchText(query);
  if (!norm) return { settings: [], agents: [] };
  const tokens = norm.split(" ").filter(Boolean);

  const settingsHits: (SettingsSearchHit & { order: number })[] = [];
  SETTINGS_SEARCH_ITEMS.forEach((item, order) => {
    if (!allowedSections.has(item.section)) return;
    const rawLabel = item.labelKey ? t(item.labelKey, { defaultValue: "" }) : sectionLabel(item.section);
    if (!rawLabel || rawLabel === item.labelKey) return;
    const group = groupLabel(item.group);
    const secName = sectionLabel(item.section);
    const desc = item.labelKey ? secName : sectionText(item.section);
    const terms = item.terms ? item.terms.join(" ") : "";

    const primary = normalizeSearchText(rawLabel);
    const secondary = normalizeSearchText(`${group} ${secName} ${desc} ${terms}`);
    const score = scoreTokens(primary, secondary, tokens);
    if (score === 0) return;

    const context = item.labelKey
      ? group === secName
        ? group
        : `${group} · ${secName}`
      : group !== rawLabel
        ? group
        : desc;

    settingsHits.push({
      id: item.id,
      section: item.section,
      group: item.group,
      ...(item.hash ? { hash: item.hash } : {}),
      label: rawLabel,
      context,
      score,
      order,
    });
  });

  settingsHits.sort((a, b) => b.score - a.score || a.order - b.order);

  const agentHits: (AgentSearchHit & { name: string })[] = [];
  for (const agent of agents) {
    if (agent.former) continue;
    const primary = normalizeSearchText(agent.name);
    const secondary = normalizeSearchText(agent.role ?? "");
    const score = scoreTokens(primary, secondary, tokens);
    if (score === 0) continue;
    agentHits.push({ agent, score, name: primary });
  }
  agentHits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  return {
    settings: settingsHits.map(({ order: _order, ...hit }) => hit),
    agents: agentHits.map(({ agent, score }) => ({ agent, score })),
  };
}
