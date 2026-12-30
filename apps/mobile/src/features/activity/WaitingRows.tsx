import {
  type AppNotification,
  type Approval,
  keys,
  useApproval,
  useApprovals,
  useNotificationAction,
  useQuestion,
} from "@contobot/client";
import { approvalInList } from "@contobot/client/lib/approval-in-list";
import { approvalLeadRest } from "@contobot/client/lib/approval-lead";
import {
  approvalFieldLabel,
  approvalValues,
  approvalWaitsFor,
  decisionOutcome,
} from "@contobot/client/lib/approval-words";
import { plainLine } from "@contobot/client/lib/markdown";
import { labShape } from "@contobot/client/lib/simple-mode";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Icon, Text } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { router } from "@/ui/navigation";
import { approvalAction, approvalWrites } from "../approvals/logic";
import {
  ApprovalAheadLine,
  ApprovalWarningLine,
  approvalHeadline,
  useApprovalWhere,
  useApproveNow,
  useRefuseApproval,
} from "../approvals/parts";
import { QuestionCard } from "../chat/cards";
import { notificationHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useMeId, useNow, useOrgId, useWhen } from "../shared/hooks";
import { useWaitingApprovals } from "../shared/queries";
import { useSheet } from "../shared/SheetHost";
import { placeOf } from "./logic";

/**
 * What waits on the person, settled where it is listed (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): a
 * common request with what will be done, why and its two answers, and a question on the conversation's own card. What
 * a row may do is one rule with the web (`approvalInList`): a high-risk request, or one that leaves the company, only
 * opens, to be decided where all of it shows. The same request in its conversation reads the same decision (one cache).
 */

/** The request behind an approval's notice: the list's, else read by its id. */
export function useNoticeApproval(n: AppNotification): Approval | undefined {
  const orgId = useOrgId();
  const id = n.kind === "approval" ? (n.source.approvalId ?? "") : "";
  const list = useApprovals(orgId);
  const listed = id ? list.data?.find((a) => a.id === id) : undefined;
  const one = useApproval(orgId, id, Boolean(id) && !listed && !list.isPending);
  return listed ?? one.data;
}

/** Opens where it was asked, and marks its notice read. */
function useOpenNotice(n: AppNotification) {
  const act = useNotificationAction(useOrgId());
  const href = notificationHref(n, undefined, { inConversation: labShape(useOrg().org) });
  if (!href) return undefined;
  return () => {
    if (n.readAt === null) act.mutate({ type: "read", item: n, read: true });
    router.push(href);
  };
}

/** Reads what waits again: a settled one leaves even when no live event came. */
function useReadAgain() {
  const qc = useQueryClient();
  const orgId = useOrgId();
  return useCallback(() => void qc.invalidateQueries({ queryKey: keys.notifications(orgId) }), [qc, orgId]);
}

/** Who asks, where and when, on one line: a tap opens the conversation. */
function Asker({ item: n, agentId, about, onPress }: AskerProps) {
  const dir = useDirectory();
  const when = useWhen();
  const c = useColors();
  const line = [dir.anyAgent(agentId)?.name, about || placeOf(n), when.short(n.createdAt)].filter(Boolean).join(" · ");
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={line}
      hitSlop={8}
      style={({ pressed }) => [styles.asker, pressed && styles.pressed]}
    >
      <AgentFace agentId={agentId} size={24} live={false} />
      <Text variant="footnote" tone="muted" style={styles.grow}>
        {line}
      </Text>
      {onPress ? <Icon name="right" size={14} color={c.faint} /> : null}
    </Pressable>
  );
}

interface AskerProps {
  item: AppNotification;
  agentId: string;
  /** What it is about, in place of where it was asked. */
  about?: string | null | undefined;
  onPress?: (() => void) | undefined;
}

/** One request: what will be done, why, what to know before, and the decision or the way to it. */
export function WaitingApproval({ item: n, approval: a }: { item: AppNotification; approval: Approval }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const meId = useMeId();
  const now = useNow();
  const sheet = useSheet();
  const waiting = useWaitingApprovals();
  const onCard = a.messageId ? waiting.filter((x) => x.messageId === a.messageId).length : 1;
  const readAgain = useReadAgain();
  const { approve, pending: approving } = useApproveNow(a);
  const { refuse, pending: refusing } = useRefuseApproval(a, undefined, sheet);
  const open = useOpenNotice(n);
  const place = approvalInList(a, { onCard, now });
  // Decided or expired while it is listed (here, in the conversation, by someone else): its notice is over.
  const ended = place === "ended";
  useEffect(() => {
    if (ended) readAgain();
  }, [ended, readAgain]);

  const headline = approvalHeadline(t, a, i18n.language);
  const where = useApprovalWhere(a, headline);
  const why = approvalLeadRest(a, headline);
  const mail = a.email ? [a.email.subject, a.email.body].filter(Boolean).join("\n") : null;
  const writes = plainLine(mail ?? approvalWrites(a)?.text ?? "");
  const fieldLabel = approvalFieldLabel(t);
  // Which one, where the title only names the act ("Update page"): its values, when no text says it, each after its
  // field's name only when the app has it in the person's language.
  const values =
    ended || writes
      ? []
      : approvalValues(a, {
          max: 2,
          code: false,
          ids: false,
          locale: i18n.language,
          label: (key) => fieldLabel(key) ?? "",
        });
  const busy = approving || refusing;

  let foot: ReactNode;
  if (ended) {
    foot = (
      <Text variant="footnote" tone="muted">
        {a.status === "pending"
          ? t("approvals.status.expired")
          : decisionOutcome(t, a, meId, (id) => dir.memberById.get(id)?.name)}
      </Text>
    );
  } else if (place === "waits") {
    const ownerId = a.ownerUserId ?? dir.agentById.get(a.agentId)?.ownerUserId ?? null;
    const owner = approvalWaitsFor(a, ownerId ? dir.memberById.get(ownerId)?.name : undefined);
    foot = (
      <Text variant="footnote" tone="muted">
        {owner ? t("ask.waitingFor", { name: owner }) : t("approval.waitingAdmin")}
      </Text>
    );
  } else if (place === "open") {
    foot = (
      <View style={styles.acts}>
        <Button
          variant="secondary"
          size="sm"
          label={t("mobile.vidro.places.see")}
          // Several on one card are decided there; one alone on its own screen, held when it is high risk.
          onPress={onCard > 1 && open ? open : () => router.push(`/approval/${a.id}`)}
        />
      </View>
    );
  } else {
    foot = (
      <View style={styles.acts}>
        <Button
          variant="primary"
          size="sm"
          label={approvalAction(a) === "draft" ? t("approval.approve.draft") : t("mobile.approval.approve")}
          disabled={busy}
          onPress={() => void approve()}
        />
        <Button variant="secondary" size="sm" label={t("mobile.approval.refuse")} disabled={busy} onPress={refuse} />
      </View>
    );
  }

  return (
    <GlassCard radius={22} style={styles.card}>
      <Asker item={n} agentId={a.agentId} about={n.latest.detail ?? a.detail} onPress={open} />
      <Pressable
        onPress={() => router.push(`/approval/${a.id}`)}
        accessibilityRole="button"
        accessibilityHint={t("approval.seeRequest")}
        style={({ pressed }) => [styles.words, pressed && styles.pressed]}
      >
        <Text variant="body" tone="ink" style={styles.title}>
          {onCard > 1 ? `${headline} · ${t("approval.all.waitingCount", { count: onCard })}` : headline}
        </Text>
        {where.card ? (
          <Text variant="footnote" tone="muted">
            {where.card}
          </Text>
        ) : null}
        {why ? (
          <Text variant="small" tone="ink2" numberOfLines={3}>
            {plainLine(why)}
          </Text>
        ) : null}
        {writes ? (
          <Text variant="small" tone="muted" numberOfLines={3}>
            {writes}
          </Text>
        ) : null}
        {values.map(([label, value]) => (
          <Text key={`${label}:${value}`} variant="small" tone="muted" numberOfLines={2}>
            {[label, plainLine(value)].filter(Boolean).join(": ")}
          </Text>
        ))}
      </Pressable>
      {ended ? null : <ApprovalWarningLine approval={a} />}
      {ended ? null : <ApprovalAheadLine approval={a} />}
      {foot}
    </GlassCard>
  );
}

/**
 * One question, on the conversation's own card ("I don't understand" and the agent's reason included). Until it is
 * read, or on a server that can't give it, `children`: the row that opens the conversation.
 */
export function WaitingQuestion({ item: n, children }: { item: AppNotification; children: ReactNode }) {
  const orgId = useOrgId();
  const id = n.source.questionId ?? "";
  const question = useQuestion(orgId, id, Boolean(id)).data;
  const readAgain = useReadAgain();
  const open = useOpenNotice(n);
  if (!question) return children;
  return (
    <View style={styles.question}>
      <Asker item={n} agentId={question.agentId} onPress={open} />
      <QuestionCard
        key={`${question.id}:${question.status}`}
        question={question}
        why={question.why}
        onSettled={readAgain}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 8 },
  question: { gap: 8 },
  asker: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 },
  grow: { flex: 1, minWidth: 0 },
  words: { gap: 4 },
  title: { fontWeight: "600" },
  // Under the words, from their edge; at a large text size the second goes under the first.
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  pressed: { opacity: 0.6 },
});
