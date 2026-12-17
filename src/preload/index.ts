import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, type RendererApi } from '../shared/ipc'

const call = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api: RendererApi = {
  app: { info: () => call(CHANNELS.appInfo) },
  settings: {
    get: () => call(CHANNELS.settingsGet),
    update: (patch) => call(CHANNELS.settingsUpdate, patch)
  },
  secrets: {
    has: (name) => call(CHANNELS.secretsHas, name),
    set: (name, value) => call(CHANNELS.secretsSet, name, value),
    remove: (name) => call(CHANNELS.secretsRemove, name)
  },
  anthropic: { testKey: (key) => call(CHANNELS.anthropicTest, key) },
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
  }
}

contextBridge.exposeInMainWorld('api', api)
