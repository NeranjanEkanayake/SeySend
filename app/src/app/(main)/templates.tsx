import { useCallback, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/lib/auth";
import { useIsDesktop } from "@/lib/layout";
import { ApiError } from "@/lib/api";
import {
  templates,
  formatDate,
  type Admin,
  type Detail,
  type Activity,
  type Catalog,
  type Item,
} from "@/lib/templateManagement";
import { Banner, Button, colors, confirm, ErrorText, Field, Screen, styles } from "@/components/ui";
import { Choice, TemplateEditor, layout } from "@/components/templates/TemplateEditor";

const initial = { search: "", category: "", status: "", language: "", page: 1 };
const badgeColor = (status: string) =>
  status === "APPROVED" ? colors.primary : status === "REJECTED" ? colors.danger : colors.warning;
function Summary({ item }: { item: Item }) {
  const status = item.metaStatus ?? item.workflow;
  return (
    <>
      <View style={[layout.row, { justifyContent: "space-between" }]}>
        <Text style={[styles.title, { flexShrink: 1 }]}>{item.name}</Text>
        <Text style={{ color: badgeColor(status), fontWeight: "700", fontSize: 12 }}>
          {status.replaceAll("_", " ")}
        </Text>
      </View>
      <Text style={styles.subtitle}>
        {item.effectiveCategory && item.effectiveCategory !== item.category
          ? `Requested ${item.category} · Meta ${item.effectiveCategory}`
          : item.category}{" "}
        · {item.language} · {item.workflow === "EXTERNAL" ? "Meta · Read only" : "SeySend"}
      </Text>
    </>
  );
}

export default function TemplatesScreen() {
  const { user, isManager } = useAuth();
  const desktop = useIsDesktop();
  const [catalog, setCatalog] = useState<Catalog>();
  const [detail, setDetail] = useState<Detail>();
  const [view, setView] = useState<"list" | "editor" | "detail" | "access" | "audit">("list");
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [audit, setAudit] = useState<Activity[]>([]);
  const [auditPage, setAuditPage] = useState(1);
  const [filters, setFilters] = useState(initial);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scroll = useRef<ScrollView>(null);
  const generation = useRef(0);
  const allowed = user?.templateManagement && isManager ? user.id : null;

  const run = useCallback(async (work: () => Promise<() => void>) => {
    const key = ++generation.current;
    setError("");
    setBusy(true);
    try {
      const apply = await work();
      if (key === generation.current) {
        apply();
        scroll.current?.scrollTo({ y: 0, animated: false });
      }
    } catch (e) {
      if (key !== generation.current) return;
      if (e instanceof ApiError && ([401, 404].includes(e.status) || (e.status === 403 && !catalog))) {
        setCatalog(undefined);
        setDetail(undefined);
        setAdmins([]);
        setAudit([]);
        setView("list");
      }
      setError(e instanceof Error ? e.message : "Could not complete this action.");
    } finally {
      if (key === generation.current) setBusy(false);
    }
  }, []);
  const load = useCallback(async (query: typeof initial) => {
    const params = Object.entries(query)
      .filter(([, v]) => !!v)
      .map(([k, v]) => k + "=" + encodeURIComponent(v))
      .join("&");
    const data = await templates<Catalog>("?" + params);
    return () => {
      setFilters(query);
      setCatalog(data);
      setDetail(undefined);
      setView("list");
    };
  }, []);
  useFocusEffect(
    useCallback(() => {
      if (!allowed) {
        router.replace("/");
        return;
      }
      void run(() => load(initial));
      return () => {
        generation.current++;
        setCatalog(undefined);
        setView("list");
        setDetail(undefined);
        setAdmins([]);
        setAudit([]);
      };
    }, [allowed, run, load]),
  );
  if (!allowed) return null;

  const showList = (q = filters) => run(() => load(q));
  const access = async () => {
    const data = await templates<{ admins: Admin[] }>("/permissions");
    return () => {
      setAdmins(data.admins);
      setView("access");
    };
  };
  const history = (page: number) =>
    run(async () => {
      const result = await templates<{ events: Activity[] }>("/audit?page=" + page);
      return () => {
        setAudit(result.events);
        setAuditPage(page);
        setView("audit");
      };
    });
  const open = (item: Item, page = 1) =>
    run(async () => {
      const data =
        item.workflow === "EXTERNAL"
          ? { item, events: [] }
          : await templates<Detail>("/" + item.id + "?page=" + page);
      return () => {
        setDetail(data);
        setView("detail");
      };
    });
  const edit = (existing = false) => {
    if (!existing) setDetail(undefined);
    setView("editor");
    setError("");
    scroll.current?.scrollTo({ y: 0 });
  };
  const item = detail?.item;
  const rights = catalog?.rights;
  const restriction =
    item?.workflow === "DRAFT" && catalog
      ? catalog.languages[item.language]
        ? catalog.draftOnly?.[item.language]
        : "This older draft can be retained. Select a supported language before submitting."
      : undefined;
  const act = async (action: "discard" | "submit" | "confirm_absent" | "confirm_match") => {
    if (!item || busy) return;
    const message = {
      discard: "Discard this local draft? No remote template will be changed.",
      submit:
        "Submit this definition and its synthetic examples to Meta for review? No WhatsApp messages will be sent.",
      confirm_match:
        "Only continue if you independently verified in WhatsApp Manager that this exact template was created by this submission. Link the matching template?",
      confirm_absent:
        "Only continue after verifying that Meta did not create this template. This releases the draft for editing. A new submission requires another confirmation.",
    }[action];
    if (
      !(await confirm(
        item.name + " · " + item.language,
        message,
        action === "submit" ? "Submit to Meta" : "Confirm",
      ))
    )
      return;
    await run(async () => {
      const revision = item.revision;
      if (action === "discard") await templates("/" + item.id, { revision }, "DELETE");
      else if (action === "submit") await templates("/" + item.id + "/submit", { revision, confirmed: true });
      else await templates("/" + item.id + "/resolve", { revision, decision: action });
      return load(initial);
    });
  };
  return (
    <Screen>
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          width: "100%",
          alignSelf: "center",
          maxWidth: view === "editor" ? 740 : 1050,
          padding: desktop ? 28 : 14,
          gap: 14,
          paddingBottom: 52,
        }}
      >
        <View style={[layout.row, { justifyContent: "space-between" }]}>
          {view !== "list" ? (
            <Button
              title="Templates"
              icon="arrow-back"
              variant="ghost"
              disabled={busy}
              onPress={() => showList()}
            />
          ) : (
            <Text style={layout.heading}>WhatsApp templates</Text>
          )}
          {view === "list" && rights?.edit && (
            <Button icon="add" title="New Template" disabled={busy} onPress={() => edit()} />
          )}
        </View>
        <ErrorText>{error}</ErrorText>
        {!catalog && (
          <Button title="Retry" loading={busy} variant="secondary" onPress={() => showList(initial)} />
        )}
        {catalog && view === "list" && (
          <>
            <View style={layout.panel}>
              <View style={[layout.row, { justifyContent: "space-between" }]}>
                <Text style={styles.subtitle}>Last Meta sync · {formatDate(catalog.lastSync)}</Text>
                <View style={layout.row}>
                  {rights?.owner && (
                    <>
                      <Button
                        title="Admin access"
                        variant="ghost"
                        disabled={busy}
                        onPress={() => run(access)}
                      />
                      <Button title="Audit" variant="ghost" disabled={busy} onPress={() => history(1)} />
                    </>
                  )}
                  <Button
                    icon="refresh"
                    title={rights?.sync ? "Sync now" : "Refresh"}
                    loading={busy}
                    variant="secondary"
                    onPress={() =>
                      run(async () => {
                        if (rights?.sync) await templates("/sync", {});
                        return load(filters);
                      })
                    }
                  />
                </View>
              </View>
              {catalog.unavailable && (
                <Banner>
                  Meta is unavailable. The last saved results may be out of date. You can still work on
                  drafts.
                </Banner>
              )}
              <View style={layout.row}>
                <Field
                  placeholder="Search by template name"
                  value={filters.search}
                  autoCapitalize="none"
                  containerStyle={{ flex: 1, minWidth: 160, marginBottom: 0 }}
                  onChangeText={(search) => setFilters({ ...filters, search, page: 1 })}
                  onSubmitEditing={() => showList()}
                />
                <Button title="Search" disabled={busy} onPress={() => showList()} />
                <Button
                  title="Filters"
                  icon="options"
                  variant="secondary"
                  onPress={() => setExpanded(!expanded)}
                />
              </View>
              {expanded &&
                (["category", "language", "status"] as const).map((key) => (
                  <View key={key} style={{ gap: 6 }}>
                    <Text style={styles.label}>
                      {key === "category"
                        ? "Category"
                        : key === "language"
                          ? "Language"
                          : "Approval or draft status"}
                    </Text>
                    <Choice
                      options={[
                        "",
                        ...(key === "category"
                          ? catalog.categories
                          : key === "language"
                            ? catalog.locales
                            : catalog.statuses),
                      ]}
                      value={filters[key]}
                      onChange={(v) => showList({ ...filters, [key]: v, page: 1 })}
                    />
                  </View>
                ))}
            </View>
            <View style={[layout.row, { justifyContent: "space-between" }]}>
              <Text style={styles.title}>
                {catalog.total} {catalog.total === 1 ? "template" : "templates"}
              </Text>
              <Button title="Clear filters" variant="ghost" onPress={() => showList(initial)} />
            </View>
            {catalog.items.map((t) => (
              <Pressable
                key={t.id}
                accessibilityRole="button"
                onPress={() => open(t)}
                style={({ pressed }) => [
                  layout.panel,
                  { opacity: pressed ? 0.7 : 1, flexDirection: "row", alignItems: "center" },
                ]}
              >
                <View style={{ flex: 1, gap: 6 }}>
                  <Summary item={t} />
                  <Text numberOfLines={2} style={{ color: colors.text }}>
                    {t.body}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={colors.muted} />
              </Pressable>
            ))}
            {!catalog.items.length && (
              <Text style={styles.subtitle}>No templates found. Clear filters or refresh the catalog.</Text>
            )}
            <View style={[layout.row, { justifyContent: "center" }]}>
              <Button
                title="Previous"
                variant="secondary"
                disabled={busy || filters.page <= 1}
                onPress={() => showList({ ...filters, page: filters.page - 1 })}
              />
              <Text style={styles.subtitle}>Page {filters.page}</Text>
              <Button
                title="Next"
                variant="secondary"
                disabled={busy || filters.page * 20 >= catalog.total}
                onPress={() => showList({ ...filters, page: filters.page + 1 })}
              />
            </View>
          </>
        )}
        {view === "editor" && catalog && rights?.edit && (
          <TemplateEditor
            item={item}
            busy={busy}
            languages={catalog.languages}
            draftOnly={catalog.draftOnly ?? {}}
            cancel={() => showList()}
            save={(definition) =>
              run(async () => {
                const saved = await templates<{ item: Item }>(
                  item ? "/" + item.id : "",
                  item ? { ...definition, revision: item.revision } : definition,
                  item ? "PATCH" : "POST",
                );
                return () => {
                  setDetail({ item: saved.item, events: [] });
                  setView("detail");
                };
              })
            }
          />
        )}
        {view === "detail" && detail && item && (
          <View style={layout.panel}>
            <Summary item={item} />
            <View style={layout.preview}>
              {!!item.header && <Text style={styles.title}>{item.header}</Text>}
              <Text style={{ lineHeight: 22, color: colors.text }}>{item.body}</Text>
              {!!item.footer && <Text style={styles.subtitle}>{item.footer}</Text>}
            </View>
            {item.workflow === "DRAFT" && (
              <Text style={styles.subtitle}>Delivery validity on submission · 12 hours</Text>
            )}
            {item.samples?.map((s, i) => (
              <Text
                key={i}
                style={styles.subtitle}
              >{`${item.variables?.[i]?.label ?? ""} {{${i + 1}}} · ${s}`}</Text>
            ))}
            {item.rejection && <Banner>{item.rejection.replaceAll("_", " ")}</Banner>}
            {restriction && <Banner>{restriction}</Banner>}
            {item.lastSyncedAt && (
              <Text style={styles.subtitle}>Status checked · {formatDate(item.lastSyncedAt)}</Text>
            )}
            {item.workflow === "SUBMISSION_UNKNOWN" && (
              <Banner>
                Submission outcome unknown. Check WhatsApp Manager before resolving. No automatic retry will
                occur.
              </Banner>
            )}
            <View style={layout.row}>
              {rights?.edit && ["DRAFT", "SUBMISSION_FAILED"].includes(item.workflow) && (
                <>
                  <Button title="Edit draft" disabled={busy} variant="secondary" onPress={() => edit(true)} />
                  <Button title="Discard" disabled={busy} variant="ghost" onPress={() => act("discard")} />
                </>
              )}
              {rights?.submit && item.workflow === "DRAFT" && !restriction && (
                <Button title="Submit to Meta" loading={busy} onPress={() => act("submit")} />
              )}
              {rights?.owner && rights.submit && item.workflow === "SUBMISSION_UNKNOWN" && (
                <>
                  <Button
                    title="Confirm matching submission"
                    disabled={busy}
                    onPress={() => act("confirm_match")}
                  />
                  <Button
                    title="Confirm absence"
                    disabled={busy}
                    variant="secondary"
                    onPress={() => act("confirm_absent")}
                  />
                </>
              )}
            </View>
            {item.submissions?.map((s) => (
              <Text key={s.id} style={styles.subtitle}>
                {formatDate(s.createdAt)} · {s.state} {s.errorCode}
              </Text>
            ))}
            {detail.events.map((e) => (
              <Text key={e.id} style={styles.subtitle}>
                {formatDate(e.createdAt)} · {e.status} {e.reason}
              </Text>
            ))}
            <View style={layout.row}>
              {(detail.page ?? 1) > 1 && (
                <Button
                  title="Newer history"
                  disabled={busy}
                  onPress={() => open(item, (detail.page ?? 1) - 1)}
                />
              )}
              {detail.more && (
                <Button
                  title="Older history"
                  disabled={busy}
                  onPress={() => open(item, (detail.page ?? 1) + 1)}
                />
              )}
            </View>
          </View>
        )}
        {view === "access" && rights?.owner && (
          <>
            <Text style={layout.heading}>Admin access</Text>
            <Text style={styles.subtitle}>
              Edit includes viewing. Submit includes editing. Changes apply to API requests immediately. Sign
              in again to update navigation.
            </Text>
            {!admins.length && <Text>No active Admins.</Text>}
            {admins.map((a) => (
              <View style={layout.panel} key={a.id}>
                <Text style={styles.title}>{a.name}</Text>
                <Choice
                  options={["Off", "View", "Edit", "Submit"]}
                  value={!a.grant ? "Off" : a.grant.canSubmit ? "Submit" : a.grant.canEdit ? "Edit" : "View"}
                  onChange={async (v) => {
                    if (busy || !(await confirm("Change access", `Set ${a.name} to ${v}?`))) return;
                    await run(async () => {
                      await templates(
                        "/permissions/" + a.id,
                        {
                          enabled: v !== "Off",
                          canEdit: ["Edit", "Submit"].includes(v),
                          canSubmit: v === "Submit",
                        },
                        "PATCH",
                      );
                      return access();
                    });
                  }}
                />
              </View>
            ))}
          </>
        )}
        {view === "audit" && rights?.owner && (
          <>
            <Text style={layout.heading}>Management audit</Text>
            {audit.map((e) => (
              <View style={layout.panel} key={e.id}>
                <Text style={styles.title}>{e.action}</Text>
                <Text selectable style={styles.subtitle}>
                  {formatDate(e.createdAt)} · {e.actorId ?? "System"} · {e.entityId}
                </Text>
              </View>
            ))}
            <View style={layout.row}>
              <Button
                title="Previous"
                disabled={auditPage === 1 || busy}
                onPress={() => history(auditPage - 1)}
              />
              <Button
                title="Next"
                disabled={audit.length < 50 || busy}
                onPress={() => history(auditPage + 1)}
              />
            </View>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
