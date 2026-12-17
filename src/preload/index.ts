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
    archive: (id) => call(CHANNELS.clientsArchive, id)
  }
}

contextBridge.exposeInMainWorld('api', api)
