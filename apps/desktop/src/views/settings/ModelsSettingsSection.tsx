// Models settings section: sign-ins, default model & thinking level, and which of each provider's models are on.

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { IconChevronDownMedium, IconMagnifyingGlass, IconProcessor } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { recommendedModels } from "../../../../../src/shared/recommended-model.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { ProviderMark, providerLabel } from "../../components/ProviderMark.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { resolveThinkingLevels } from "../../models.ts";
import { ModelSignIns } from "./ModelSignIns.tsx";
import { modelsOn, providerOpen, shownModels, switchedModels, toggledProvider } from "./modelGroups.ts";
import { errorText, settingsKeys } from "./queries.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { ModelCatalogSkeleton, ModelDefaultsSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { RawPiModel } from "./types.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface ModelsSettingsSectionProps {
  client: GookoClient;
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}

export function ModelsSettingsSection({ client, controller, loadError }: ModelsSettingsSectionProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const own = useGookoIdentity();
  const { snapshot, snapshotRef, loading, enqueuePatch, patchServer, modelsChanged } = controller;
  const settings = snapshot?.settings;
  // A member's defaults are their own; the model list is the owner's (docs/multi-user.md §0).
  const member = useClient(client, () => client.selfInfo?.user.role === "member");
  const ownDefaults = Object.keys(snapshot?.ownDefaults ?? {}).length > 0;

  // The full provider model catalog, asked for when this page opens; a list from the last visit stays on screen meanwhile.
  const modelsQuery = useQuery({
    queryKey: settingsKeys.models,
    queryFn: async () => (await client.request<{ models: RawPiModel[] }>("list_models", { all: true })).models,
  });
  // A new install's first sign-in picks the default model on the host, a moment after the page read it.
  const mainModel = useClient(client, () => client.conversations.find((c) => c.kind === "main")?.model);
  const shownModel = useRef(mainModel);
  useEffect(() => {
    if (shownModel.current === mainModel) return;
    shownModel.current = mainModel;
    void queryClient.invalidateQueries({ queryKey: settingsKeys.snapshot });
    void queryClient.invalidateQueries({ queryKey: settingsKeys.models });
    modelsChanged();
  }, [mainModel, modelsChanged, queryClient]);
  const allModels = modelsQuery.data;
  const modelsError = modelsQuery.isError ? errorText(modelsQuery.error) : "";
  const refetchModels = modelsQuery.refetch;
  // A list from the last visit is shown but not switched: turning one model off writes the whole list.
  const modelsFresh = modelsQuery.isFetchedAfterMount && !modelsQuery.isFetching && !modelsQuery.isError;
  const [modelQuery, setModelQuery] = useState("");
  // Each provider's switches start folded: the defaults above are what most people change.
  const [openProviders, setOpenProviders] = useState<ReadonlySet<string>>(() => new Set());
  /** Providers whose models that are off are shown too. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  /** How each model switched on this visit stood before: it keeps its place in the list. */
  const [stood, setStood] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const groupedModels = useMemo(() => {
    const map = new Map<string, RawPiModel[]>();
    for (const m of allModels ?? []) {
      const list = map.get(m.provider) ?? [];
      list.push(m);
      map.set(m.provider, list);
    }
    return [...map.entries()].map(([provider, models]) => ({ provider, label: providerLabel(provider), models }));
  }, [allModels]);

  const allRefs = useMemo(() => (allModels ?? []).map((m) => `${m.provider}/${m.id}`), [allModels]);
  // A default the current sign-ins cannot reach (none yet, or its provider signed out): choose another.
  const modelGone = (ref: string | undefined) => Boolean(ref && allModels && !allRefs.includes(ref));
  const enabledSet = useMemo(() => (settings ? modelsOn(settings, allRefs) : new Set<string>()), [settings, allRefs]);

  const toggleModel = (ref: string) =>
    enqueuePatch(async () => {
      const cur = snapshotRef.current?.settings;
      if (!cur) return false;
      const isOn = modelsOn(cur, allRefs).has(ref);
      if (isOn && (ref === cur.model || ref === cur.assistantModel)) {
        toast.info(t("settings.modelCantDisableDefault"));
        return false;
      }
      setStood((prev) => (prev.has(ref) ? prev : new Map(prev).set(ref, isOn)));
      return patchServer({ models: switchedModels(cur, allRefs, ref) }, undefined, true);
    });

  const defaultModelOptions = useMemo(() => {
    const enabled = (allModels ?? []).filter((m) => enabledSet.has(`${m.provider}/${m.id}`));
    const opts = enabled.map((m) => ({
      value: `${m.provider}/${m.id}`,
      label: m.name ?? m.id,
      description: `${providerLabel(m.provider)}${m.contextWindow ? ` · ${t("picker.context", { size: Math.round(m.contextWindow / 1000) })}` : ""}`,
      icon: (
        <span {...stylex.props(settingsStyles.mark)}>
          <ProviderMark provider={m.provider} />
        </span>
      ),
    }));
    if (settings?.model && !opts.some((o) => o.value === settings.model)) {
      const [provider = "", id = settings.model] = settings.model.split("/");
      opts.unshift({
        value: settings.model,
        label: id,
        description: providerLabel(provider),
        icon: (
          <span {...stylex.props(settingsStyles.mark)}>
            <ProviderMark provider={provider} />
          </span>
        ),
      });
    }
    return opts;
  }, [allModels, enabledSet, settings?.model, t]);

  // The thinking levels a model takes, as options; empty when it does not think at all.
  const thinkingOptionsFor = (ref: string | undefined, inherit?: string) => {
    const labelMap: Record<string, string> = {
      off: t("settings.thinkingOff"),
      minimal: t("settings.thinkingMinimal"),
      low: t("settings.thinkingLow"),
      medium: t("settings.thinkingMedium"),
      high: t("settings.thinkingHigh"),
      xhigh: t("settings.thinkingXhigh"),
      max: t("settings.thinkingMax"),
    };
    const chosen = (allModels ?? []).find((m) => `${m.provider}/${m.id}` === ref);
    const levels = chosen ? resolveThinkingLevels(chosen) : ["off", "low", "medium", "high", "xhigh", "max"];
    const supported = levels.filter((lvl) => lvl in labelMap);
    if (supported.length <= 1 && supported[0] === "off") return [];
    const levels_ = supported.map((lvl) => ({ value: lvl, label: labelMap[lvl]! }));
    return inherit ? [{ value: "", label: inherit }, ...levels_] : levels_;
  };
  // Two independent defaults; the assistants' shows what it is (settings from before the split: the sessions').
  const assistantModelRef = settings?.assistantModel ?? settings?.model;
  const assistantThinking = settings?.assistantThinkingLevel === "default" ? "" : (settings?.assistantThinkingLevel ?? settings?.thinkingLevel ?? "");
  const sessionThinkingOptions = thinkingOptionsFor(settings?.model, t("settings.thinkingDefault"));
  // Explicit levels only: a running assistant cannot be put back on "the model's default" (Pi takes a level, not a reset).
  const assistantThinkingOptions = thinkingOptionsFor(assistantModelRef);

  // A model change drops a thinking level the new model does not take.
  const saveModel = (key: "model" | "assistantModel", value: string, thinkingKey: "thinkingLevel" | "assistantThinkingLevel") =>
    void enqueuePatch(async () => {
      const cur = snapshotRef.current?.settings;
      const target = (allModels ?? []).find((m) => `${m.provider}/${m.id}` === value);
      const supported = target ? resolveThinkingLevels(target) : undefined;
      const level = thinkingKey === "assistantThinkingLevel" ? (cur?.assistantThinkingLevel ?? cur?.thinkingLevel) : cur?.thinkingLevel;
      const clear = Boolean(level && level !== "default" && supported && !supported.includes(level));
      const reset = thinkingKey === "assistantThinkingLevel" ? "default" : "";
      return patchServer(clear ? { [key]: value, [thinkingKey]: reset } : { [key]: value }, undefined, true);
    });
  const thinkingSelect = (options: { value: string; label: string }[], value: string, save: (value: string) => Record<string, string>, label: string) =>
    allModels === undefined && !modelsError ? (
      <Loading label={t("chat.loading")}>
        <Skeleton width={112} height={32} radius={8} />
      </Loading>
    ) : options.length > 0 ? (
      <Select
        xstyle={settingsStyles.selectThinking}
        aria-label={label}
        value={options.some((o) => o.value === value) ? value : ""}
        placeholder={t("settings.thinkingDefault")}
        options={options}
        onChange={(next) => void enqueuePatch(() => patchServer(save(next), undefined, true))}
      />
    ) : null;

  const query = modelQuery.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    const order = new Map((settings?.models ?? []).map((ref, i) => [ref, i]));
    const recommended = new Set(groupedModels.flatMap((g) => recommendedModels(g.models)));
    const dated = /-\d{8}$/;
    const rank = (m: RawPiModel) => {
      const ref = `${m.provider}/${m.id}`;
      if (ref === settings?.model || ref === settings?.assistantModel) return 0;
      if (stood.get(ref) ?? enabledSet.has(ref)) return 1;
      if (recommended.has(m)) return 2;
      return dated.test(m.id) ? 4 : 3;
    };
    const sortModels = (list: RawPiModel[]) =>
      [...list].sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        if (ra !== rb) return ra - rb;
        if (ra === 1) {
          const oa = order.get(`${a.provider}/${a.id}`) ?? 9999;
          const ob = order.get(`${b.provider}/${b.id}`) ?? 9999;
          if (oa !== ob) return oa - ob;
        }
        return (a.name ?? a.id).localeCompare(b.name ?? b.id);
      });
    return groupedModels
      .map((g) => {
        const found = g.models.filter((m) => {
          if (!query) return true;
          return (
            m.id.toLowerCase().includes(query) ||
            (m.name ?? "").toLowerCase().includes(query) ||
            g.provider.toLowerCase().includes(query) ||
            g.label.toLowerCase().includes(query)
          );
        });
        const refOf = (m: RawPiModel) => `${m.provider}/${m.id}`;
        const { shown, more } = shownModels(sortModels(found), { refOf, on: enabledSet, before: stood, unfolded: Boolean(query) || unfolded.has(g.provider) });
        return { ...g, total: g.models.length, onCount: g.models.filter((m) => enabledSet.has(refOf(m))).length, models: shown, more };
      })
      .filter((g) => g.models.length > 0);
  }, [groupedModels, query, enabledSet, stood, unfolded, settings?.model, settings?.models, settings?.assistantModel]);

  const toggleProvider = (id: string) => setOpenProviders((prev) => toggledProvider(prev, id));

  return (
    <>
      <SettingsPageHeader title={t("settings.models")} />

      {!member && (
        <ModelSignIns
          client={client}
          onChanged={(signedIn) => {
            // A sign-in turns models on (src/model-auth/offer.ts): its group shows which.
            if (signedIn) setOpenProviders((prev) => new Set(prev).add(signedIn));
            void queryClient.invalidateQueries({ queryKey: settingsKeys.snapshot });
            void refetchModels();
            modelsChanged();
          }}
        />
      )}

      <SettingsSectionHeader
        title={t("settings.defaultsSection")}
        description={member ? t("settings.defaultsOwnHint") : undefined}
        first={member}
        action={
          member && ownDefaults ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void enqueuePatch(() =>
                  patchServer({ model: "", mainModel: "", thinkingLevel: "", assistantModel: "", assistantThinkingLevel: "" }, undefined, true),
                )
              }
            >
              {t("settings.defaultsReset")}
            </Button>
          ) : undefined
        }
      />
      {loading ? (
        <ModelDefaultsSkeleton label={t("chat.loading")} />
      ) : settings ? (
        <>
          <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.defaultsSection")}>
            <div {...stylex.props(settingsStyles.row)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.sessionDefault")}</b>
                <small {...stylex.props(settingsStyles.labelDesc, modelGone(settings.model) && settingsStyles.errorText)}>
                  {modelGone(settings.model) ? t("settings.modelUnavailable") : t("settings.sessionDefaultHint")}
                </small>
              </span>
              <span {...stylex.props(settingsStyles.modelControls)}>
                <Select
                  xstyle={[settingsStyles.field, settingsStyles.selectModelBeside]}
                  aria-label={t("settings.sessionDefault")}
                  value={settings.model}
                  placeholder={t("picker.choose")}
                  disabled={defaultModelOptions.length === 0}
                  options={defaultModelOptions}
                  onChange={(value) => saveModel("model", value, "thinkingLevel")}
                />
                {thinkingSelect(
                  sessionThinkingOptions,
                  settings.thinkingLevel ?? "",
                  (next) => ({ thinkingLevel: next }),
                  `${t("settings.sessionDefault")} · ${t("settings.defaultThinking")}`,
                )}
              </span>
            </div>
            <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.assistantDefault")}</b>
                <small {...stylex.props(settingsStyles.labelDesc, modelGone(assistantModelRef) && settingsStyles.errorText)}>
                  {modelGone(assistantModelRef) ? t("settings.modelUnavailable") : t("settings.assistantDefaultHint", { name: own.name })}
                </small>
              </span>
              <span {...stylex.props(settingsStyles.modelControls)}>
                <Select
                  xstyle={[settingsStyles.field, settingsStyles.selectModelBeside]}
                  aria-label={t("settings.assistantDefault")}
                  value={assistantModelRef ?? ""}
                  disabled={defaultModelOptions.length === 0}
                  options={defaultModelOptions}
                  onChange={(value) => saveModel("assistantModel", value, "assistantThinkingLevel")}
                />
                {thinkingSelect(
                  assistantThinkingOptions,
                  assistantThinking,
                  (next) => ({ assistantThinkingLevel: next }),
                  `${t("settings.assistantDefault")} · ${t("settings.defaultThinking")}`,
                )}
              </span>
            </div>
          </section>

          <SettingsSectionHeader
            title={t("settings.modelList")}
            description={t(member ? "settings.ownerManaged" : "settings.modelListHint")}
            action={
              (allModels?.length ?? 0) > 0 ? (
                <TextField
                  xstyle={settingsStyles.headSearch}
                  size="sm"
                  type="search"
                  prefix={<Icon icon={IconMagnifyingGlass} />}
                  value={modelQuery}
                  placeholder={t("settings.modelsSearch")}
                  aria-label={t("settings.modelsSearch")}
                  onChange={(e) => setModelQuery(e.target.value)}
                  clearable
                  onClear={() => setModelQuery("")}
                />
              ) : undefined
            }
          />

          {/* A failed refresh keeps the last list on screen (its switches wait for a fresh one), with the error and a retry. */}
          {modelsError && (
            <section {...stylex.props(settingsStyles.card)}>
              <div {...stylex.props(settingsStyles.row)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
                  <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{modelsError}</small>
                </span>
                <Button size="sm" variant="secondary" onClick={() => void refetchModels()}>
                  {t("settings.retry")}
                </Button>
              </div>
            </section>
          )}
          {allModels === undefined ? (
            !modelsError && <ModelCatalogSkeleton label={t("chat.loading")} />
          ) : allModels.length === 0 ? (
            <EmptyState
              icon={IconProcessor}
              title={t("settings.modelsEmpty")}
              text={t(member ? "settings.modelsEmptyMemberHint" : "settings.modelsEmptyHint")}
              xstyle={settingsStyles.empty}
            />
          ) : visibleGroups.length === 0 ? (
            <EmptyState
              icon={IconMagnifyingGlass}
              title={t("settings.modelsNoMatch", { query: modelQuery.trim() })}
              xstyle={settingsStyles.empty}
              action={
                <Button size="sm" variant="secondary" onClick={() => setModelQuery("")}>
                  {t("settings.modelsClearSearch")}
                </Button>
              }
            />
          ) : (
            <div {...stylex.props(settingsStyles.providers)}>
              {visibleGroups.map((group) => {
                const isOpen = providerOpen(openProviders, group.provider, query);
                return (
                  <section
                    key={group.provider}
                    {...stylex.props(settingsStyles.card, settingsStyles.cardFlushTop)}
                    data-open={isOpen || undefined}
                    aria-label={group.label}
                  >
                    <button
                      type="button"
                      {...stylex.props(settingsStyles.providerHead, isOpen && settingsStyles.providerHeadOpen)}
                      aria-expanded={isOpen}
                      onClick={() => toggleProvider(group.provider)}
                    >
                      <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                        <ProviderMark provider={group.provider} />
                      </span>
                      <b {...stylex.props(settingsStyles.providerHeadTitle)}>{group.label}</b>
                      <StatusText dot={false}>
                        {group.onCount}/{group.total}
                      </StatusText>
                      <Icon
                        icon={IconChevronDownMedium}
                        size={12}
                        className={stylex.props(settingsStyles.providerChevron, isOpen && settingsStyles.providerChevronOpen).className}
                      />
                    </button>
                    <div {...stylex.props(settingsStyles.providerBody, isOpen && settingsStyles.providerBodyOpen)} inert={!isOpen}>
                      <div {...stylex.props(settingsStyles.providerBodyClip)}>
                        {group.models.map((m) => {
                          const ref = `${m.provider}/${m.id}`;
                          const on = enabledSet.has(ref);
                          const isDefault = ref === settings.model;
                          const isAssistantDefault = ref === settings.assistantModel;
                          const metaParts = [m.id];
                          if (m.contextWindow) metaParts.push(t("picker.context", { size: Math.round(m.contextWindow / 1000) }));
                          if (m.reasoning) metaParts.push(t("settings.modelReasoning"));
                          return (
                            <div key={ref} {...stylex.props(settingsStyles.row, settingsStyles.modelRow)} data-off={!on || undefined}>
                              <span {...stylex.props(settingsStyles.label, !on && settingsStyles.labelOff)}>
                                <b {...stylex.props(settingsStyles.labelTitle)}>
                                  {m.name ?? m.id}
                                  {(isDefault || isAssistantDefault) && (
                                    <StatusText dot={false}>
                                      {[isDefault && t("settings.modelDefaultBadge"), isAssistantDefault && t("settings.modelAssistantBadge")]
                                        .filter(Boolean)
                                        .join(" · ")}
                                    </StatusText>
                                  )}
                                </b>
                                <small {...stylex.props(settingsStyles.labelDesc, sharedStyles.mono)}>{metaParts.join(" · ")}</small>
                              </span>
                              <Switch
                                aria-label={m.name ?? m.id}
                                checked={on}
                                disabled={member || !modelsFresh}
                                onCheckedChange={() => void toggleModel(ref)}
                              />
                            </div>
                          );
                        })}
                        {group.more > 0 && (
                          <button
                            type="button"
                            {...stylex.props(settingsStyles.moreModels)}
                            onClick={() => setUnfolded((prev) => new Set(prev).add(group.provider))}
                          >
                            {t("settings.modelsMore", { count: group.more })}
                          </button>
                        )}
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </>
      ) : (
        loadError
      )}
    </>
  );
}
