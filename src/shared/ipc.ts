import type { Client, ClientInput, SecretName, Settings, SettingsPatch } from './schemas'
import type {
  Approval, ApproveInput, Brief, BriefInput, CalendarEvent, CalendarQuery, ClientSummary, Competitor,
  CompetitorInput, ContentInput, ContentItem, MoveInput, Ref, RefPatch, RefUrlInput, RequestChangesInput,
  Task, TaskFilter, TaskInput
} from './crm'

export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

export interface KeyTestResult {
  valid: boolean
  message: string
}

export interface AppInfo {
  version: string
  platform: string
  dataDir: string
  keychainAvailable: boolean
}

/** The API exposed to the renderer as window.api. Every call goes through a validated IPC handler. */
export interface RendererApi {
  app: { info(): Promise<Result<AppInfo>> }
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
}

export const CHANNELS = {
  appInfo: 'app:info',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  secretsHas: 'secrets:has',
  secretsSet: 'secrets:set',
  secretsRemove: 'secrets:remove',
  anthropicTest: 'anthropic:test',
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
  calendarRange: 'calendar:range'
} as const
