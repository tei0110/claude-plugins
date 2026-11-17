export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

export type Usage = {
  model: string
  dir: string
  branch?: string
  ctxTokens?: number
  ctxWindow: number
  ctxPercent?: number
  limits: Limit[]
}

declare module 'claude-code' {
  interface PluginState {
    'usage-pane': { usage: Shaped<Usage | null> }
  }
}
