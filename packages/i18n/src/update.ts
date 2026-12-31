import { BRAND_NAME } from "./brand";
import { appLocale } from "./locale";

/** Also read by Electron before the first window has loaded its translations. */
const words = {
  "pt-BR": {
    look: `Atualizar o ${BRAND_NAME}…`,
    continuous: "Receber todas as atualizações (versão contínua)",
    offer: `Atualizar o ${BRAND_NAME} pelo GitHub?`,
    installed: (version: string) => `${BRAND_NAME} atualizado para a versão ${version}`,
    current: (version: string) => `Seu ${BRAND_NAME} já está atualizado (versão ${version}).`,
    previous: (version: string) => `Versão anterior · ${version}`,
    failed: "A atualização não foi concluída",
    restored: (version: string) =>
      `A nova versão não abriu. O ${BRAND_NAME} voltou para a versão ${version} e manteve seus dados.`,
    restart: "Conclua as tarefas abertas. O app fará backup e reiniciará em alguns minutos.",
    working:
      "Há agente trabalhando neste computador. O app faz backup e reinicia em alguns minutos, e atualizar agora interrompe o trabalho.",
    maybeWorking:
      "Não deu para saber se há agente trabalhando neste computador. O app faz backup e reinicia em alguns minutos, e atualizar agora pode interromper o trabalho.",
    ready: `Atualização do ${BRAND_NAME} pronta`,
    waiting: "O app reinicia quando os agentes terminarem.",
    cancel: "Cancelar",
    update: "Atualizar",
    anyway: "Atualizar assim mesmo",
    details: "Ver detalhes",
    maintenance: "Manutenção do app",
    new: "Novidades",
    better: "Melhorias",
    fixed: "Correções",
    topics: {
      meetings: "Reuniões",
      calls: "Chamadas de voz",
      browser: "Navegador dos agentes",
      search: "Busca",
      messages: "Mensagens",
      files: "Arquivos",
      tasks: "Tarefas",
      alerts: "Notificações",
      agents: "Agentes",
      login: "Acesso à conta",
      settings: "Configurações",
      updates: "Atualizações",
      routines: "Rotinas",
    },
  },
  en: {
    look: `Update ${BRAND_NAME}…`,
    continuous: "Get every update (continuous version)",
    offer: `Update ${BRAND_NAME} from GitHub?`,
    installed: (version: string) => `${BRAND_NAME} updated to version ${version}`,
    current: (version: string) => `${BRAND_NAME} is up to date (version ${version}).`,
    previous: (version: string) => `Previous version · ${version}`,
    failed: "The update didn’t finish",
    restored: (version: string) =>
      `The new version didn’t open. ${BRAND_NAME} went back to version ${version} and kept your data.`,
    restart: "Finish any open tasks. The app will back up your data and restart in a few minutes.",
    working:
      "An agent is working on this computer. The app backs up your data and restarts in a few minutes, and updating now interrupts the work.",
    maybeWorking:
      "Couldn’t tell whether an agent is working on this computer. The app backs up your data and restarts in a few minutes, and updating now may interrupt the work.",
    ready: `${BRAND_NAME} update ready`,
    waiting: "The app restarts once the agents finish.",
    cancel: "Cancel",
    update: "Update",
    anyway: "Update anyway",
    details: "View details",
    maintenance: "App maintenance",
    new: "What’s new",
    better: "Improvements",
    fixed: "Fixes",
    topics: {
      meetings: "Meetings",
      calls: "Voice calls",
      browser: "Agent browser",
      search: "Search",
      messages: "Messages",
      files: "Files",
      tasks: "Tasks",
      alerts: "Notifications",
      agents: "Agents",
      login: "Account access",
      settings: "Settings",
      updates: "Updates",
      routines: "Routines",
    },
  },
  es: {
    look: `Actualizar ${BRAND_NAME}…`,
    continuous: "Recibir todas las actualizaciones (versión continua)",
    offer: `¿Actualizar ${BRAND_NAME} desde GitHub?`,
    installed: (version: string) => `${BRAND_NAME} se actualizó a la versión ${version}`,
    current: (version: string) => `${BRAND_NAME} ya está actualizado (versión ${version}).`,
    previous: (version: string) => `Versión anterior · ${version}`,
    failed: "No se completó la actualización",
    restored: (version: string) =>
      `La nueva versión no se abrió. ${BRAND_NAME} volvió a la versión ${version} y conservó tus datos.`,
    restart: "Termina las tareas abiertas. La app hará una copia de seguridad y se reiniciará en unos minutos.",
    working:
      "Hay un agente trabajando en esta computadora. La app hace una copia de seguridad y se reinicia en unos minutos, y actualizar ahora interrumpe el trabajo.",
    maybeWorking:
      "No se pudo saber si hay un agente trabajando en esta computadora. La app hace una copia de seguridad y se reinicia en unos minutos, y actualizar ahora puede interrumpir el trabajo.",
    ready: `Actualización de ${BRAND_NAME} lista`,
    waiting: "La app se reinicia cuando los agentes terminen.",
    cancel: "Cancelar",
    update: "Actualizar",
    anyway: "Actualizar de todos modos",
    details: "Ver detalles",
    maintenance: "Mantenimiento de la app",
    new: "Novedades",
    better: "Mejoras",
    fixed: "Correcciones",
    topics: {
      meetings: "Reuniones",
      calls: "Llamadas de voz",
      browser: "Navegador de agentes",
      search: "Búsqueda",
      messages: "Mensajes",
      files: "Archivos",
      tasks: "Tareas",
      alerts: "Notificaciones",
      agents: "Agentes",
      login: "Acceso a la cuenta",
      settings: "Configuración",
      updates: "Actualizaciones",
      routines: "Rutinas",
    },
  },
};

export function updateLanguage(language?: string) {
  const locale = appLocale([language]);
  return locale === "pt-BR" || locale === "es" ? locale : "en";
}

export const updateWords = (language?: string) => words[updateLanguage(language)];
export type UpdateTopic = keyof typeof words.en.topics;
