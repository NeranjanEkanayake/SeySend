import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/lib/api";
import type { Group } from "@/lib/types";
import { Banner, Button, colors, Field, notify, Segmented, Sheet, styles } from "@/components/ui";

type Mode = "add" | "move";

/**
 * Puts one or more customers into a group from the chat header or Inbox selection.
 * Add keeps them out of a source group. Move takes them out of the group they are in.
 * The review step stays inside this sheet so a second dialog is not stacked on top.
 */
export function GroupAssignSheet({
  visible,
  mode,
  contactId,
  contactIds,
  contactLabel,
  sourceGroupId,
  sourceGroupName,
  onClose,
  onDone,
}: {
  visible: boolean;
  mode: Mode;
  /** Single contact (chat header). Ignored when contactIds is set. */
  contactId?: string;
  /** Several contacts (Inbox bulk add). */
  contactIds?: string[];
  contactLabel: string;
  sourceGroupId?: string;
  sourceGroupName?: string;
  onClose: () => void;
  onDone: (result: { targetId: string; targetName: string }) => void;
}) {
  const ids = useMemo(() => {
    if (contactIds?.length) return contactIds;
    if (contactId) return [contactId];
    return [];
  }, [contactId, contactIds]);

  const [step, setStep] = useState<"choose" | "review">("choose");
  const [kind, setKind] = useState<"existing" | "new">("existing");
  const [groups, setGroups] = useState<Group[]>([]);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setStep("choose");
    setKind("existing");
    setTargetId(null);
    setName("");
    setDescription("");
    setError(null);
    setBusy(false);
    let cancelled = false;
    api<{ groups: Group[] }>("/groups")
      .then(({ groups: next }) => {
        if (cancelled) return;
        setGroups(next.filter((g) => g.id !== sourceGroupId));
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, sourceGroupId]);

  const destinationName = () =>
    kind === "new" ? name.trim() : (groups.find((g) => g.id === targetId)?.name ?? "");

  const peopleWord =
    ids.length === 1 ? contactLabel : `${ids.length} people`;

  const review = () => {
    if (!ids.length) {
      setError("Select at least one person.");
      return;
    }
    if (mode === "move" && !sourceGroupId) {
      setError("This chat is not in a group you can move them from.");
      return;
    }
    if (kind === "existing" && !targetId) {
      setError("Choose the group they should join, or switch to New group.");
      return;
    }
    if (kind === "new" && !name.trim()) {
      setError("Enter a name for the new group.");
      return;
    }
    setError(null);
    setStep("review");
  };

  const confirm = async () => {
    if (busy || !ids.length) return;
    const destination = destinationName();
    if (!destination) return;
    setBusy(true);
    setError(null);
    try {
      let target = { id: targetId ?? "", name: destination };
      if (mode === "add") {
        if (kind === "new") {
          const created = await api<{ group: { id: string; name: string } }>("/groups", {
            method: "POST",
            body: { name: name.trim(), description: description.trim() || undefined },
          });
          target = created.group;
        }
        await api(`/groups/${target.id}/members`, {
          method: "POST",
          body: { contactIds: ids },
        });
      } else {
        const { targetGroup } = await api<{ targetGroup: { id: string; name: string } }>(
          `/groups/${sourceGroupId}/members/move`,
          {
            method: "POST",
            body:
              kind === "new"
                ? {
                    contactIds: ids,
                    newGroup: { name: name.trim(), description: description.trim() || undefined },
                  }
                : { contactIds: ids, targetGroupId: targetId },
          },
        );
        target = targetGroup;
      }
      onDone({ targetId: target.id, targetName: target.name });
      await notify(
        mode === "add" ? "Added to group" : "Moved to group",
        mode === "add"
          ? `${peopleWord} joined ${target.name}. Their chats are still saved.`
          : `${peopleWord} left ${sourceGroupName ?? "the group"} and joined ${target.name}. Their chats are still saved.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const title =
    step === "review" ? "Confirm" : mode === "add" ? "Add to group" : `Move from ${sourceGroupName ?? "group"}`;

  return (
    <Sheet visible={visible} title={title} onClose={() => !busy && onClose()}>
      {step === "choose" ? (
        <>
          <Text style={[styles.subtitle, { marginBottom: 12 }]}>
            {mode === "add"
              ? `${peopleWord} will join the group you pick. Their chats stay saved, and they leave the shared Inbox.`
              : `${peopleWord} will leave ${sourceGroupName ?? "this group"} and join the group you pick. Their chats stay saved.`}
          </Text>
          <Segmented
            options={[
              { value: "existing", label: "Existing group" },
              { value: "new", label: "New group" },
            ]}
            value={kind}
            onChange={(value) => {
              setKind(value);
              setError(null);
            }}
          />
          {kind === "existing" ? (
            <View
              style={{
                maxHeight: 260,
                marginTop: 8,
                marginBottom: 12,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 10,
                overflow: "hidden",
              }}
            >
              {groups.length === 0 ? (
                <Text style={[styles.subtitle, { padding: 12 }]}>
                  No other groups yet. Switch to New group to create one.
                </Text>
              ) : (
                <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
                  {groups.map((g) => {
                    const selected = targetId === g.id;
                    return (
                      <Pressable
                        key={g.id}
                        style={[styles.listItem, selected && { backgroundColor: "#E9EDEF" }]}
                        onPress={() => {
                          setTargetId(g.id);
                          setError(null);
                        }}
                      >
                        <Ionicons
                          name={selected ? "radio-button-on" : "radio-button-off"}
                          size={22}
                          color={selected ? colors.primary : colors.muted}
                          style={{ marginRight: 10 }}
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.title}>{g.name}</Text>
                          <Text style={styles.subtitle}>
                            {g.memberCount} members
                            {g.description ? ` · ${g.description}` : ""}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}
            </View>
          ) : (
            <View style={{ marginTop: 8 }}>
              <Field
                label="New group name"
                value={name}
                onChangeText={(value) => {
                  setName(value);
                  setError(null);
                }}
                placeholder="e.g. VIP customers"
                autoFocus
              />
              <Field label="Description (optional)" value={description} onChangeText={setDescription} />
            </View>
          )}
          {error ? <Banner tone="warning">{error}</Banner> : null}
          <Button
            title={mode === "add" ? "Review" : "Review move"}
            onPress={review}
            disabled={kind === "existing" ? !targetId : !name.trim()}
          />
        </>
      ) : (
        <>
          <Text style={[styles.subtitle, { marginBottom: 8 }]}>
            {mode === "add"
              ? `Add ${peopleWord} to ${destinationName()}.`
              : `Move ${peopleWord} from ${sourceGroupName ?? "this group"} to ${destinationName()}.`}
          </Text>
          <Text style={[styles.subtitle, { marginBottom: 12 }]}>Their contacts and chats stay saved.</Text>
          {error ? <Banner tone="warning">{error}</Banner> : null}
          <View style={[styles.row, { gap: 8 }]}>
            <Button
              title="Back"
              variant="secondary"
              onPress={() => {
                setError(null);
                setStep("choose");
              }}
              disabled={busy}
              style={{ flex: 1 }}
            />
            <Button
              title={mode === "add" ? "Add to group" : "Move"}
              icon={mode === "add" ? "people" : "swap-horizontal"}
              onPress={() => void confirm()}
              loading={busy}
              style={{ flex: 1 }}
            />
          </View>
        </>
      )}
    </Sheet>
  );
}
