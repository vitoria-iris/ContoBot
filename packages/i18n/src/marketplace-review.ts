/**
 * What someone publishing a bot or a skill for everyone reads before and after the review
 * (docs/adr/doug-0259-marketplace-panel-items.md), shared by the web and the phone. `#` is the one thing each line names;
 * `unsent` names the item (`#`) and why (`%`).
 */
type Words = {
  everyone: string;
  noticeBot: string;
  noticeSkill: string;
  offer: string;
  newer: string;
  pending: string;
  pendingNote: string;
  approved: string;
  approvedNote: string;
  rejected: string;
  reason: string;
  send: string;
  again: string;
  edit: string;
  editTitle: string;
  sent: string;
  live: string;
  unsent: string;
};

const en: Words = {
  everyone: "Every server",
  noticeBot:
    'It goes to review first. If approved, it becomes public on every ContoBot server, signed "#", with everything in it: instructions, knowledge and skills.',
  noticeSkill:
    'It goes to review first. If approved, it becomes public on every ContoBot server, signed "#", with its full text.',
  offer: "Not on every server yet.",
  newer: "Version # isn't on every server yet.",
  pending: "In review",
  pendingNote: "It reaches every server once it's approved.",
  approved: "Approved",
  approvedNote: "It's on every ContoBot server. New versions go to review too.",
  rejected: "Declined",
  reason: "Reason: #",
  send: "Send for review",
  again: "Send again",
  edit: "Edit text",
  editTitle: "Edit listing",
  sent: "# went to review.",
  live: "# is on every ContoBot server.",
  unsent: "# was saved but didn't go to review: %",
};

const words: Record<string, Words> = {
  en,
  pt: {
    everyone: "Todos os servidores",
    noticeBot:
      'Primeiro vai para revisão. Se for aprovado, fica público em todos os servidores ContoBot, assinado "#", com tudo que vai junto: instruções, conhecimentos e skills.',
    noticeSkill:
      'Primeiro vai para revisão. Se for aprovada, fica pública em todos os servidores ContoBot, assinada "#", com o texto completo.',
    offer: "Ainda não está em todos os servidores.",
    newer: "A versão # ainda não está em todos os servidores.",
    pending: "Em revisão",
    pendingNote: "Chega a todos os servidores quando for aprovado.",
    approved: "Aprovado",
    approvedNote: "Está em todos os servidores ContoBot. Versões novas também passam por revisão.",
    rejected: "Recusado",
    reason: "Motivo: #",
    send: "Enviar para revisão",
    again: "Enviar de novo",
    edit: "Editar textos",
    editTitle: "Editar publicação",
    sent: "# foi para revisão.",
    live: "# está em todos os servidores ContoBot.",
    unsent: "# foi salvo, mas não foi para revisão: %",
  },
  es: {
    everyone: "Todos los servidores",
    noticeBot:
      'Primero pasa por revisión. Si se aprueba, será público en todos los servidores de ContoBot, firmado por "#", con todo lo que incluye: instrucciones, conocimientos y skills.',
    noticeSkill:
      'Primero pasa por revisión. Si se aprueba, será pública en todos los servidores de ContoBot, firmada por "#", con su texto completo.',
    offer: "Aún no está en todos los servidores.",
    newer: "La versión # aún no está en todos los servidores.",
    pending: "En revisión",
    pendingNote: "Llegará a todos los servidores cuando se apruebe.",
    approved: "Aprobado",
    approvedNote: "Está en todos los servidores de ContoBot. Las versiones nuevas también pasan por revisión.",
    rejected: "Rechazado",
    reason: "Motivo: #",
    send: "Enviar a revisión",
    again: "Enviar de nuevo",
    edit: "Editar textos",
    editTitle: "Editar publicación",
    sent: "# se envió a revisión.",
    live: "# está en todos los servidores de ContoBot.",
    unsent: "# se guardó, pero no se envió a revisión: %",
  },
  fr: {
    everyone: "Tous les serveurs",
    noticeBot:
      "L’envoi passe d’abord en vérification. Une fois approuvé, il devient public sur tous les serveurs ContoBot, signé « # », avec tout son contenu : instructions, connaissances et skills.",
    noticeSkill:
      "L’envoi passe d’abord en vérification. Une fois approuvé, il devient public sur tous les serveurs ContoBot, signé « # », avec son texte complet.",
    offer: "Pas encore sur tous les serveurs.",
    newer: "La version # n’est pas encore sur tous les serveurs.",
    pending: "En vérification",
    pendingNote: "Il arrivera sur tous les serveurs une fois approuvé.",
    approved: "Approuvé",
    approvedNote: "Il est sur tous les serveurs ContoBot. Les nouvelles versions passent aussi en vérification.",
    rejected: "Refusé",
    reason: "Motif : #",
    send: "Envoyer en vérification",
    again: "Renvoyer",
    edit: "Modifier les textes",
    editTitle: "Modifier la publication",
    sent: "# est en vérification.",
    live: "# est sur tous les serveurs ContoBot.",
    unsent: "# est enregistré, mais n’a pas été envoyé en vérification : %",
  },
  de: {
    everyone: "Alle Server",
    noticeBot:
      "Zuerst wird geprüft. Nach der Freigabe ist der Bot auf allen ContoBot-Servern öffentlich, signiert mit „#“ und mit allem, was dazugehört: Anweisungen, Wissen und Skills.",
    noticeSkill:
      "Zuerst wird geprüft. Nach der Freigabe ist der Skill auf allen ContoBot-Servern öffentlich, signiert mit „#“ und mit vollständigem Text.",
    offer: "Noch nicht auf allen Servern.",
    newer: "Version # ist noch nicht auf allen Servern.",
    pending: "In Prüfung",
    pendingNote: "Nach der Freigabe ist es auf allen Servern.",
    approved: "Freigegeben",
    approvedNote: "Auf allen ContoBot-Servern. Neue Versionen werden ebenfalls geprüft.",
    rejected: "Abgelehnt",
    reason: "Grund: #",
    send: "Zur Prüfung senden",
    again: "Erneut senden",
    edit: "Texte bearbeiten",
    editTitle: "Veröffentlichung bearbeiten",
    sent: "# ist jetzt in Prüfung.",
    live: "# ist auf allen ContoBot-Servern.",
    unsent: "# wurde gespeichert, aber nicht zur Prüfung gesendet: %",
  },
  it: {
    everyone: "Tutti i server",
    noticeBot:
      'Prima passa in revisione. Se approvato, diventa pubblico su tutti i server ContoBot, firmato "#", con tutto ciò che contiene: istruzioni, conoscenze e skill.',
    noticeSkill:
      'Prima passa in revisione. Se approvata, diventa pubblica su tutti i server ContoBot, firmata "#", con il testo completo.',
    offer: "Non è ancora su tutti i server.",
    newer: "La versione # non è ancora su tutti i server.",
    pending: "In revisione",
    pendingNote: "Arriverà su tutti i server dopo l’approvazione.",
    approved: "Approvato",
    approvedNote: "È su tutti i server ContoBot. Anche le nuove versioni passano in revisione.",
    rejected: "Rifiutato",
    reason: "Motivo: #",
    send: "Invia in revisione",
    again: "Invia di nuovo",
    edit: "Modifica i testi",
    editTitle: "Modifica la pubblicazione",
    sent: "# è in revisione.",
    live: "# è su tutti i server ContoBot.",
    unsent: "# è stato salvato, ma non inviato in revisione: %",
  },
  nl: {
    everyone: "Alle servers",
    noticeBot:
      'Dit wordt eerst beoordeeld. Na goedkeuring is het openbaar op alle ContoBot-servers, ondertekend met "#", met alles wat erbij hoort: instructies, kennis en skills.',
    noticeSkill:
      'Dit wordt eerst beoordeeld. Na goedkeuring is het openbaar op alle ContoBot-servers, ondertekend met "#", met de volledige tekst.',
    offer: "Nog niet op alle servers.",
    newer: "Versie # staat nog niet op alle servers.",
    pending: "In beoordeling",
    pendingNote: "Na goedkeuring staat het op alle servers.",
    approved: "Goedgekeurd",
    approvedNote: "Het staat op alle ContoBot-servers. Nieuwe versies worden ook beoordeeld.",
    rejected: "Afgewezen",
    reason: "Reden: #",
    send: "Ter beoordeling sturen",
    again: "Opnieuw sturen",
    edit: "Teksten bewerken",
    editTitle: "Publicatie bewerken",
    sent: "# wordt nu beoordeeld.",
    live: "# staat op alle ContoBot-servers.",
    unsent: "# is opgeslagen, maar niet ter beoordeling gestuurd: %",
  },
  pl: {
    everyone: "Wszystkie serwery",
    noticeBot:
      "Najpierw trafi do weryfikacji. Po zatwierdzeniu będzie publiczny na wszystkich serwerach ContoBot, z podpisem „#” i całą zawartością: instrukcjami, wiedzą i skillami.",
    noticeSkill:
      "Najpierw trafi do weryfikacji. Po zatwierdzeniu będzie publiczny na wszystkich serwerach ContoBot, z podpisem „#” i pełnym tekstem.",
    offer: "Jeszcze nie na wszystkich serwerach.",
    newer: "Wersji # nie ma jeszcze na wszystkich serwerach.",
    pending: "W trakcie weryfikacji",
    pendingNote: "Trafi na wszystkie serwery po zatwierdzeniu.",
    approved: "Zatwierdzono",
    approvedNote: "Jest na wszystkich serwerach ContoBot. Nowe wersje też przechodzą weryfikację.",
    rejected: "Odrzucono",
    reason: "Powód: #",
    send: "Wyślij do weryfikacji",
    again: "Wyślij ponownie",
    edit: "Edytuj teksty",
    editTitle: "Edytuj publikację",
    sent: "Wysłano do weryfikacji: #.",
    live: "# jest na wszystkich serwerach ContoBot.",
    unsent: "Zapisano: #, ale nie wysłano do weryfikacji: %",
  },
  tr: {
    everyone: "Tüm sunucular",
    noticeBot:
      'Önce incelemeye gider. Onaylanırsa "#" imzasıyla ve içindeki her şeyle (talimatlar, bilgiler ve skill\'ler) tüm ContoBot sunucularında herkese açık olur.',
    noticeSkill:
      'Önce incelemeye gider. Onaylanırsa "#" imzasıyla ve tam metniyle tüm ContoBot sunucularında herkese açık olur.',
    offer: "Henüz tüm sunucularda değil.",
    newer: "Sürüm # henüz tüm sunucularda değil.",
    pending: "İncelemede",
    pendingNote: "Onaylanınca tüm sunuculara ulaşır.",
    approved: "Onaylandı",
    approvedNote: "Tüm ContoBot sunucularında. Yeni sürümler de incelenir.",
    rejected: "Reddedildi",
    reason: "Neden: #",
    send: "İncelemeye gönder",
    again: "Yeniden gönder",
    edit: "Metinleri düzenle",
    editTitle: "Yayını düzenle",
    sent: "# incelemeye gönderildi.",
    live: "# tüm ContoBot sunucularında.",
    unsent: "# kaydedildi ama incelemeye gönderilemedi: %",
  },
  ru: {
    everyone: "Все серверы",
    noticeBot:
      "Сначала проверка. После одобрения бот станет публичным на всех серверах ContoBot с подписью «#» и со всем содержимым: инструкциями, знаниями и навыками.",
    noticeSkill:
      "Сначала проверка. После одобрения навык станет публичным на всех серверах ContoBot с подписью «#» и полным текстом.",
    offer: "Пока не на всех серверах.",
    newer: "Версия # пока не на всех серверах.",
    pending: "На проверке",
    pendingNote: "Появится на всех серверах после одобрения.",
    approved: "Одобрено",
    approvedNote: "Доступно на всех серверах ContoBot. Новые версии тоже проходят проверку.",
    rejected: "Отклонено",
    reason: "Причина: #",
    send: "Отправить на проверку",
    again: "Отправить снова",
    edit: "Изменить тексты",
    editTitle: "Изменить публикацию",
    sent: "Отправлено на проверку: #.",
    live: "# теперь на всех серверах ContoBot.",
    unsent: "Сохранено: #, но на проверку не отправлено: %",
  },
  id: {
    everyone: "Semua server",
    noticeBot:
      'Ini ditinjau dulu. Jika disetujui, ini menjadi publik di semua server ContoBot, atas nama "#", dengan semua isinya: instruksi, pengetahuan, dan skill.',
    noticeSkill:
      'Ini ditinjau dulu. Jika disetujui, ini menjadi publik di semua server ContoBot, atas nama "#", dengan teks lengkapnya.',
    offer: "Belum ada di semua server.",
    newer: "Versi # belum ada di semua server.",
    pending: "Sedang ditinjau",
    pendingNote: "Akan ada di semua server setelah disetujui.",
    approved: "Disetujui",
    approvedNote: "Ada di semua server ContoBot. Versi baru juga ditinjau.",
    rejected: "Ditolak",
    reason: "Alasan: #",
    send: "Kirim untuk ditinjau",
    again: "Kirim lagi",
    edit: "Edit teks",
    editTitle: "Edit publikasi",
    sent: "# dikirim untuk ditinjau.",
    live: "# ada di semua server ContoBot.",
    unsent: "# disimpan, tetapi tidak terkirim untuk ditinjau: %",
  },
  ja: {
    everyone: "すべてのサーバー",
    noticeBot:
      "まず審査に送られます。承認されると、指示、ナレッジ、スキルを含むすべての内容が「#」の名前で全 ContoBot サーバーに公開されます。",
    noticeSkill: "まず審査に送られます。承認されると、全文が「#」の名前で全 ContoBot サーバーに公開されます。",
    offer: "まだすべてのサーバーにはありません。",
    newer: "バージョン # はまだすべてのサーバーにはありません。",
    pending: "審査中",
    pendingNote: "承認されるとすべてのサーバーに届きます。",
    approved: "承認済み",
    approvedNote: "全 ContoBot サーバーで公開中です。新しいバージョンも審査されます。",
    rejected: "却下",
    reason: "理由: #",
    send: "審査に送る",
    again: "もう一度送る",
    edit: "文章を編集",
    editTitle: "公開内容を編集",
    sent: "# を審査に送りました。",
    live: "# は全 ContoBot サーバーで公開中です。",
    unsent: "# は保存されましたが、審査に送れませんでした: %",
  },
  ko: {
    everyone: "모든 서버",
    noticeBot:
      '먼저 검토를 거칩니다. 승인되면 지침, 지식, 스킬을 포함한 모든 내용이 "#" 이름으로 모든 ContoBot 서버에 공개됩니다.',
    noticeSkill: '먼저 검토를 거칩니다. 승인되면 전체 내용이 "#" 이름으로 모든 ContoBot 서버에 공개됩니다.',
    offer: "아직 모든 서버에 있지 않습니다.",
    newer: "버전 #은 아직 모든 서버에 있지 않습니다.",
    pending: "검토 중",
    pendingNote: "승인되면 모든 서버에 공개됩니다.",
    approved: "승인됨",
    approvedNote: "모든 ContoBot 서버에 있습니다. 새 버전도 검토를 거칩니다.",
    rejected: "거절됨",
    reason: "이유: #",
    send: "검토 요청",
    again: "다시 보내기",
    edit: "텍스트 수정",
    editTitle: "게시물 수정",
    sent: "검토를 요청했습니다: #",
    live: "모든 ContoBot 서버에 공개되었습니다: #",
    unsent: "저장했지만 검토를 요청하지 못했습니다(#): %",
  },
  zh: {
    everyone: "所有服务器",
    noticeBot: "会先进行审核。通过后，它将以“#”署名在所有 ContoBot 服务器上公开，包括全部内容：指令、知识和技能。",
    noticeSkill: "会先进行审核。通过后，它将以“#”署名在所有 ContoBot 服务器上公开，包括全文。",
    offer: "尚未在所有服务器上提供。",
    newer: "版本 # 尚未在所有服务器上提供。",
    pending: "审核中",
    pendingNote: "通过后会出现在所有服务器上。",
    approved: "已通过",
    approvedNote: "已在所有 ContoBot 服务器上提供。新版本也需要审核。",
    rejected: "未通过",
    reason: "原因：#",
    send: "提交审核",
    again: "重新提交",
    edit: "编辑文字",
    editTitle: "编辑发布内容",
    sent: "#已提交审核。",
    live: "#已在所有 ContoBot 服务器上提供。",
    unsent: "#已保存，但未能提交审核：%",
  },
};

export function marketplaceReviewWords(language: string) {
  const w = words[language.toLowerCase().split("-")[0] ?? "en"] ?? en;
  const named = (line: string) => (name: string) => line.replace("#", () => name);
  return {
    everyone: w.everyone,
    /** Before it is sent: what the review and an approval mean. */
    notice: (kind: "bot" | "skill", author: string) => named(kind === "bot" ? w.noticeBot : w.noticeSkill)(author),
    offer: w.offer,
    newer: (version: number) => named(w.newer)(String(version)),
    pending: w.pending,
    pendingNote: w.pendingNote,
    approved: w.approved,
    approvedNote: w.approvedNote,
    rejected: w.rejected,
    reason: named(w.reason),
    send: w.send,
    again: w.again,
    edit: w.edit,
    editTitle: w.editTitle,
    sent: named(w.sent),
    live: named(w.live),
    unsent: (name: string, why: string) => w.unsent.replace(/[#%]/g, (slot) => (slot === "#" ? name : why)),
  };
}

/** How a listing's submission reads to the people who may send it: where it stands, why, and what they can do. */
export function marketplaceReviewOf(
  language: string,
  item: {
    version: number;
    feed?: { state: string; version: number; note: string | null } | null;
  },
): { chip: string | null; text: string; send: string | null } {
  const w = marketplaceReviewWords(language);
  const feed = item.feed ?? null;
  if (!feed) return { chip: null, text: w.offer, send: w.send };
  if (feed.version < item.version) return { chip: null, text: w.newer(item.version), send: w.send };
  if (feed.state === "pending") return { chip: w.pending, text: w.pendingNote, send: null };
  if (feed.state === "approved") return { chip: w.approved, text: w.approvedNote, send: null };
  if (feed.state === "rejected") {
    return { chip: w.rejected, text: feed.note ? w.reason(feed.note) : w.offer, send: w.again };
  }
  return { chip: null, text: w.offer, send: w.again };
}
