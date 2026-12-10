/**
 * Preload: the only bridge between the workbench and the main process.
 * Each method is one IPC call; each subscription returns its own unsubscribe.
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { PallasApi } from './api'

function subscribe<T>(channel: string) {
  return (cb: (payload: T) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }
}

const api: PallasApi = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch),
    setKey: (provider, key) => ipcRenderer.invoke('settings:setKey', provider, key),
    clearKey: (provider) => ipcRenderer.invoke('settings:clearKey', provider),
    signIn: (provider) => ipcRenderer.invoke('auth:signIn', provider),
    submitCode: (provider, code) => ipcRenderer.invoke('auth:submitCode', provider, code),
    cancelSignIn: (provider) => ipcRenderer.invoke('auth:cancel', provider),
    signOut: (provider) => ipcRenderer.invoke('auth:signOut', provider),
    onSignIn: subscribe('auth:update'),
    chooseWorkspace: () => ipcRenderer.invoke('settings:chooseWorkspace'),
    onChanged: subscribe('settings:changed'),
  },
  kicad: {
    status: () => ipcRenderer.invoke('kicad:status'),
    detect: () => ipcRenderer.invoke('kicad:detect'),
    install: (mode) => ipcRenderer.invoke('kicad:install', mode),
    cancelInstall: () => ipcRenderer.invoke('kicad:cancelInstall'),
    onStatus: subscribe('kicad:status'),
  },
  mcp: {
    status: () => ipcRenderer.invoke('mcp:status'),
    start: () => ipcRenderer.invoke('mcp:start'),
    stop: () => ipcRenderer.invoke('mcp:stop'),
    onStatus: subscribe('mcp:status'),
    onLog: subscribe('mcp:log'),
  },
  freecad: {
    status: () => ipcRenderer.invoke('freecad:status'),
    detect: () => ipcRenderer.invoke('freecad:detect'),
    install: (mode) => ipcRenderer.invoke('freecad:install', mode),
    cancelInstall: () => ipcRenderer.invoke('freecad:cancelInstall'),
    onStatus: subscribe('freecad:status'),
    serverStatus: () => ipcRenderer.invoke('freecad-mcp:status'),
    serverStart: () => ipcRenderer.invoke('freecad-mcp:start'),
    serverStop: () => ipcRenderer.invoke('freecad-mcp:stop'),
    onServerStatus: subscribe('freecad-mcp:status'),
    processStatus: () => ipcRenderer.invoke('freecad:processStatus'),
    startWindow: () => ipcRenderer.invoke('freecad:startWindow'),
    stopWindow: () => ipcRenderer.invoke('freecad:stopWindow'),
    onProcess: subscribe('freecad:process'),
  },
  ngspice: {
    status: () => ipcRenderer.invoke('ngspice:status'),
    detect: () => ipcRenderer.invoke('ngspice:detect'),
    install: () => ipcRenderer.invoke('ngspice:install'),
    cancelInstall: () => ipcRenderer.invoke('ngspice:cancelInstall'),
    onStatus: subscribe('ngspice:status'),
    serverStatus: () => ipcRenderer.invoke('ngspice-mcp:status'),
    serverStart: () => ipcRenderer.invoke('ngspice-mcp:start'),
    serverStop: () => ipcRenderer.invoke('ngspice-mcp:stop'),
    onServerStatus: subscribe('ngspice-mcp:status'),
  },
  elmer: {
    status: () => ipcRenderer.invoke('elmer:status'),
    detect: () => ipcRenderer.invoke('elmer:detect'),
    install: () => ipcRenderer.invoke('elmer:install'),
    cancelInstall: () => ipcRenderer.invoke('elmer:cancelInstall'),
    onStatus: subscribe('elmer:status'),
    serverStatus: () => ipcRenderer.invoke('elmer-mcp:status'),
    serverStart: () => ipcRenderer.invoke('elmer-mcp:start'),
    serverStop: () => ipcRenderer.invoke('elmer-mcp:stop'),
    onServerStatus: subscribe('elmer-mcp:status'),
  },
  openems: {
    status: () => ipcRenderer.invoke('openems:status'),
    detect: () => ipcRenderer.invoke('openems:detect'),
    install: () => ipcRenderer.invoke('openems:install'),
    cancelInstall: () => ipcRenderer.invoke('openems:cancelInstall'),
    onStatus: subscribe('openems:status'),
    serverStatus: () => ipcRenderer.invoke('openems-mcp:status'),
    serverStart: () => ipcRenderer.invoke('openems-mcp:start'),
    serverStop: () => ipcRenderer.invoke('openems-mcp:stop'),
    onServerStatus: subscribe('openems-mcp:status'),
  },
  workspace: {
    tree: () => ipcRenderer.invoke('workspace:tree'),
    readFile: (path) => ipcRenderer.invoke('workspace:readFile', path),
    openExternal: (path) => ipcRenderer.invoke('workspace:openExternal', path),
    reveal: () => ipcRenderer.invoke('workspace:reveal'),
    convertStep: (path) => ipcRenderer.invoke('workspace:convertStep', path),
    onChanged: subscribe<void>('workspace:changed'),
  },
  experience: {
    summary: (tool) => ipcRenderer.invoke('experience:summary', tool),
    addRules: (tool, lines) => ipcRenderer.invoke('experience:addRules', tool, lines),
    reveal: (tool) => ipcRenderer.invoke('experience:reveal', tool),
  },
  conversations: {
    list: () => ipcRenderer.invoke('conversations:list'),
    current: () => ipcRenderer.invoke('conversations:current'),
    create: () => ipcRenderer.invoke('conversations:new'),
    open: (id) => ipcRenderer.invoke('conversations:open', id),
    delete: (id) => ipcRenderer.invoke('conversations:delete', id),
    onChanged: subscribe('conversations:changed'),
  },
  agent: {
    send: (text) => ipcRenderer.invoke('agent:send', text),
    stop: () => ipcRenderer.invoke('agent:stop'),
    approve: (callId, allow) => ipcRenderer.invoke('agent:approve', callId, allow),
    onEvent: subscribe('agent:event'),
  },
}

contextBridge.exposeInMainWorld('pallas', api)
