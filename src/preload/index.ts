import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, UPDATES_CHANGED, type RendererApi } from '../shared/ipc'
import type { UpdateState } from '../shared/updates'

const call = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api: RendererApi = {
  app: {
    info: () => call(CHANNELS.appInfo),
    crashes: () => call(CHANNELS.appCrashes),
    openCrashes: () => call(CHANNELS.appOpenCrashes),
    openLogs: () => call(CHANNELS.appOpenLogs),
    reportError: (input) => call(CHANNELS.appReportError, input)
  },
  updates: {
    state: () => call(CHANNELS.updatesState),
    check: () => call(CHANNELS.updatesCheck),
    download: () => call(CHANNELS.updatesDownload),
    install: () => call(CHANNELS.updatesInstall),
    onChange: (fn) => {
      const listener = (_e: unknown, s: UpdateState) => fn(s)
      ipcRenderer.on(UPDATES_CHANGED, listener)
      return () => {
        ipcRenderer.removeListener(UPDATES_CHANGED, listener)
      }
    }
  },
  settings: {
    get: () => call(CHANNELS.settingsGet),
    update: (patch) => call(CHANNELS.settingsUpdate, patch)
  },
  secrets: {
    has: (name) => call(CHANNELS.secretsHas, name),
    set: (name, value) => call(CHANNELS.secretsSet, name, value),
    remove: (name) => call(CHANNELS.secretsRemove, name)
  },
  anthropic: { testKey: (key) => call(CHANNELS.anthropicTest, key), planStatus: () => call(CHANNELS.anthropicPlanStatus) },
  clients: {
    list: () => call(CHANNELS.clientsList),
    create: (input) => call(CHANNELS.clientsCreate, input),
    update: (id, input) => call(CHANNELS.clientsUpdate, id, input),
    archive: (id) => call(CHANNELS.clientsArchive, id),
    get: (id) => call(CHANNELS.clientsGet, id),
    summary: (id) => call(CHANNELS.clientsSummary, id)
  },
  briefs: {
    list: (clientId) => call(CHANNELS.briefsList, clientId),
    create: (input) => call(CHANNELS.briefsCreate, input),
    update: (id, input) => call(CHANNELS.briefsUpdate, id, input),
    remove: (id) => call(CHANNELS.briefsRemove, id)
  },
  refs: {
    list: (clientId) => call(CHANNELS.refsList, clientId),
    addUrl: (input) => call(CHANNELS.refsAddUrl, input),
    addFiles: (clientId) => call(CHANNELS.refsAddFiles, clientId),
    update: (id, patch) => call(CHANNELS.refsUpdate, id, patch),
    remove: (id) => call(CHANNELS.refsRemove, id),
    open: (id) => call(CHANNELS.refsOpen, id)
  },
  competitors: {
    list: (clientId) => call(CHANNELS.competitorsList, clientId),
    create: (input) => call(CHANNELS.competitorsCreate, input),
    update: (id, input) => call(CHANNELS.competitorsUpdate, id, input),
    remove: (id) => call(CHANNELS.competitorsRemove, id)
  },
  content: {
    list: (filter) => call(CHANNELS.contentList, filter),
    create: (input) => call(CHANNELS.contentCreate, input),
    update: (id, input) => call(CHANNELS.contentUpdate, id, input),
    move: (input) => call(CHANNELS.contentMove, input),
    approve: (input) => call(CHANNELS.contentApprove, input),
    requestChanges: (input) => call(CHANNELS.contentRequestChanges, input),
    approvals: (id) => call(CHANNELS.contentApprovals, id),
    remove: (id) => call(CHANNELS.contentRemove, id)
  },
  tasks: {
    list: (filter) => call(CHANNELS.tasksList, filter),
    create: (input) => call(CHANNELS.tasksCreate, input),
    update: (id, input) => call(CHANNELS.tasksUpdate, id, input),
    setStatus: (id, status) => call(CHANNELS.tasksSetStatus, id, status),
    remove: (id) => call(CHANNELS.tasksRemove, id)
  },
  calendar: { range: (q) => call(CHANNELS.calendarRange, q) },
  scripts: {
    list: (contentItemId) => call(CHANNELS.scriptsList, contentItemId),
    generate: (input) => call(CHANNELS.scriptsGenerate, input),
    regenerateSection: (input) => call(CHANNELS.scriptsRegenerateSection, input),
    edit: (input) => call(CHANNELS.scriptsEdit, input),
    chooseHook: (input) => call(CHANNELS.scriptsChooseHook, input),
    sendForReview: (id) => call(CHANNELS.scriptsSendForReview, id),
    approve: (input) => call(CHANNELS.scriptsApprove, input),
    requestChanges: (input) => call(CHANNELS.scriptsRequestChanges, input),
    approvals: (id) => call(CHANNELS.scriptsApprovals, id)
  },
  costs: {
    summary: (month) => call(CHANNELS.costsSummary, month),
    budget: (clientId) => call(CHANNELS.costsBudget, clientId)
  },
  media: {
    list: (clientId) => call(CHANNELS.mediaList, clientId),
    addFiles: (clientId, contentItemId) => call(CHANNELS.mediaAddFiles, clientId, contentItemId),
    remove: (id) => call(CHANNELS.mediaRemove, id),
    url: (id) => call(CHANNELS.mediaUrl, id),
    makeCaptions: (input) => call(CHANNELS.mediaMakeCaptions, input),
    captions: (assetId) => call(CHANNELS.mediaCaptions, assetId)
  },
  videos: {
    list: (contentItemId) => call(CHANNELS.videosList, contentItemId),
    create: (input) => call(CHANNELS.videosCreate, input),
    update: (input) => call(CHANNELS.videosUpdate, input),
    fill: (input) => call(CHANNELS.videosFill, input),
    render: (id) => call(CHANNELS.videosRender, id),
    cancel: (id) => call(CHANNELS.videosCancel, id),
    previewInput: (id) => call(CHANNELS.videosPreviewInput, id),
    fileUrl: (id) => call(CHANNELS.videosFileUrl, id),
    sendForReview: (id) => call(CHANNELS.videosSendForReview, id),
    approvals: (id) => call(CHANNELS.videosApprovals, id),
    open: (id) => call(CHANNELS.videosOpen, id),
    showInFolder: (id) => call(CHANNELS.videosShowInFolder, id)
  },
  engine: {
    status: () => call(CHANNELS.engineStatus),
    checkRender: () => call(CHANNELS.engineCheckRender),
    prepareWhisper: (model) => call(CHANNELS.enginePrepareWhisper, model)
  },
  jobs: { get: (id) => call(CHANNELS.jobsGet, id) },
  research: {
    notes: (clientId) => call(CHANNELS.researchNotes, clientId),
    make: (input) => call(CHANNELS.researchMake, input),
    rename: (input) => call(CHANNELS.researchRename, input),
    remove: (id) => call(CHANNELS.researchRemove, id),
    toIdea: (input) => call(CHANNELS.researchToIdea, input),
    ads: (clientId) => call(CHANNELS.researchAds, clientId),
    searchAds: (input) => call(CHANNELS.researchSearchAds, input),
    setAdIncluded: (id, included) => call(CHANNELS.researchSetAdIncluded, id, included),
    removeAd: (id) => call(CHANNELS.researchRemoveAd, id),
    testMeta: () => call(CHANNELS.researchTestMeta),
    openAd: (id) => call(CHANNELS.researchOpenAd, id)
  },
  posting: {
    connections: (clientId) => call(CHANNELS.postingConnections, clientId),
    connect: (input) => call(CHANNELS.postingConnect, input),
    refreshChannels: (id) => call(CHANNELS.postingRefreshChannels, id),
    removeConnection: (id) => call(CHANNELS.postingRemoveConnection, id),
    setAccountEnabled: (id, enabled) => call(CHANNELS.postingSetAccountEnabled, id, enabled),
    context: (itemId) => call(CHANNELS.postingContext, itemId),
    schedule: (input) => call(CHANNELS.postingSchedule, input),
    refresh: (id) => call(CHANNELS.postingRefresh, id),
    cancel: (id, deletedAtProvider) => call(CHANNELS.postingCancel, id, deletedAtProvider),
    markPosted: (id, url) => call(CHANNELS.postingMarkPosted, id, url),
    metrics: (id) => call(CHANNELS.postingMetrics, id),
    showExport: (id) => call(CHANNELS.postingShowExport, id),
    openPublished: (id) => call(CHANNELS.postingOpenPublished, id),
    list: (clientId) => call(CHANNELS.postingList, clientId)
  },
  runs: {
    start: (input) => call(CHANNELS.runsStart, input),
    list: (clientId) => call(CHANNELS.runsList, clientId),
    get: (id) => call(CHANNELS.runsGet, id),
    resume: (id) => call(CHANNELS.runsResume, id),
    cancel: (id) => call(CHANNELS.runsCancel, id)
  },
  styles: {
    get: (clientId) => call(CHANNELS.stylesGet, clientId),
    update: (clientId, input) => call(CHANNELS.stylesUpdate, clientId, input),
    learn: (input) => call(CHANNELS.stylesLearn, input),
    slots: (clientId) => call(CHANNELS.stylesSlots, clientId)
  },
  week: {
    overview: (clientId) => call(CHANNELS.weekOverview, clientId),
    approveScripts: (input) => call(CHANNELS.weekApproveScripts, input),
    approveWeek: (input) => call(CHANNELS.weekApproveWeek, input)
  },
  analytics: {
    overview: (input) => call(CHANNELS.analyticsOverview, input),
    refresh: (clientId) => call(CHANNELS.analyticsRefresh, clientId),
    saveManual: (input) => call(CHANNELS.analyticsSaveManual, input),
    postSnapshots: (postId) => call(CHANNELS.analyticsPostSnapshots, postId),
    stats: (clientId, month) => call(CHANNELS.analyticsStats, clientId, month),
    writeMonthly: (input) => call(CHANNELS.analyticsWriteMonthly, input),
    reports: (clientId) => call(CHANNELS.analyticsReports, clientId),
    report: (clientId, month) => call(CHANNELS.analyticsReport, clientId, month),
    exportPdf: (clientId, month) => call(CHANNELS.analyticsExportPdf, clientId, month)
  },
  animations: {
    write: (input) => call(CHANNELS.animationsWrite, input),
    revise: (input) => call(CHANNELS.animationsRevise, input),
    setSlots: (input) => call(CHANNELS.animationsSetSlots, input),
    get: (id) => call(CHANNELS.animationsGet, id),
    forItem: (contentItemId) => call(CHANNELS.animationsForItem, contentItemId),
    templates: (clientId) => call(CHANNELS.animationsTemplates, clientId),
    saveTemplate: (input) => call(CHANNELS.animationsSaveTemplate, input),
    removeTemplate: (id) => call(CHANNELS.animationsRemoveTemplate, id),
    fromTemplate: (input) => call(CHANNELS.animationsFromTemplate, input)
  },
  dashboard: {
    status: () => call(CHANNELS.dashboardStatus),
    sync: () => call(CHANNELS.dashboardSync),
    logins: (clientId) => call(CHANNELS.dashboardLogins, clientId),
    invite: (input) => call(CHANNELS.dashboardInvite, input),
    resetPassword: (loginId) => call(CHANNELS.dashboardResetPassword, loginId),
    removeLogin: (loginId) => call(CHANNELS.dashboardRemoveLogin, loginId),
    briefs: (clientId) => call(CHANNELS.dashboardBriefs, clientId),
    startBrief: (briefId) => call(CHANNELS.dashboardStartBrief, briefId),
    dismissBrief: (briefId) => call(CHANNELS.dashboardDismissBrief, briefId),
    decisions: (clientId) => call(CHANNELS.dashboardDecisions, clientId),
    videoApprovals: (clientId) => call(CHANNELS.dashboardVideoApprovals, clientId)
  }
}

contextBridge.exposeInMainWorld('api', api)
