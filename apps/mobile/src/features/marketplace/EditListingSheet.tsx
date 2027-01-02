import {
  MARKETPLACE_CATEGORIES,
  type MarketplaceBotView,
  type MarketplaceSkillView,
  usePublishMarketplaceVersion,
  useSendMarketplaceToFeed,
} from "@contobot/client";
import {
  LISTING_LIMITS,
  type ListingWords,
  listingVersionOf,
  listingWordsOf,
} from "@contobot/client/lib/marketplace-edit";
import { categoryName } from "@contobot/client/lib/marketplace-words";
import { marketplaceReviewWords } from "@contobot/i18n/marketplace-review";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { Button, GroupedField, GroupedList, GroupedRow, Text, useFieldText, useToast } from "@/ui";
import { useColors, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { useMarketplaceSay, useMarketplaceWords } from "./words";

/**
 * Correcting the words of a listing of this workspace (docs/adr/doug-0259-marketplace-panel-items.md), as the web's form
 * does: its next version, which goes to the review again when the listing went to one.
 */
export function EditListingSheet({ item }: { item: MarketplaceBotView | MarketplaceSkillView }) {
  const { i18n } = useTranslation();
  const w = useMarketplaceWords();
  const r = marketplaceReviewWords(i18n.language);
  const say = useMarketplaceSay();
  const toast = useToast();
  const sheet = useSheet();
  const c = useColors();
  const type = useFieldText("body");
  const orgId = useOrgId();
  const publish = usePublishMarketplaceVersion(orgId);
  const send = useSendMarketplaceToFeed(orgId);
  const [words, setWords] = useState<ListingWords>(() => listingWordsOf(item));
  const [choosing, setChoosing] = useState(false);
  const busy = publish.isPending || send.isPending;
  const change = (patch: Partial<ListingWords>) => setWords((now) => ({ ...now, ...patch }));
  const field = (key: "name" | "summary" | "description" | "tags", label: string, many = false) => (
    <GroupedField label={label} stacked>
      <TextInput
        value={words[key]}
        onChangeText={(text) => change({ [key]: text })}
        accessibilityLabel={label}
        editable={!busy}
        multiline={many}
        placeholder={key === "tags" ? w.publishing.tagsExample : undefined}
        placeholderTextColor={c.faint}
        {...(key === "tags" ? { autoCapitalize: "none" as const } : { maxLength: LISTING_LIMITS[key] })}
        style={[styles.input, many ? styles.many : null, type, { color: c.ink }]}
      />
    </GroupedField>
  );
  const submit = async () => {
    if (busy || !words.name.trim()) return;
    const listingId = item.id.replace(/^listing-/, "");
    let name = item.name;
    try {
      const made = await publish.mutateAsync({ listingId, input: listingVersionOf(item, words) });
      name = made.name;
      if ((made.review && made.review !== "unsent") || !item.feed) {
        toast({ title: made.review === "pending" ? r.sent(name) : w.origin.publishedVersion(name, made.version) });
        sheet.close();
        return;
      }
    } catch (e) {
      toast({ title: say(e), icon: "x" });
      return;
    }
    // The version is saved: what stopped the review is said, and its details send it again.
    try {
      const sent = await send.mutateAsync(listingId);
      toast({ title: sent.state === "approved" ? r.live(name) : r.sent(name) });
    } catch (e) {
      toast({ title: r.unsent(name, say(e)), icon: "x" });
    }
    sheet.close();
  };
  return (
    <View style={styles.sheet}>
      <SheetTitle title={r.editTitle} />
      <GroupedList>
        {field("name", w.publishing.name)}
        {field("summary", w.publishing.summary, true)}
        {field("description", w.publishing.description, true)}
        {field("tags", w.publishing.tags)}
      </GroupedList>
      <GroupedList>
        <GroupedRow
          label={w.publishing.category}
          value={categoryName(w, words.category)}
          disabled={busy}
          onPress={() => setChoosing(!choosing)}
        />
        {choosing
          ? MARKETPLACE_CATEGORIES.map((category) => (
              <GroupedRow
                key={category}
                label={categoryName(w, category)}
                checked={words.category === category}
                onPress={() => {
                  change({ category });
                  setChoosing(false);
                }}
              />
            ))
          : null}
      </GroupedList>
      {item.feed ? (
        <Text variant="footnote" tone="muted">
          {r.notice("role" in item ? "bot" : "skill", item.authorName)}
        </Text>
      ) : null}
      <Button
        variant="primary"
        wide
        label={item.feed ? r.send : w.origin.publishVersion}
        loading={busy}
        disabled={!words.name.trim()}
        onPress={() => void submit()}
      />
      <Button variant="secondary" wide label={w.cancel} disabled={busy} onPress={() => sheet.close()} />
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: 12 },
  input: { paddingVertical: 4 },
  many: { minHeight: 56, textAlignVertical: "top" },
});
