import type { Client, ClientInput, SecretName, Settings, SettingsPatch } from './schemas'
import type { ClientBrief, ClientDecision, DashboardLogin, DashboardStatus, InviteInput, InviteResult } from './dashboard'
import type {
  Approval, ApproveInput, Brief, BriefInput, CalendarEvent, CalendarQuery, ClientSummary, Competitor,
  CompetitorInput, ContentInput, ContentItem, MoveInput, Ref, RefPatch, RefUrlInput, RequestChangesInput,
  Task, TaskFilter, TaskInput
} from './crm'
import type { AiResult, BudgetStatus, CostSummary, EditScriptInput, GenerateScriptInput, RegenerateSectionInput, ScriptVersion } from './ai'
import type { AdSearchInput, AdSearchResult, LibraryAd, MakeNoteInput, ResearchNote } from './research'
import type {
  ConnectionInput, PostingAccount, PostingConnection, PostingContext, PostMetricsResult, PostRecord, SchedulePostInput
} from './posting'
import type { Aspect, CaptionWord, EngineStatus, MediaAsset, RenderInput, TemplateId, VideoVersion, WhisperModel } from './templates'
import type { AnalyticsOverview, ManualMetricsInput, MonthlyReport, MonthlyStats, OverviewInput, RefreshResult, Snapshot, WriteReportInput } from './analytics'
import type { CrashSummary, UpdateState } from './updates'
import type { Animation, FromTemplateInput, ReviseAnimationInput, WriteAnimationInput } from './animation'
import type { ApproveScriptsInput, ApproveWeekInput, ClientStyle, LearnStyleInput, PipelineRun, StartRunInput, StyleInput, WeekOverview, WeekResult } from './runs'

export interface CaptionTrackInfo {
  id: string
  assetId: string
  language: string
  model: string
  words: CaptionWord[]
  createdAt: string
}

export interface JobInfo {
  id: string
  type: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  error: string | null
}

export interface CheckRenderResult {
  seconds: number
  width: number | null
  height: number | null
  fileName: string
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

export interface KeyTestResult {
  valid: boolean
  message: string
}

/** Whether Claude Code is installed on this laptop and signed in with a Claude plan. */
export interface ClaudePlanStatus {
  installed: boolean
  loggedIn: boolean
  authMethod: string | null
  usesPlan: boolean
  version: string | null
  message: string
}

export interface RendererErrorInput {
  message: string
  stack?: string
  source?: string
}

export interface AppInfo {
  version: string
  platform: string
  dataDir: string
  keychainAvailable: boolean
}

/** The API exposed to the renderer as window.api. Every call goes through a validated IPC handler. */
export interface RendererApi {
  app: {
    info(): Promise<Result<AppInfo>>
    /** Local crash logs: how many and the newest. */
    crashes(): Promise<Result<CrashSummary>>
    openCrashes(): Promise<Result<true>>
    openLogs(): Promise<Result<true>>
    /** The window reports its own errors here so they land in the local crash folder. */
    reportError(input: RendererErrorInput): Promise<Result<true>>
  }
  updates: {
    state(): Promise<Result<UpdateState>>
    /** Looks for a newer version. Never downloads. */
    check(): Promise<Result<UpdateState>>
    /** Downloads the found version, only when you press Download. */
    download(): Promise<Result<UpdateState>>
    /** Quits and installs, only when you press Restart and install. */
    install(): Promise<Result<true>>
    /** Calls back on every change. Returns a function that stops listening. */
    onChange(fn: (s: UpdateState) => void): () => void
  }
  settings: {
    get(): Promise<Result<Settings>>
    update(patch: SettingsPatch): Promise<Result<Settings>>
  }
  secrets: {
    has(name: SecretName): Promise<Result<boolean>>
    set(name: SecretName, value: string): Promise<Result<true>>
    remove(name: SecretName): Promise<Result<true>>
  }
  anthropic: {
    /** Tests a key without saving it, or the saved key when none is given. */
    testKey(key?: string): Promise<Result<KeyTestResult>>
    /** Checks Claude Code on this laptop. Runs `claude auth status`; sends nothing to Claude. */
    planStatus(): Promise<Result<ClaudePlanStatus>>
  }
  clients: {
    list(): Promise<Result<Client[]>>
    create(input: ClientInput): Promise<Result<Client>>
    update(id: string, input: ClientInput): Promise<Result<Client>>
    archive(id: string): Promise<Result<true>>
    get(id: string): Promise<Result<Client>>
    summary(id: string): Promise<Result<ClientSummary>>
  }
  briefs: {
    list(clientId: string): Promise<Result<Brief[]>>
    create(input: BriefInput): Promise<Result<Brief>>
    update(id: string, input: BriefInput): Promise<Result<Brief>>
    remove(id: string): Promise<Result<true>>
  }
  refs: {
    list(clientId: string): Promise<Result<Ref[]>>
    addUrl(input: RefUrlInput): Promise<Result<Ref>>
    /** Opens a file picker in the main process and copies the picked files in. */
    addFiles(clientId: string): Promise<Result<Ref[]>>
    update(id: string, patch: RefPatch): Promise<Result<Ref>>
    remove(id: string): Promise<Result<true>>
    /** Opens a link in the browser or a stored file in its default app. */
    open(id: string): Promise<Result<true>>
  }
  competitors: {
    list(clientId: string): Promise<Result<Competitor[]>>
    create(input: CompetitorInput): Promise<Result<Competitor>>
    update(id: string, input: CompetitorInput): Promise<Result<Competitor>>
    remove(id: string): Promise<Result<true>>
  }
  content: {
    list(filter?: { clientId?: string }): Promise<Result<ContentItem[]>>
    create(input: ContentInput): Promise<Result<ContentItem>>
    update(id: string, input: ContentInput): Promise<Result<ContentItem>>
    move(input: MoveInput): Promise<Result<ContentItem>>
    approve(input: ApproveInput): Promise<Result<ContentItem>>
    requestChanges(input: RequestChangesInput): Promise<Result<ContentItem>>
    approvals(id: string): Promise<Result<Approval[]>>
    remove(id: string): Promise<Result<true>>
  }
  tasks: {
    list(filter?: TaskFilter): Promise<Result<Task[]>>
    create(input: TaskInput): Promise<Result<Task>>
    update(id: string, input: TaskInput): Promise<Result<Task>>
    setStatus(id: string, status: Task['status']): Promise<Result<Task>>
    remove(id: string): Promise<Result<true>>
  }
  calendar: {
    range(query: CalendarQuery): Promise<Result<CalendarEvent[]>>
  }
  scripts: {
    /** Every version for a card, newest first. */
    list(contentItemId: string): Promise<Result<ScriptVersion[]>>
    /** Calls Claude. Fails with a message starting BUDGET_BLOCKED: when the client is over budget. */
    generate(input: GenerateScriptInput): Promise<Result<AiResult<ScriptVersion>>>
    regenerateSection(input: RegenerateSectionInput): Promise<Result<AiResult<ScriptVersion>>>
    edit(input: EditScriptInput): Promise<Result<ScriptVersion>>
    chooseHook(input: { scriptId: string; index: number }): Promise<Result<ScriptVersion>>
    sendForReview(scriptId: string): Promise<Result<ScriptVersion>>
    approve(input: { scriptId: string; approvedBy: string; comments?: string }): Promise<Result<ScriptVersion>>
    requestChanges(input: { scriptId: string; by: string; comments: string }): Promise<Result<ScriptVersion>>
    approvals(scriptId: string): Promise<Result<Approval[]>>
  }
  costs: {
    summary(month: string): Promise<Result<CostSummary>>
    budget(clientId: string): Promise<Result<BudgetStatus>>
  }
  media: {
    list(clientId: string): Promise<Result<MediaAsset[]>>
    /** Opens a file picker and copies the picked files into the client's media library. */
    addFiles(clientId: string, contentItemId?: string): Promise<Result<{ added: MediaAsset[]; skipped: string[] }>>
    remove(id: string): Promise<Result<true>>
    /** A 127.0.0.1 URL for previewing the file inside the app. */
    url(id: string): Promise<Result<string>>
    /** Queues speech-to-captions on this laptop. Returns the job id. */
    makeCaptions(input: { assetId: string; model: WhisperModel; language: 'auto' | 'en' | 'hi' }): Promise<Result<string>>
    captions(assetId: string): Promise<Result<CaptionTrackInfo | null>>
  }
  videos: {
    list(contentItemId: string): Promise<Result<VideoVersion[]>>
    create(input: { contentItemId: string; template: TemplateId; aspect?: Aspect; props?: Record<string, unknown> }): Promise<Result<VideoVersion>>
    update(input: { videoId: string; aspect?: Aspect; props: Record<string, unknown> }): Promise<Result<VideoVersion>>
    /** Calls Claude to fill the template from the approved script and the media library. */
    fill(input: { videoId: string; instruction?: string; overrideBudget?: boolean }): Promise<Result<AiResult<VideoVersion>>>
    render(videoId: string): Promise<Result<VideoVersion>>
    cancel(videoId: string): Promise<Result<VideoVersion>>
    /** Props, file URLs and captions for the in-app preview player. */
    previewInput(videoId: string): Promise<Result<RenderInput>>
    /** URL of the rendered MP4, for playing it in the app. */
    fileUrl(videoId: string): Promise<Result<string>>
    sendForReview(videoId: string): Promise<Result<VideoVersion>>
    approvals(videoId: string): Promise<Result<Approval[]>>
    open(videoId: string): Promise<Result<true>>
    showInFolder(videoId: string): Promise<Result<true>>
  }
  engine: {
    status(): Promise<Result<EngineStatus>>
    /** Renders a short sample to check the browser, templates and ffmpeg (setup step 5). */
    checkRender(): Promise<Result<CheckRenderResult>>
    prepareWhisper(model: WhisperModel): Promise<Result<true>>
  }
  jobs: {
    get(id: string): Promise<Result<JobInfo | null>>
  }
  research: {
    /** Research notes for a client, newest first. */
    notes(clientId: string): Promise<Result<ResearchNote[]>>
    /** Calls Claude. Fails with a message starting BUDGET_BLOCKED: when the client is over budget. */
    make(input: MakeNoteInput): Promise<Result<AiResult<ResearchNote>>>
    rename(input: { noteId: string; title: string }): Promise<Result<ResearchNote>>
    remove(noteId: string): Promise<Result<true>>
    /** Puts one gap from a note on the board as an idea card. */
    toIdea(input: { noteId: string; gapIndex: number }): Promise<Result<ContentItem>>
    /** Saved Ad Library ads for a client. */
    ads(clientId: string): Promise<Result<LibraryAd[]>>
    /** Searches the public Meta Ad Library with the saved token and saves the results. */
    searchAds(input: AdSearchInput): Promise<Result<AdSearchResult>>
    setAdIncluded(adId: string, included: boolean): Promise<Result<LibraryAd>>
    removeAd(adId: string): Promise<Result<true>>
    /** Checks the saved Meta token with a one-ad search. */
    testMeta(): Promise<Result<{ ok: true; found: number }>>
    openAd(adId: string): Promise<Result<true>>
  }
  posting: {
    /** A client's posting connections, each with its channels. */
    connections(clientId: string): Promise<Result<Array<PostingConnection & { accounts: PostingAccount[] }>>>
    /** Checks the key with the provider, keeps it in the keychain and lists the channels. */
    connect(input: ConnectionInput): Promise<Result<PostingConnection & { accounts: PostingAccount[] }>>
    refreshChannels(connectionId: string): Promise<Result<PostingAccount[]>>
    removeConnection(connectionId: string): Promise<Result<true>>
    setAccountEnabled(accountId: string, enabled: boolean): Promise<Result<PostingAccount>>
    /** Everything the Post section of a card needs. */
    context(contentItemId: string): Promise<Result<PostingContext>>
    /** The explicit schedule click. Only approved cards with an approved video pass. */
    schedule(input: SchedulePostInput): Promise<Result<PostRecord>>
    refresh(postId: string): Promise<Result<PostRecord>>
    cancel(postId: string, deletedAtProvider?: boolean): Promise<Result<PostRecord>>
    markPosted(postId: string, url?: string | null): Promise<Result<PostRecord>>
    metrics(postId: string): Promise<Result<PostMetricsResult>>
    showExport(postId: string): Promise<Result<true>>
    openPublished(postId: string): Promise<Result<true>>
    list(clientId: string): Promise<Result<PostRecord[]>>
  }
  runs: {
    /** Starts a pipeline run: prompt to ideas, scripts and videos. Stops at each review. */
    start(input: StartRunInput): Promise<Result<PipelineRun>>
    list(clientId: string): Promise<Result<PipelineRun[]>>
    get(runId: string): Promise<Result<PipelineRun>>
    resume(runId: string): Promise<Result<PipelineRun>>
    cancel(runId: string): Promise<Result<PipelineRun>>
  }
  styles: {
    get(clientId: string): Promise<Result<ClientStyle>>
    update(clientId: string, input: StyleInput): Promise<Result<ClientStyle>>
    /** Claude writes the client's style from its profile, references and approved scripts. */
    learn(input: LearnStyleInput): Promise<Result<ClientStyle>>
    /** Open posting slots of the next 7 days (IST). */
    slots(clientId: string): Promise<Result<Array<{ date: string; time: string }>>>
  }
  week: {
    /** Scripts and videos waiting for review, with next week's open slots. */
    overview(clientId: string): Promise<Result<WeekOverview>>
    approveScripts(input: ApproveScriptsInput): Promise<Result<Array<{ scriptId: string; ok: boolean; error: string | null }>>>
    /** Approves each video and schedules it in its slot. Needs confirm: true from the dialog. */
    approveWeek(input: ApproveWeekInput): Promise<Result<WeekResult[]>>
  }
  analytics: {
    /** The client's Analytics tab: totals, daily gains, top posts and best times for 7, 30 or 90 days. */
    overview(input: OverviewInput): Promise<Result<AnalyticsOverview>>
    /** Asks Buffer, Zernio or Meta for the client's latest numbers now. */
    refresh(clientId: string): Promise<Result<RefreshResult>>
    /** Numbers typed in by hand for one published post. */
    saveManual(input: ManualMetricsInput): Promise<Result<Snapshot>>
    postSnapshots(postId: string): Promise<Result<Snapshot[]>>
    stats(clientId: string, month: string): Promise<Result<MonthlyStats>>
    /** Claude writes the month's "What worked" summary; that month's cards move to Reported. */
    writeMonthly(input: WriteReportInput): Promise<Result<AiResult<{ report: MonthlyReport; moved: number }>>>
    reports(clientId: string): Promise<Result<MonthlyReport[]>>
    report(clientId: string, month: string): Promise<Result<MonthlyReport | null>>
    /** Prints the read-only client report to a PDF the user picks a place for. path is null when cancelled. */
    exportPdf(clientId: string, month: string): Promise<Result<{ path: string | null }>>
  }
  animations: {
    /** Claude (strongest model) writes a new animation for the card. The app checks it, fixes it up to twice, and queues the render. */
    write(input: WriteAnimationInput): Promise<Result<AiResult<{ animation: Animation; video: VideoVersion }>>>
    /** Claude changes an animation as asked. Makes a new version; the old one stays. */
    revise(input: ReviseAnimationInput): Promise<Result<AiResult<{ animation: Animation; video: VideoVersion }>>>
    /** New on-screen text for a custom version. No Claude call. */
    setSlots(input: { videoId: string; slots: Record<string, string> }): Promise<Result<VideoVersion>>
    get(animationId: string): Promise<Result<Animation>>
    forItem(contentItemId: string): Promise<Result<Animation[]>>
    templates(clientId: string): Promise<Result<Animation[]>>
    saveTemplate(input: { animationId: string; name: string }): Promise<Result<Animation>>
    removeTemplate(animationId: string): Promise<Result<Animation>>
    /** A new version from a saved template with new text, rendered without calling Claude. */
    fromTemplate(input: FromTemplateInput): Promise<Result<{ animation: Animation; video: VideoVersion }>>
  }
  dashboard: {
    status(): Promise<Result<DashboardStatus>>
    /** Pushes drafts and logins, then pulls the clients' decisions and briefs. */
    sync(): Promise<Result<DashboardStatus>>
    logins(clientId: string): Promise<Result<DashboardLogin[]>>
    /** Adds a login. The temporary password is shown once and only its hash is kept. */
    invite(input: InviteInput): Promise<Result<InviteResult>>
    resetPassword(loginId: string): Promise<Result<InviteResult>>
    removeLogin(loginId: string): Promise<Result<true>>
    briefs(clientId: string): Promise<Result<ClientBrief[]>>
    /** Starts a pipeline run from a client's brief. */
    startBrief(briefId: string): Promise<Result<PipelineRun>>
    dismissBrief(briefId: string): Promise<Result<ClientBrief>>
    decisions(clientId: string): Promise<Result<ClientDecision[]>>
    /** Video version ids the client approved on the dashboard. */
    videoApprovals(clientId: string): Promise<Result<Record<string, { by: string; at: string }>>>
  }
}

export const CHANNELS = {
  appInfo: 'app:info',
  appCrashes: 'app:crashes',
  appOpenCrashes: 'app:open-crashes',
  appOpenLogs: 'app:open-logs',
  appReportError: 'app:report-error',
  updatesState: 'updates:state',
  updatesCheck: 'updates:check',
  updatesDownload: 'updates:download',
  updatesInstall: 'updates:install',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  secretsHas: 'secrets:has',
  secretsSet: 'secrets:set',
  secretsRemove: 'secrets:remove',
  anthropicTest: 'anthropic:test',
  anthropicPlanStatus: 'anthropic:plan-status',
  clientsList: 'clients:list',
  clientsCreate: 'clients:create',
  clientsUpdate: 'clients:update',
  clientsArchive: 'clients:archive',
  clientsGet: 'clients:get',
  clientsSummary: 'clients:summary',
  briefsList: 'briefs:list',
  briefsCreate: 'briefs:create',
  briefsUpdate: 'briefs:update',
  briefsRemove: 'briefs:remove',
  refsList: 'refs:list',
  refsAddUrl: 'refs:addUrl',
  refsAddFiles: 'refs:addFiles',
  refsUpdate: 'refs:update',
  refsRemove: 'refs:remove',
  refsOpen: 'refs:open',
  competitorsList: 'competitors:list',
  competitorsCreate: 'competitors:create',
  competitorsUpdate: 'competitors:update',
  competitorsRemove: 'competitors:remove',
  contentList: 'content:list',
  contentCreate: 'content:create',
  contentUpdate: 'content:update',
  contentMove: 'content:move',
  contentApprove: 'content:approve',
  contentRequestChanges: 'content:requestChanges',
  contentApprovals: 'content:approvals',
  contentRemove: 'content:remove',
  tasksList: 'tasks:list',
  tasksCreate: 'tasks:create',
  tasksUpdate: 'tasks:update',
  tasksSetStatus: 'tasks:setStatus',
  tasksRemove: 'tasks:remove',
  calendarRange: 'calendar:range',
  scriptsList: 'scripts:list',
  scriptsGenerate: 'scripts:generate',
  scriptsRegenerateSection: 'scripts:regenerateSection',
  scriptsEdit: 'scripts:edit',
  scriptsChooseHook: 'scripts:chooseHook',
  scriptsSendForReview: 'scripts:sendForReview',
  scriptsApprove: 'scripts:approve',
  scriptsRequestChanges: 'scripts:requestChanges',
  scriptsApprovals: 'scripts:approvals',
  costsSummary: 'costs:summary',
  costsBudget: 'costs:budget',
  mediaList: 'media:list',
  mediaAddFiles: 'media:addFiles',
  mediaRemove: 'media:remove',
  mediaUrl: 'media:url',
  mediaMakeCaptions: 'media:makeCaptions',
  mediaCaptions: 'media:captions',
  videosList: 'videos:list',
  videosCreate: 'videos:create',
  videosUpdate: 'videos:update',
  videosFill: 'videos:fill',
  videosRender: 'videos:render',
  videosCancel: 'videos:cancel',
  videosPreviewInput: 'videos:previewInput',
  videosFileUrl: 'videos:fileUrl',
  videosSendForReview: 'videos:sendForReview',
  videosApprovals: 'videos:approvals',
  videosOpen: 'videos:open',
  videosShowInFolder: 'videos:showInFolder',
  engineStatus: 'engine:status',
  engineCheckRender: 'engine:checkRender',
  enginePrepareWhisper: 'engine:prepareWhisper',
  jobsGet: 'jobs:get',
  researchNotes: 'research:notes',
  researchMake: 'research:make',
  researchRename: 'research:rename',
  researchRemove: 'research:remove',
  researchToIdea: 'research:toIdea',
  researchAds: 'research:ads',
  researchSearchAds: 'research:searchAds',
  researchSetAdIncluded: 'research:setAdIncluded',
  researchRemoveAd: 'research:removeAd',
  researchTestMeta: 'research:testMeta',
  researchOpenAd: 'research:openAd',
  postingConnections: 'posting:connections',
  postingConnect: 'posting:connect',
  postingRefreshChannels: 'posting:refreshChannels',
  postingRemoveConnection: 'posting:removeConnection',
  postingSetAccountEnabled: 'posting:setAccountEnabled',
  postingContext: 'posting:context',
  postingSchedule: 'posting:schedule',
  postingRefresh: 'posting:refresh',
  postingCancel: 'posting:cancel',
  postingMarkPosted: 'posting:markPosted',
  postingMetrics: 'posting:metrics',
  postingShowExport: 'posting:showExport',
  postingOpenPublished: 'posting:openPublished',
  postingList: 'posting:list',
  runsStart: 'runs:start',
  runsList: 'runs:list',
  runsGet: 'runs:get',
  runsResume: 'runs:resume',
  runsCancel: 'runs:cancel',
  stylesGet: 'styles:get',
  stylesUpdate: 'styles:update',
  stylesLearn: 'styles:learn',
  stylesSlots: 'styles:slots',
  weekOverview: 'week:overview',
  weekApproveScripts: 'week:approve-scripts',
  weekApproveWeek: 'week:approve-week',
  analyticsOverview: 'analytics:overview',
  analyticsRefresh: 'analytics:refresh',
  analyticsSaveManual: 'analytics:save-manual',
  analyticsPostSnapshots: 'analytics:post-snapshots',
  analyticsStats: 'analytics:stats',
  analyticsWriteMonthly: 'analytics:write-monthly',
  analyticsReports: 'analytics:reports',
  analyticsReport: 'analytics:report',
  analyticsExportPdf: 'analytics:export-pdf',
  animationsWrite: 'animations:write',
  animationsRevise: 'animations:revise',
  animationsSetSlots: 'animations:set-slots',
  animationsGet: 'animations:get',
  animationsForItem: 'animations:for-item',
  animationsTemplates: 'animations:templates',
  animationsSaveTemplate: 'animations:save-template',
  animationsRemoveTemplate: 'animations:remove-template',
  animationsFromTemplate: 'animations:from-template',
  dashboardStatus: 'dashboard:status',
  dashboardSync: 'dashboard:sync',
  dashboardLogins: 'dashboard:logins',
  dashboardInvite: 'dashboard:invite',
  dashboardResetPassword: 'dashboard:reset-password',
  dashboardRemoveLogin: 'dashboard:remove-login',
  dashboardBriefs: 'dashboard:briefs',
  dashboardStartBrief: 'dashboard:start-brief',
  dashboardDismissBrief: 'dashboard:dismiss-brief',
  dashboardDecisions: 'dashboard:decisions',
  dashboardVideoApprovals: 'dashboard:video-approvals'
} as const

/** Pushed from the main process, not a request channel. */
export const UPDATES_CHANGED = 'updates:changed'
