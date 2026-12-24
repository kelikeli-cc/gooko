// The assistant layer on top of the conversation host: Gooko's main conversation (SOUL, the owner's USER.md, memory
// index, notes about sessions), project sessions (worktree, prepare, first message) and the tools the main
// conversation calls through the bridge (create / list / inspect / message sessions).
//
// How the main conversation hears about sessions (two tiers):
// - A session Gooko opened with follow_up_on_complete wakes it when it settles (`/gooko-wake`, a bridge command that
//   injects the notes as a custom message and starts a turn), and so does what a session sends it (`send_to_assistant`).
// - Other sessions report nothing when they stop: Gooko looks one up (list_sessions, get_session_digest) when it needs
//   to. Notes that do not wake (a session it made failed to start, a stop it was waiting on) reach Gooko at the start of
//   the owner's next message.

import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  assistantConversationId,
  assistantDir,
  commitAssistantHome,
  commitsSettled,
  deleteAssistant,
  ensureSharedGit,
  listAssistants,
  readAssistant,
  type SaveAssistantInput,
  saveAssistant,
  VALID_ASSISTANT_ID,
} from "./assistant.ts";
import { ConversationStatusTracker } from "./attention/status.ts";
import { withTint } from "./avatar-hue.ts";
import { syncAvatarRef } from "./avatar-store.ts";
import { NotesBackgroundSource } from "./background/notes-source.ts";
import { type BackgroundPump, createHostBackgroundPump } from "./background/pump.ts";
import { clientError, pick } from "./client-errors.ts";
import { REFUSALS } from "./command-refusals.ts";
import { ComputerController, type DriverSetup } from "./computer-control.ts";
import type { ConversationHost, Launch, SettledRun } from "./conversations.ts";
import { cleanFilesTmpDir } from "./files/blobs.ts";
import { Browsers, computerDriver, leaseView } from "./gooko/browsers.ts";
import { handleGookoDialog } from "./gooko/dialog.ts";
import { createGreeting, type FirstModel } from "./gooko/first-model.ts";
import type { Greeter } from "./gooko/greeter.ts";
import {
  type ActiveRoutineRun,
  type CreateSession,
  clip,
  isAutomationAllowed,
  loadPrSummaries,
  MAIN,
  prBadgeIn,
  prSummaryFromInfo,
  resolveExtraDirs,
  shouldAutoGreetConversation,
  summarizeSessionList,
  updatePrSummary,
} from "./gooko/helpers.ts";
import { identityAvatar } from "./gooko/identity.ts";
import { buildLaunch } from "./gooko/launch.ts";
import { ensureEveryonesGooko } from "./gooko/person.ts";
import { handleGookoRequest } from "./gooko/requests.ts";
import { settleAfterRestart } from "./gooko/restart.ts";
import { settingsSnapshot } from "./gooko/settings-requests.ts";
import { hasOtherActiveFollowUp, reportAssistantSettlement, reportSessionSettlement, type SettlementReportDeps, stopJobFor } from "./gooko/settled.ts";
import { ConversationTeardown } from "./gooko/teardown.ts";
import { UpkeepCoordinator } from "./gooko/upkeep.ts";
import { WakeGate } from "./gooko/wake-gate.ts";
import type { GookoHome } from "./home.ts";
import { HostActivity } from "./host-activity.ts";
import { hostDisplayName } from "./hostname.ts";
import { Jobs } from "./jobs/jobs.ts";
import { KeepAwakeController } from "./keep-awake.ts";
import { LeaseManager } from "./lease.ts";
import { MacApps } from "./mac-apps/helper.ts";
import { Machines } from "./machines/machines.ts";
import { createMcpLive, type McpLive } from "./mcp/live.ts";
import { devicesSnapshot } from "./members.ts";
import { ModelAuthLive } from "./model-auth/live.ts";
import { mainOf } from "./people.ts";
import {
  ensureProjectsGit,
  loadProjects,
  PORT_SPAN,
  PrepareQueue,
  type Project,
  projectCommitsSettled,
  projectInfos,
  slugify,
  sweepOrphanWarmSlots,
  sweepTrash,
} from "./projects.ts";
import type {
  AssistantInfo,
  AutomationStatusResponse,
  ClientContext,
  ConversationPrSummary,
  OnlineDeviceInfo,
  PrInfo,
  ProjectInfo,
  RequestMethod,
  ScheduleInfo,
} from "./protocol.ts";
import { createReadGate } from "./push/reads.ts";
import type { PushClientPresence, PushService } from "./push/service.ts";
import { createPushService, notifyPushForFailureStreak, notifyPushForInTurnAsk, notifyPushForSettled, notifyPushForStored } from "./push/triggers.ts";
import { startGookoReaper } from "./reaper.ts";
import { personLanguage } from "./reply-language.ts";
import {
  executeRoutineRun,
  failureStreakNote,
  type RoutineContext,
  routineModel,
  routinePrecheckEnv,
  routineTargetConversation,
  saveRoutineSchedule,
  watchExpiredNote,
} from "./routines/run.ts";
import { RoutineScheduler, type ScheduleInput } from "./routines/scheduler.ts";
import { routineSecretNotices } from "./routines/secrets.ts";
import { keepScratchPruned } from "./scratch.ts";
import { archiveSession, type PutAwayOptions } from "./sessions/archive.ts";
import { DelegationBatches } from "./sessions/delegation-batches.ts";
import { planSessionWorktrees } from "./sessions/layout.ts";
import {
  type AddSessionWorktreeOptions,
  addSessionWorktree,
  buildSetupProgress,
  deliverFirstMessage,
  runSessionSetup,
  type SessionLifecycleContext,
  type SetupTracker,
} from "./sessions/lifecycle.ts";
import { PrFollower, refreshPrBadge } from "./sessions/pr-follow.ts";
import { sessionFolderHooks, setupAction } from "./sessions/revive.ts";
import { SessionRunner } from "./sessions/runner.ts";
import { WarmPool } from "./sessions/warm-pool.ts";
import { assistantDefaults, loadPersonSettings, loadSettings, mainDefaults, pinFolderDefaults, settingsFor, THINKING_LEVELS } from "./settings.ts";
import { USUAL_THINKING_LEVEL } from "./shared/thinking.ts";
import type { ConversationRow, NoteDetails, NotePriority, Store } from "./store.ts";
import { TaskWatch } from "./tasks/watch.ts";
import { SecretVaults } from "./vault/vaults.ts";

export { shouldWakeMainForSession } from "./gooko/helpers.ts";
export { type CreateSession, isAutomationAllowed, MAIN, shouldAutoGreetConversation };

export class Gooko {
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #host: ConversationHost;
  readonly #prepare = new PrepareQueue();
  readonly #runner = new SessionRunner();
  readonly #scheduler: RoutineScheduler;
  readonly #prFollow: PrFollower;
  readonly #background: Jobs;
  readonly #mcp: McpLive;
  readonly #modelAuth: ModelAuthLive;
  readonly #upkeep: UpkeepCoordinator;
  readonly #leases = new LeaseManager();
  readonly #browsers: Browsers;
  readonly #computer: ComputerController;
  readonly #macApps: MacApps;
  readonly machines: Machines;
  readonly hostActivity = new HostActivity();
  readonly #keepAwake = new KeepAwakeController();
  readonly #secrets: SecretVaults;
  readonly push: PushService;
  readonly reads = createReadGate({ hostActivity: this.hostActivity, presence: () => this.#presence, host: () => this.#host, push: () => this.push });
  readonly tasks: TaskWatch; // what was handed to assistants, kept in step with its sessions (src/tasks/watch.ts)
  #presence: PushClientPresence = { devicesForUser: () => [] };
  readonly #maxRunningSessions: number;
  readonly #activeRuns = new Map<string, ActiveRoutineRun>();
  readonly #setupTrackers = new Map<string, SetupTracker>();
  #setupAttemptSeq = 0;
  readonly #prCache = new Map<string, ConversationPrSummary>();
  readonly #warm: WarmPool;
  readonly #syncingSessions = new Set<string>();
  readonly #archivingSessions = new Set<string>();
  readonly #greeter: Greeter;
  readonly #firstModel: FirstModel;
  readonly #autoGreet: boolean;
  readonly #status = new ConversationStatusTracker();
  readonly #wakeGate: WakeGate;
  readonly #notesSource: NotesBackgroundSource;
  readonly #pump: BackgroundPump;
  readonly #teardown = new ConversationTeardown();
  readonly #consecutiveErrorWakes = new Map<string, number>();
  readonly #wakeDebounceMs: number;
  readonly #batches = new DelegationBatches();
  #draining = false;
  #lastRunningHostCount = 0;
  readonly #stopController = new AbortController();
  /** Session setups and first messages in progress (waited for on shutdown). */
  readonly #jobs = new Set<Promise<void>>();
  readonly #projectWatchers = new Set<(projects: ProjectInfo[]) => void>();
  readonly #assistantWatchers = new Set<(assistants: AssistantInfo[]) => void>();
  #onlineDevicesProvider: () => readonly OnlineDeviceInfo[] = () => [];
  #disconnectDevice: (deviceId: string) => void = () => undefined;
  #renameDevice: (deviceId: string, name: string) => void = () => undefined;

  constructor(
    home: GookoHome,
    store: Store,
    host: ConversationHost,
    options: {
      maxRunningSessions?: number;
      scheduler?: boolean;
      autoGreet?: boolean;
      wakeDebounceMs?: number;
      secrets?: SecretVaults;
      driver?: Pick<DriverSetup, "daemon" | "app">;
    } = {},
  ) {
    this.#home = home;
    this.#store = store;
    this.#host = host;
    this.#autoGreet = options.autoGreet !== false;
    this.#wakeDebounceMs = Math.max(0, options.wakeDebounceMs ?? 2_500);
    // The computer and everyone's browser share one cua-driver connection: browsers' calls go through the computer's.
    this.#browsers = new Browsers(
      home,
      store,
      this.#leases,
      computerDriver(() => this.#computer),
      () => this.push,
    );
    this.#computer = new ComputerController(
      this.#leases,
      this.#browsers.computerPeople((id) => this.#host.isRunning(id)),
      this.hostActivity,
      {
        ...options.driver,
        // A conversation gets the tools when its Pi starts: the ones open now start again, between their turns.
        installed: () => void Promise.allSettled(this.#host.list().map((c) => this.#host.recycle(c.id))),
      },
    );
    this.#macApps = new MacApps(home);
    this.machines = new Machines({ home, store, recycle: (id) => this.#host.recycle(id) });
    cleanFilesTmpDir(home);
    this.#secrets = options.secrets ?? new SecretVaults(home, store);
    // Retire pre-restart `update` cards before clients connect or timers arm (callbacks wire after boot init).
    store.attention.retireUpdatesOnBoot();
    this.#wakeGate = new WakeGate({
      isArchived: (id) => !store.conversation(id) || store.conversation(id)?.status === "archived" || store.tasks.finishedByPerson(id),
      awaitingOwnerInput: (id) => this.#store.attention.hasOpen(id),
      isRunning: (id) => host.isRunning(id),
      sessionSlotFree: (id) => host.sessionSlotFree(id),
      isBusy: (id) => host.isBusy(id) || this.#syncingSessions.has(id),
      busyRetryMs: Math.max(500, this.#wakeDebounceMs),
    });
    this.#notesSource = new NotesBackgroundSource({
      store,
      isRunning: (id) => host.isRunning(id),
      waitingForBatch: (id) => {
        const subjects = store.pendingNoteSubjects(id, { actionOnly: true });
        return subjects.length > 0 && subjects.every((s) => this.#hasOtherActiveFollowUp(s, id));
      },
      onBeforeClaim: (id) => this.#batches.woken(id, (s) => store.conversation(s)?.followUp === true),
      onNotesDelivered: (id) => host.notifyNotesChanged(id),
      debounceMs: this.#wakeDebounceMs,
    });
    this.#pump = createHostBackgroundPump(store, host, this.#wakeGate, {
      isStopped: () => this.#draining || this.#stopController.signal.aborted,
      retryMs: Math.max(2_000, this.#wakeDebounceMs),
    });
    this.push = createPushService(home, store, this.#secrets, () => this.#presence);
    this.tasks = new TaskWatch(home, store, host, (e) => void this.push.notify(e).catch(() => undefined), this.archive.bind(this), this.push);
    if (options.scheduler !== false) this.push.sweepOrphans();
    this.#mcp = createMcpLive(home, store, host, (id, subject, text) => this.#noteTo(id, subject, text, { wake: true }));
    this.#modelAuth = new ModelAuthLive(
      { home, store, host, push: this.push },
      (id, subject, text, details) => this.#noteTo(id, subject, text, { details }),
      () => this.#firstModel.changed(),
    );
    const greeting = createGreeting({
      home,
      store,
      host,
      providers: () => this.#modelAuth.manager.providers(),
      modelsFetched: () => this.#modelAuth.manager.modelsFetched(),
      assistants: () => this.assistants(),
      stopped: () => this.#stopController.signal.aborted || this.#draining,
    });
    this.#greeter = greeting.greeter;
    this.#firstModel = greeting.firstModel;
    this.#upkeep = new UpkeepCoordinator({
      home,
      store,
      host,
      noteTo: (id, subject, text) => this.#noteTo(id, subject, text, false),
      sweepPushOrphans: () => this.push.sweepOrphans(),
    });
    // Ordered conversation retirement cleanup shared by session archival and assistant deletion.
    this.#teardown
      .addSync("leases", (id) => this.#leases.releaseAll(id))
      .addSync("computer", (id) => this.#computer.releaseConversation(id))
      .addSync("backgroundPump", (id) => {
        this.#pump.cancel(id);
        this.#notesSource.forget(id);
        this.#prFollow.clearConversation(id);
      })
      .addSync("batches", (id) => {
        this.#batches.woken(id);
        this.#batches.forget(id);
      })
      .addSync("attention", (id) => {
        this.#store.attention.resolveConversation(id, "retired", "retire");
        this.#status.forget(id);
      })
      .addSync("secrets", (id) => this.#clearConversationSecrets(id))
      .addSync("errorWakes", (id) => this.#consecutiveErrorWakes.delete(id))
      .addSync("draft", (id, meta) => {
        if (!meta.draftCleared) this.#store.deleteDraft(id);
      })
      .addSync("temporaryFileRefs", (id) => this.#store.files.deleteTemporaryConversationRefs(id))
      .addSync("memory", (id) => this.#store.memory.forget(id))
      .addSync("greeter", (id) => this.#greeter.forget(id))
      .addSync("tasks", (id, meta) => {
        const userId = meta.userId ?? meta.row?.userId;
        if ((meta.kind ?? meta.row?.kind) === "assistant" && userId) this.tasks.assistantGone(userId, id);
      })
      .addSync("followUp", (id, meta) => {
        const row = meta.row;
        if (row?.followUp && row.ownerConversation !== id) {
          this.#store.setFollowUp(id, false);
          this.#wakeOwnerIfUnblocked(row.ownerConversation, id);
        }
      })
      .addAsync("backgroundJobs", (id) => this.#background.stopConversation(id));
    pinFolderDefaults(home);
    const startupSettings = loadSettings(home);
    this.#keepAwake.setMode(startupSettings.keepAwake);
    ensureSharedGit(home);
    ensureProjectsGit(home);
    loadPrSummaries(store, this.#prCache);
    this.#maxRunningSessions = options.maxRunningSessions ?? 3;
    // Everyone's own Gooko (src/gooko/person.ts), on the model the settings give it.
    const people = ensureEveryonesGooko(home, store, host);
    const mains = people.map(mainOf);
    // Who else uses this Gooko is part of every launch (send_to_member, <privacy>): renew the processes when it changes.
    const activePeople = () =>
      store.accounts
        .listUsers()
        .flatMap((u) => (u.status === "active" ? [`${u.id}:${u.name}`] : []))
        .join("\n");
    let active = activePeople();
    store.accounts.onChange(() => {
      if (activePeople() === active) return;
      active = activePeople();
      for (const row of store.listConversations()) void host.recycle(row.id).catch(() => undefined);
    });
    // Each on their person's defaults (settingsFor: the instance's, with their own on top).
    const defaultsOf = (userId: string) => assistantDefaults(settingsFor(home, userId));
    for (const userId of people) {
      const id = mainOf(userId);
      const desired = mainDefaults(settingsFor(home, userId));
      const row = store.conversation(id);
      if (row && row.model !== desired.model) store.setModel(id, desired.model, row.thinking ?? desired.thinking ?? null);
    }
    // Sync specialist assistant directories on disk into active conversations.
    const specialistList = listAssistants(home);
    const activeSpecialistConvIds = new Set<string>();
    for (const assistant of specialistList) {
      const convId = assistant.conversationId;
      activeSpecialistConvIds.add(convId);
      const dir = assistantDir(home, assistant.userId, assistant.id);
      const desiredModel = assistant.model ?? defaultsOf(assistant.userId).model;
      const desiredThinking = assistant.thinking ?? defaultsOf(assistant.userId).thinking;
      const existing = store.conversation(convId);
      if (!existing) {
        store.upsertConversation({
          id: convId,
          kind: "assistant",
          cwd: dir,
          title: assistant.name,
          userId: assistant.userId,
          ownerConversation: mainOf(assistant.userId),
          origin: "owner",
          status: "ready",
          model: desiredModel,
          thinking: desiredThinking,
        });
      } else {
        if (existing.title !== assistant.name) store.setTitle(convId, assistant.name);
        if (existing.status === "archived") store.setStatus(convId, "ready");
        if (existing.model !== desiredModel) store.setModel(convId, desiredModel, existing.thinking ?? desiredThinking ?? null);
      }
      store.reconcileNotes(convId);
      store.releaseClaims(convId);
    }
    settleAfterRestart(home, store, activeSpecialistConvIds);
    for (const id of mains) {
      store.reconcileNotes(id);
      store.releaseClaims(id);
    }
    sweepTrash(this.#trashLedger());
    keepScratchPruned(home, (id) => store.conversation(id), this.#stopController.signal);
    for (const p of loadProjects(home)) {
      if (p.git) void sweepOrphanWarmSlots(p).catch(() => undefined);
    }
    // Owners with undelivered actionable notes (deferred completions, cut-off delegated setups, urgent notices): queue a boot delay.
    const ownersToWake = new Set<string>([...mains, ...activeSpecialistConvIds]);
    for (const ownerId of ownersToWake) {
      if (store.hasUnclaimedActionNotes(ownerId)) this.#notesSource.noteArrived(ownerId, { delayMs: 3000 });
    }
    host.setHooks({
      launch: (row) => this.#launch(row),
      ...sessionFolderHooks(() => this.#sessionCtx()),
      beforeCommand: (id, cmd, actor) => {
        if (cmd.type !== "abort" && this.#syncingSessions.has(id))
          return { en: "Syncing with the base branch. Send it in a moment.", zh: "正在同步基础分支，请稍后再发送" };
        // A disabled person's conversations take no new work (wake-ups, routines, notes); stopping still works.
        if (cmd.type !== "abort" && this.#store.accounts.user(this.#store.conversation(id)?.userId ?? "")?.status === "disabled") return REFUSALS.disabled;
        if (actor.kind === "owner" || actor.kind === "assistant") this.#consecutiveErrorWakes.delete(id);
        if (actor.kind === "assistant" && cmd.type !== "abort")
          this.#batches.prompted(this.#store.conversation(id), actor.conversationId, cmd.type === "steer" && host.isRunning(id));
        return undefined;
      },
      ownMessage: (row, message) => this.tasks.personWrote(row, message),
      dialog: (...call) => this.#dialog(...call),
      settled: (row, run) => this.#settled(row, run),
      stored: (row, entries) => this.#stored(row, entries),
      enrich: (row) => this.#enrichConversation(row),
      dockNotices: (id) => [
        ...routineSecretNotices({ store: this.#store, secrets: this.#secrets.ofConversation(id) }, id).map((n) => ({ kind: "routine_secret" as const, ...n })),
        ...this.#mcp.notices(id).map((n) => ({ kind: "mcp_signin" as const, ...n })),
      ],
      runningChanged: (id) => this.#recomputeStatus(id),
      backgroundRelease: (id, reason) => this.#pump.releaseUnpersisted(id, reason),
      slotFreed: (userId, excludeId) => this.#pump.slotFreed(userId, excludeId),
      askPushDue: (id, callId) => this.#notifyAsk(id, callId),
    });
    if (this.#autoGreet) {
      this.#greeter.scheduleNew([...mains, ...activeSpecialistConvIds]);
      this.#firstModel.changed();
    }
    this.#warm = new WarmPool({
      home,
      prepare: this.#prepare,
      stopSignal: this.#stopController.signal,
      changed: () => this.#projectsChanged(),
      trackJob: (job) => this.#trackJob(job),
    });
    this.#warm.start();
    host.watchList((conversations) => {
      this.#lastRunningHostCount = conversations.filter((c) => c.running).length;
      this.#syncKeepAwake();
    });
    this.#scheduler = new RoutineScheduler(store, {
      precheckEnv: (schedule) => routinePrecheckEnv(this.#routineCtx(), schedule),
      languageOf: (userId) => personLanguage(this.#home, this.#store, userId),
      isPaused: (userId) => loadPersonSettings(this.#home, userId).routinesPaused,
      isHeld: (schedule) => this.#modelAuth.holds(routineModel(this.#routineCtx(), schedule)),
      executeRun: (schedule, run) => executeRoutineRun(this.#routineCtx(), schedule, run),
      deliveryTarget: (schedule) => routineTargetConversation(this.#home, schedule),
      deliver: (schedule, _runId, _result) => {
        const target = routineTargetConversation(this.#home, schedule);
        if (this.#store.setUnread(target, true)) this.#host.listChanged();
        this.#flushDeliveries(target);
      },
      onFailureStreak: (schedule, summary, status) => {
        const target = routineTargetConversation(this.#home, schedule);
        const text = failureStreakNote(summary, status, personLanguage(this.#home, this.#store, schedule.userId));
        this.#noteTo(target, schedule.id, text, { details: { kind: "routine", routine: schedule.name } });
        if (this.#store.setUnread(target, true)) this.#host.listChanged();
        notifyPushForFailureStreak(this.push, { home: this.#home, store: this.#store }, schedule, target, summary);
      },
      onWatchExpired: (schedule) => {
        const target = routineTargetConversation(this.#home, schedule);
        const text = watchExpiredNote(personLanguage(this.#home, this.#store, schedule.userId));
        this.#noteTo(target, schedule.id, text, { details: { kind: "routine", routine: schedule.name } });
        if (this.#store.setUnread(target, true)) this.#host.listChanged();
        this.tasks.followUpCame(schedule, text);
      },
      onWatchResult: (schedule, summary) => this.tasks.followUpCame(schedule, summary),
    });
    this.#prFollow = new PrFollower({
      ...{ home, store, host, prSummary: (id: string) => this.#prCache.get(id), onPoke: (id: string) => this.#pump.poke(id) },
      setPrSummary: (id, pr) => updatePrSummary(store, this.#prCache, id, pr) && host.listChanged(),
    });
    this.tasks.hasOpenPr = (id) => this.#prFollow.hasOpenPr(id);
    this.tasks.stopWork = (id) => void Promise.allSettled([this.#runner.stop(id, false), this.#background.stopConversation(id)]);
    this.#background = new Jobs({ home, store, host, held: () => this.#draining, onChange: () => host.listChanged(), onPoke: (id) => this.#pump.poke(id) });
    this.#pump.register(this.#notesSource).register(this.#background).register(this.#prFollow);
    this.#store.startSearchBackfill(this.#stopController.signal);
    // Wire attention callbacks & start expiry timer BEFORE background sources start or boot-reconcile.
    store.attention.setCallbacks({
      onChanged: (id) => {
        this.#host.broadcastDock(id);
        this.#recomputeStatus(id);
      },
      onResolved: (row) => {
        if (row.kind === "secret" && this.#store.attention.firstOpenSecret(row.conversationId)) this.#host.listChanged();
      },
      onUnblocked: (id) => this.#pump.poke(id),
    });
    store.attention.start();
    if (options.scheduler !== false) {
      this.#background.start(this.#stopController.signal, { deferInitialPoke: true });
      this.#scheduler.start();
      this.#prFollow.start();
      this.#modelAuth.start();
      for (const target of store.pendingScheduleRunTargets()) this.#flushDeliveries(target);
      this.#upkeep.start(() => this.#draining, this.#stopController.signal);
      startGookoReaper(this.#sessionCtx());
    } else {
      this.#prFollow.reconcileOnBoot();
    }
    host.resumeOpenTurns();
    this.#pump.pokeAllPending();
  }

  assistants(): AssistantInfo[] {
    return listAssistants(this.#home).map((a) => withTint(this.#home, a));
  }

  /** Called with the full specialist assistant list whenever one is added, updated, or deleted. */
  watchAssistants(watcher: (assistants: AssistantInfo[]) => void): () => void {
    this.#assistantWatchers.add(watcher);
    return () => this.#assistantWatchers.delete(watcher);
  }

  #assistantsChanged(): void {
    const list = this.assistants();
    for (const watcher of [...this.#assistantWatchers]) watcher(list);
  }

  projects(): ProjectInfo[] {
    return projectInfos(this.#home);
  }

  #notifyAsk(id: string, callId: string): void {
    const row = this.#store.conversation(id);
    if (row) notifyPushForInTurnAsk({ home: this.#home, store: this.#store, host: this.#host, push: this.push, row, callId });
  }

  #recomputeStatus(id: string): void {
    const row = this.#store.conversation(id);
    if (!row || row.kind === "run" || row.status === "archived") return;
    const runStartedAt = this.#host.runStartedAt(id);
    const askingInTurn = this.#host.askWaiting(id) !== undefined;
    const input = { running: runStartedAt !== undefined, runStartedAt, askingInTurn, openAttention: this.#store.attention.openKinds(id) };
    this.#status.recompute(id, input, () => this.#host.listChanged());
  }

  #enrichConversation(row: ConversationRow) {
    const runningJobs = this.#background.runningCount(row);
    const pendingJobs = this.#background.pendingCount(row);
    const jobsPart =
      runningJobs > 0 || pendingJobs > 0 ? { ...(runningJobs > 0 ? { runningJobs } : {}), ...(pendingJobs > 0 ? { pendingJobs } : {}) } : undefined;
    if (row.kind === "main") {
      const avatar = identityAvatar(this.#home, row.userId);
      return avatar || jobsPart ? { ...(avatar ?? {}), ...(jobsPart ?? {}) } : undefined;
    }
    if (row.kind !== "session") return jobsPart;
    const pr = prBadgeIn(this.#prCache, row.id);
    const setupStage =
      row.status === "preparing" ? [...(this.#setupTrackers.get(row.id)?.steps.values() ?? [])].find((s) => s.state === "running")?.id : undefined;
    return pr || setupStage || jobsPart ? { ...(pr ? { pr } : {}), ...(setupStage ? { setupStage } : {}), ...(jobsPart ?? {}) } : undefined;
  }

  #updatePrCache(id: string, pr?: PrInfo): void {
    if (pr) this.#store.upsertConversationPrEntity(id, pr);
    if (updatePrSummary(this.#store, this.#prCache, id, pr && prSummaryFromInfo(pr))) this.#host.listChanged();
  }

  #trackJob(job: Promise<void>): void {
    this.#jobs.add(job);
    void job.finally(() => this.#jobs.delete(job));
  }

  /** Called with the full project list whenever a project is added, changed or removed. */
  watchProjects(watcher: (projects: ProjectInfo[]) => void): () => void {
    this.#projectWatchers.add(watcher);
    return () => this.#projectWatchers.delete(watcher);
  }

  /** Stops every running turn of a person who was just disabled; `beforeCommand` keeps new work out. */
  stopPerson(userId: string): void {
    for (const row of this.#store.listConversations()) {
      if (row.userId === userId && this.#host.isRunning(row.id)) {
        void this.#host.command(`disable-${row.id}-${Date.now()}`, row.id, { type: "abort" }).catch(() => undefined);
      }
    }
  }

  /** Connects the WebSocket server's live presence view so Agent context and Settings → Computer & devices see online devices. */
  setOnlineDevicesProvider(
    provider: () => readonly OnlineDeviceInfo[],
    disconnectDevice?: (deviceId: string) => void,
    renameDevice?: (deviceId: string, name: string) => void,
    presence?: PushClientPresence,
  ): void {
    this.#onlineDevicesProvider = provider;
    this.#disconnectDevice = disconnectDevice ?? (() => undefined);
    this.#renameDevice = renameDevice ?? (() => undefined);
    if (presence) this.#presence = presence;
  }

  #projectsChanged(): void {
    const list = this.projects();
    for (const watcher of [...this.#projectWatchers]) watcher(list);
  }

  #sessionCtx(): SessionLifecycleContext {
    return {
      home: this.#home,
      store: this.#store,
      host: this.#host,
      prepare: this.#prepare,
      runner: this.#runner,
      jobs: this.#background,
      leases: this.#leases,
      computer: this.#computer,
      setupTrackers: this.#setupTrackers,
      prCache: this.#prCache,
      syncingSessions: this.#syncingSessions,
      archivingSessions: this.#archivingSessions,
      stopSignal: this.#stopController.signal,
      isDraining: () => this.#draining,
      nextSetupAttemptId: () => ++this.#setupAttemptSeq,
      trackJob: (job) => this.#trackJob(job),
      trashLedger: () => this.#trashLedger(),
      revived: ({ id }) => void (this.tasks.tasks.finishedOf(id) && this.tasks.tasks.reopen(id, false)),
      projectsChanged: () => this.#projectsChanged(),
      scheduleWarmRefill: (projectId) => this.#warm.fill(projectId),
      updatePrCache: (id, pr) => this.#updatePrCache(id, pr),
      wakeOwnerIfUnblocked: (ownerConversation, excludeId) => this.#wakeOwnerIfUnblocked(ownerConversation, excludeId),
      noteTo: (targetConversationId, subject, text, options) => this.#noteTo(targetConversationId, subject, text, options),
    };
  }

  /** The app's non-streaming requests (src/protocol.ts RequestMethod). */
  async handle(method: RequestMethod, params: Readonly<Record<string, unknown>>, key: string, client: ClientContext): Promise<unknown> {
    return handleGookoRequest(
      {
        home: this.#home,
        store: this.#store,
        host: this.#host,
        runner: this.#runner,
        background: this.#background,
        stopJob: (row, jobId) => stopJobFor(this.#reportDeps(), row, this.#host.isRunning(row.id), () => this.#background.halt(row, jobId)),
        scheduler: this.#scheduler,
        mcpLogin: this.#mcp.login,
        mcp: this.#mcp,
        modelAuth: this.#modelAuth.manager,
        modelsReady: () => this.#firstModel.changed(),
        firstModel: this.#firstModel,
        ...{ browser: this.#browsers.for(client.userId), computer: this.#computer, macApps: this.#macApps, machines: this.machines },
        keepAwake: this.#keepAwake,
        secrets: this.#secrets.for(client.userId),
        syncingSessions: this.#syncingSessions,
        archivingSessions: this.#archivingSessions,
        isDraining: () => this.#draining,
        isStopping: () => this.#stopController.signal.aborted,
        assistants: () => this.assistants(),
        ...{ createSession: this.createSession.bind(this), addSessionWorktree: this.addSessionWorktree.bind(this) },
        revive: sessionFolderHooks(() => this.#sessionCtx()).revive,
        saveAssistant: (input) => this.#saveAssistant(input),
        deleteAssistant: (userId, id) => this.#deleteAssistant(userId, id),
        saveSchedule: (input) => this.#saveSchedule(input),
        project: (id) => this.#project(id),
        projectsChanged: () => this.#projectsChanged(),
        scheduleWarmRefill: (projectId) => this.#warm.fill(projectId),
        cancelWarmRefill: (projectId) => this.#warm.cancel(projectId),
        updatePrCache: (id, pr) => this.#updatePrCache(id, pr),
        prSummary: (id) => prBadgeIn(this.#prCache, id),
        prFollow: this.#prFollow,
        buildSetupProgress: (row, project, log) => buildSetupProgress(this.#setupTrackers, row, project, log),
        handleSetupAction: (id, action) => setupAction(this.#sessionCtx(), id, action),
        settingsSnapshot: (userId) => settingsSnapshot(this.#home, this.#store, userId, { devices: this.#devicesSnapshot(), push: this.push }),
        automationStatus: () => this.#automationStatus(client.userId),
        disconnectDevice: (deviceId) => this.#disconnectDevice(deviceId),
        renameDevice: (deviceId, name) => this.#renameDevice(deviceId, name),
        devicesSnapshot: () => this.#devicesSnapshot(),
        push: this.push,
        reads: this.reads,
        tasks: this.tasks.tasks,
      },
      method,
      params,
      key,
      client,
    );
  }

  #devicesSnapshot() {
    return devicesSnapshot(this.#store, this.#onlineDevicesProvider());
  }

  #trashLedger(): string {
    return join(this.#home.root, "server", "trash.json");
  }

  #project(id: string): Project {
    const project = loadProjects(this.#home).find((p) => p.id === id);
    // Without listing the others: they may be someone else's (a conversation's prompt lists its person's own).
    if (!project) throw clientError(`Project not found: ${id}`, `找不到这个项目：${id}`);
    return project;
  }

  /** Records the session and returns its id at once; worktree, prepare and the first message follow in the background. */
  createSession(request: CreateSession): string {
    if (this.#draining) throw clientError("Gooko is restarting; try again in a moment", "Gooko 正在重启，请稍后再试");
    // The same key returns the session made the first time (also after a restart).
    const previous = request.key ? this.#store.conversationByCreateKey(request.key, request.userId)?.id : undefined;
    if (previous) return previous;
    const project = request.project ? this.#project(request.project) : undefined;
    const firstLine =
      request.message
        ?.split("\n")
        .find((line) => line.trim())
        ?.trim() ?? "";
    const title = (
      request.title?.trim() ||
      clip(firstLine, 60) ||
      pick({ en: "New task", zh: "新任务" }, request.client?.language ?? personLanguage(this.#home, this.#store, request.userId))
    ).slice(0, 120);
    const ascii = slugify(title);
    const slug = ascii === "session" ? `task-${new Date().toISOString().slice(5, 10).replace("-", "")}` : ascii;

    const plannedWorktrees = planSessionWorktrees(project, request);

    const worktree = plannedWorktrees.length > 0;
    const firstPlan = plannedWorktrees[0];
    const effectiveBase = firstPlan?.base;
    const validatedBranch = firstPlan?.branch;
    const id = `${project?.id ?? "chat"}-${slug.slice(0, 24)}-${randomBytes(3).toString("hex")}`;
    // No project: a scratch folder of its own.
    const cwd = worktree ? "" : (project?.repo ?? join(this.#home.root, "scratch", id));
    const worktreeRepoSet = new Set(plannedWorktrees.map((w) => w.repo));
    const projectReferenceDirs = project ? project.folders.map((f) => f.path).filter((p) => !worktreeRepoSet.has(p) && p !== cwd) : [];
    const exclude = new Set<string>([...worktreeRepoSet, ...(cwd ? [cwd] : [])]);
    const extraDirs = resolveExtraDirs(this.#home, [...projectReferenceDirs, ...(request.extraDirs ?? [])], exclude, request.userId);
    const initialWorkspaces =
      !worktree && project
        ? project.folders.map((f, idx) => ({
            repo: f.path,
            name: f.name || basename(f.path),
            folder: f.key,
            path: f.path,
            git: f.git,
            worktree: false,
            ...(f.base ? { base: f.base } : {}),
            ...(idx === 0 ? { primary: true } : {}),
          }))
        : [];
    if (request.model && !/^[^/\s]+\/\S+$/.test(request.model)) throw new Error(`model must be provider/id: ${request.model}`);
    if (!project) mkdirSync(cwd, { recursive: true });
    const settings = settingsFor(this.#home, request.userId);
    this.#store.upsertConversation({
      id,
      kind: "session",
      userId: request.userId,
      // A worktree's path is known only once it exists (recorded by runSessionSetup); until then there is none.
      cwd,
      title,
      origin: request.origin,
      ownerConversation: request.ownerConversation ?? mainOf(request.userId),
      followUp: request.followUp,
      project: project?.id,
      base: effectiveBase,
      status: worktree ? "preparing" : "ready",
      extraDirs,
      workspaces: initialWorkspaces,
      model: request.model ?? settings.model,
      thinking: request.thinking ?? settings.thinkingLevel,
      createKey: request.key,
      firstMessage: request.message || undefined,
      firstFiles: request.files,
    });
    if (request.client) this.#host.setLastClient(id, request.client);
    if (request.followUp) this.#batches.delegated(id, request.ownerConversation ?? mainOf(request.userId));
    this.#host.listChanged();
    const normalizedRequest: CreateSession = {
      ...request,
      title,
      ...(effectiveBase ? { base: effectiveBase } : {}),
      ...(validatedBranch ? { branch: validatedBranch } : {}),
    };
    const hasInitialPayload = Boolean(request.message || request.files?.length);
    const job = worktree
      ? runSessionSetup(this.#sessionCtx(), id, project!, slug, normalizedRequest, plannedWorktrees)
      : hasInitialPayload
        ? deliverFirstMessage(this.#sessionCtx(), id, normalizedRequest, request.message ?? "")
        : undefined;
    if (job !== undefined) this.#trackJob(job);
    return id;
  }

  /** Lazily creates an isolated worktree for a secondary git folder inside an active session. */
  async addSessionWorktree(conversationId: string, options: AddSessionWorktreeOptions) {
    return await addSessionWorktree(this.#sessionCtx(), conversationId, options);
  }

  /**
   * Puts a session away and stops its process; a worktree with uncommitted changes stays (`kept`, and why in `note`).
   */
  async archive(id: string, options: PutAwayOptions = {}): Promise<{ note: string; kept: boolean }> {
    const wasArchived = this.#store.conversation(id)?.status === "archived";
    let retired = false;
    const clearArchived = (archivedRow?: ConversationRow) => {
      if (retired) return;
      retired = true;
      const fresh = archivedRow ?? this.#store.conversation(id);
      if (fresh?.kind === "session" && !fresh.doneAt) this.tasks.tasks.close(id, "person"); // put away is finished
      this.#teardown.runSync(id, { row: fresh, userId: fresh?.userId, kind: "session", draftCleared: true });
    };
    try {
      return await archiveSession(this.#sessionCtx(), id, { ...options, onArchived: clearArchived });
    } finally {
      if (!retired && !wasArchived && this.#store.conversation(id)?.status === "archived") clearArchived();
    }
  }

  #clearConversationSecrets(id: string): void {
    this.#secrets.ofConversation(id).revokeConversation(id);
  }

  /**
   * Before the host drains: refuses further mutating requests, stops running setups and scheduler within a shared
   * timeout budget. Managed `start.sh` runners, browser, computer control, and keep-awake stay alive until `dispose()`
   * so draining turns can finish cleanly.
   */
  async stop(timeoutMs = 30_000): Promise<void> {
    this.#draining = true;
    this.#stopController.abort();
    this.#clearWakeTimers();
    this.#prFollow.stop();
    this.#warm.stop();
    for (const tracker of this.#setupTrackers.values()) tracker.controller?.abort();
    this.#mcp.login.stop();
    this.#modelAuth.stop();
    const deadline = Date.now() + Math.min(timeoutMs, 15_000);
    await Promise.race([
      Promise.allSettled([this.#prepare.close(), this.#scheduler.stop(), this.#upkeep.stop()]),
      sleep(Math.max(1000, deadline - Date.now()), undefined, { ref: false }),
    ]);
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      await Promise.race([Promise.allSettled([...this.#jobs, commitsSettled(), projectCommitsSettled()]), sleep(remaining, undefined, { ref: false })]);
    }
  }

  /** An update holds new sessions and routine runs off without stopping anything; released if it does not restart. */
  setHold(on: boolean): void {
    this.#host.holdAsks(on);
    this.#draining = on;
    this.#scheduler.paused = on;
    this.#upkeep.setHold(on);
    if (on) return;
    this.#pump.pokeAllPending();
    if (this.#autoGreet) this.#firstModel.changed(); // a sign-in made meanwhile
  }

  /** Setups, first messages and routine runs in progress. */
  inFlight(): string[] {
    return [
      ...this.#scheduler.active().map((id) => `routine ${id}`),
      ...this.#upkeep.inFlight(),
      ...(this.#jobs.size > 0 ? [`${this.#jobs.size} session setup(s)`] : []),
    ];
  }

  /** After the host has finished draining all turns: stops runners, awaits post-drain git commits, and releases resources. */
  async dispose(): Promise<void> {
    this.#draining = true;
    this.#stopController.abort();
    this.#store.attention.dispose();
    this.#pump.dispose();
    this.#clearWakeTimers();
    this.#mcp.login.stop();
    this.#modelAuth.stop();
    this.#keepAwake.stop();
    this.machines.close();
    this.push.close();
    this.hostActivity.stop();
    await Promise.allSettled([
      this.#runner.stopAll(),
      this.#browsers.stop(),
      this.#computer.stop(),
      Promise.race([Promise.allSettled([commitsSettled(), projectCommitsSettled()]), sleep(5_000, undefined, { ref: false })]),
    ]);
    this.#secrets.dispose();
  }

  #syncKeepAwake(): void {
    this.#keepAwake.setActiveCount(this.#lastRunningHostCount + this.#activeRuns.size);
  }

  /** The host's automation as one person sees it: their own Chrome, the shared computer. */
  async #automationStatus(userId: string): Promise<AutomationStatusResponse> {
    const settings = loadSettings(this.#home);
    this.#keepAwake.setMode(settings.keepAwake);
    // The computer first: it looks for the driver anew, the browser takes what was found.
    const [computer, browser] = await Promise.all([this.#computer.status({ connect: settings.computerControl.enabled }), this.#browsers.for(userId).status()]);
    return {
      host: {
        name: hostDisplayName(),
        platform: process.platform,
        keepAwake: this.#keepAwake.status(),
      },
      browser: {
        settings: settings.browserControl,
        ...browser,
        lease: leaseView(this.#store, browser.lease, userId),
      },
      computer: {
        settings: settings.computerControl,
        ...computer,
        lease: leaseView(this.#store, computer.lease, userId),
      },
    };
  }

  #routineCtx(): RoutineContext {
    return {
      home: this.#home,
      store: this.#store,
      host: this.#host,
      leases: this.#leases,
      computer: this.#computer,
      activeRuns: this.#activeRuns,
      secretsFor: (userId) => this.#secrets.for(userId),
      project: (id) => this.#project(id),
      syncKeepAwake: () => this.#syncKeepAwake(),
    };
  }

  #saveSchedule(input: ScheduleInput): ScheduleInfo {
    return saveRoutineSchedule(this.#routineCtx(), input);
  }

  async #saveAssistant(input: SaveAssistantInput): Promise<AssistantInfo> {
    if (input.thinking && !(THINKING_LEVELS as readonly string[]).includes(input.thinking)) {
      throw clientError(`Invalid thinking level: ${input.thinking}`, `无效的思考深度：${input.thinking}`);
    }
    const { assistant, created, dir } = saveAssistant(this.#home, input);
    const settings = settingsFor(this.#home, assistant.userId);
    const convId = assistant.conversationId;
    const targetModel = assistant.model ?? assistantDefaults(settings).model;
    // Its running Pi keeps a level until told another: back on a default that names none, it is told the usual one.
    const targetThinking =
      assistant.thinking ?? assistantDefaults(settings).thinking ?? (this.#store.conversation(convId)?.thinking ? USUAL_THINKING_LEVEL : undefined);
    this.#store.upsertConversation({
      id: convId,
      kind: "assistant",
      cwd: dir,
      title: assistant.name,
      userId: assistant.userId,
      ownerConversation: mainOf(assistant.userId),
      origin: "owner",
      status: "ready",
      model: targetModel,
      thinking: targetThinking,
    });
    this.#store.setStatus(convId, "ready");
    this.#store.setModel(convId, targetModel, targetThinking ?? null);
    if (input.avatar !== undefined) syncAvatarRef(this.#home, this.#store, convId, assistant.avatar);
    this.#host.unretire(convId);
    // Apply live model change when running, or recycle idle child so SOUL, MCP allowlist, model, and automation switches take effect on its next turn.
    if (this.#host.isRunning(convId)) {
      void this.#host.setModel(convId, targetModel, targetThinking).catch(() => undefined);
    } else {
      void this.#host.recycle(convId).catch(() => undefined);
    }
    this.#assistantsChanged();
    this.#host.listChanged();
    if (created && this.#autoGreet) {
      this.#greeter.forget(convId);
      this.#greeter.schedule(convId, 800);
    }
    return assistant;
  }

  async #deleteAssistant(userId: string, rawId: string): Promise<void> {
    const id = rawId.trim().toLowerCase();
    if (!VALID_ASSISTANT_ID.test(id)) throw clientError(`Assistant not found: ${rawId}`, `找不到这个助手：${rawId}`);
    const existing = readAssistant(this.#home, userId, id);
    if (!existing) throw clientError(`Assistant not found: ${rawId}`, `找不到这个助手：${rawId}`);
    const convId = assistantConversationId(userId, id);
    if (!(await this.#host.retire(convId))) {
      throw clientError("This assistant is currently running. Stop it before deleting.", "助手正在运行中，请先停止后再删除");
    }
    const deletingRow = this.#store.conversation(convId);
    this.#store.setStatus(convId, "archived");
    this.#store.files.replaceAvatarRef(convId, undefined);
    this.#store.clearScheduleAssistant(userId, id);
    deleteAssistant(this.#home, userId, id);
    this.#assistantsChanged();
    this.#host.listChanged();
    await this.#teardown.retire(convId, { row: deletingRow, userId, kind: "assistant" });
  }

  #hasOtherActiveFollowUp(excludeId: string, ownerConversation: string): boolean {
    const working = (c: ConversationRow) => this.#host.isRunning(c.id) || this.#background.awaited(c);
    return hasOtherActiveFollowUp(this.#store, this.#batches.siblings(excludeId), working, excludeId, ownerConversation);
  }

  /** A result waits for the rest of its batch: wake `ownerConversation` anyway once it has waited long enough. */
  #waitForBatch(ownerConversation: string): void {
    this.#batches.wait(ownerConversation, () => {
      if (this.#store.pendingNoteSubjects(ownerConversation, { actionOnly: true }).length > 0) this.#scheduleWake(ownerConversation, true);
    });
  }

  #clearWakeTimers(): void {
    this.#pump.clear();
    this.#batches.clear();
    this.tasks.stop();
  }

  #scheduleWake(target: string, urgent: boolean, delayOverride?: number): void {
    this.#notesSource.noteArrived(target, { urgent, ...(delayOverride !== undefined ? { delayMs: delayOverride } : {}) });
    this.#pump.poke(target);
  }

  #wakeOwnerIfUnblocked(ownerConversation: string, excludeId: string): void {
    this.#batches.forget(excludeId); // taken over, stopped or archived: nothing waits for it
    const subjects = this.#store.pendingNoteSubjects(ownerConversation, { actionOnly: true });
    if (subjects.some((subject) => subject !== excludeId && !this.#hasOtherActiveFollowUp(subject, ownerConversation))) {
      this.#scheduleWake(ownerConversation, false);
    }
  }

  /** Posts routine results waiting for a conversation (a bridge command, no model turn) once it is not mid-turn. */
  #flushDeliveries(target: string): void {
    if (this.#host.isRunning(target)) return;
    void this.#host.internal(target, "/gooko-deliver").catch((error) => console.error(`routine results for ${target}:`, error));
  }

  #noteTo(
    targetConversationId: string,
    subject: string,
    text: string,
    options: boolean | { wake?: boolean; urgent?: boolean; priority?: NotePriority; details?: NoteDetails } = false,
  ): void {
    const opts = typeof options === "boolean" ? { wake: options, urgent: false, priority: (options ? "action" : "info") as NotePriority } : options;
    const priority: NotePriority = opts.priority ?? (opts.wake ? "action" : "info");
    this.#store.addNote(targetConversationId, text, subject, priority, "details" in opts ? opts.details : undefined);
    this.#host.notifyNotesChanged(targetConversationId);
    if (opts.wake) {
      this.#scheduleWake(targetConversationId, Boolean(opts.urgent));
    }
  }

  async #launch(row: ConversationRow): Promise<Launch> {
    return (
      this.#upkeep.launch(row) ??
      buildLaunch(
        {
          home: this.#home,
          activeRunSchedule: (runId) => this.#activeRuns.get(runId)?.schedule,
          sessionPort: (id) => this.#store.sessionPort(id, PORT_SPAN),
          projectSecrets: (userId, projectId) => this.#secrets.for(userId).projectGrants(projectId),
          ...{ store: this.#store, macApps: this.#macApps, machines: this.machines },
        },
        row,
      )
    );
  }

  #reportDeps(): SettlementReportDeps {
    return {
      home: this.#home,
      store: this.#store,
      consecutiveErrorWakes: this.#consecutiveErrorWakes,
      hasOtherActiveFollowUp: (excludeId: string, owner: string) => this.#hasOtherActiveFollowUp(excludeId, owner),
      waitForBatch: (owner: string) => this.#waitForBatch(owner),
      awaitsJob: (each: ConversationRow) => this.#background.awaited(each),
      wakeOwnerIfUnblocked: (owner: string, excludeId: string) => this.#wakeOwnerIfUnblocked(owner, excludeId),
      noteTo: (target: string, subject: string, text: string, opts: { wake?: boolean; urgent?: boolean; priority?: NotePriority; details?: NoteDetails }) =>
        this.#noteTo(target, subject, text, opts),
    };
  }

  #settled(row: ConversationRow, run: SettledRun): void {
    this.#leases.releaseAll(row.id);
    this.#computer.releaseConversation(row.id);
    if (row.kind === "run") {
      this.#activeRuns.get(row.id)?.resolve?.({ aborted: run.aborted, exited: run.exited });
      this.#upkeep.settled(row.id, run);
      return;
    }
    const manualAbort = run.aborted && run.abortedBy?.kind === "owner";
    const continuing = this.#mcp.settled(row.id, run.aborted); // goes on after an MCP change: not done yet
    const pendingSecret = this.#secrets.ofConversation(row.id).getPendingRequest(row.id);
    const intentionalAbort = manualAbort || (run.aborted && run.abortedBy?.kind === "assistant");
    const pushCtx = { home: this.#home, store: this.#store, host: this.#host, push: this.push, row, run, continuing, pendingSecret };
    notifyPushForSettled({ ...pushCtx, manualAbort: intentionalAbort });
    if (row.kind === "main" || row.kind === "assistant") {
      this.#batches.turnEnded(row.id);
      this.#batches.woken(row.id);
      if (!continuing) this.#pump.poke(row.id);
      if (!this.#pump.hasTimer(row.id) && this.#store.pendingNoteSubjects(row.id, { actionOnly: true }).length > 0) this.#waitForBatch(row.id);
      if (this.#store.pendingScheduleRunTargets().includes(row.id)) this.#flushDeliveries(row.id);
      void commitAssistantHome(row.cwd, "conversation");
      if (continuing) return;
      this.#upkeep.capture.conversationSettled(row);
      const repliedToOwner = this.#batches.takeReplied(row.id, row.ownerConversation);
      reportAssistantSettlement(this.#reportDeps(), row, run, { manualAbort, pendingSecret, repliedToOwner });
      return;
    }
    if (row.kind !== "session") return;
    if (!continuing) {
      // The to-do line it ended on is its task's mark from now on, before anything reads the task below.
      this.tasks.turnEnded(row.id, run.actors.some((actor) => actor.kind === "owner") ? "session_person" : "session", run.fromSeq);
      this.#pump.poke(row.id);
      this.#prFollow.settled(row.id);
    }
    if (!this.#draining) refreshPrBadge(this.#home, this.#store, row, (id, pr) => this.#updatePrCache(id, pr));
    reportSessionSettlement(this.#reportDeps(), row, run, { intentionalAbort, pendingSecret });
  }

  /** Notes and routine results count as delivered once stored in the conversation. */
  #stored(row: ConversationRow, entries: readonly unknown[]): void {
    this.#pump.onEntriesPersisted(row.id, entries);
    for (const signIns of [this.#mcp, this.#modelAuth]) signIns.stored(row, entries);
    const runs = this.#upkeep.stored(row, entries);
    if (runs.length > 0) notifyPushForStored({ home: this.#home, store: this.#store, push: this.push, row, runs });
  }

  async #dialog(row: ConversationRow, ...call: [method: string, payload: unknown, signal: AbortSignal]): Promise<unknown> {
    return handleGookoDialog(
      {
        ...{ home: this.#home, store: this.#store, host: this.#host, computer: this.#computer, scheduler: this.#scheduler, activeRuns: this.#activeRuns },
        ...{ browser: this.#browsers.for(row.userId), macApps: this.#macApps, machines: this.machines, secrets: this.#secrets.for(row.userId) },
        dreams: this.#upkeep.dreams,
        maxRunningSessions: this.#maxRunningSessions,
        wakeClaim: (id, piIdle) => this.#pump.handleWakeClaim(id, piIdle),
        onlineDevices: () => this.#onlineDevicesProvider(),
        assistants: () => this.assistants(),
        saveAssistant: (input) => this.#saveAssistant(input),
        deleteAssistant: (userId, id) => this.#deleteAssistant(userId, id),
        routineTargetConversation: (schedule) => routineTargetConversation(this.#home, schedule),
        noteTo: (targetConversationId, subject, text, options) => this.#noteTo(targetConversationId, subject, text, options),
        ...{ createSession: this.createSession.bind(this), addSessionWorktree: this.addSessionWorktree.bind(this) },
        sessionList: () => summarizeSessionList(this.#host.list()),
        cancelWarmRefill: (projectId) => this.#warm.cancel(projectId),
        projectsChanged: () => this.#projectsChanged(),
        scheduleWarmRefill: (projectId) => this.#warm.fill(projectId),
        saveSchedule: (input) => this.#saveSchedule(input),
        ...{ mcp: this.#mcp, jobs: this.#background, tasks: this.tasks.tasks, push: this.push, prFollow: this.#prFollow },
        onAssistantSent: (sender, target) => this.#batches.replied(sender, target),
      },
      row,
      ...call,
    );
  }
}
