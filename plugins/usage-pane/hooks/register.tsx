import { atom, read, update } from 'claude-code'
import type { Hook, Register } from 'claude-code'

type Engine = Parameters<Hook<'session.start'>>[0]

import type { Limit, Usage } from '../types'

// ~/.claude/statusline.js と同じ内容・同じ色ルールをペインに描く。
const PANE = 'usage-pane'
const TITLE = 'Usage'
const usage = atom({ plugin: 'usage-pane', key: 'usage' } as const, null, {
  shape: 'usage-1',
})

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

// 90%以上は赤、70%以上は黄、それ未満は緑
function colorFor(pct: number): 'error' | 'warning' | 'success' {
  if (pct >= 90) return 'error'
  if (pct >= 70) return 'warning'
  return 'success'
}

// 7日枠: 経過率より使っていなければ緑、15ポイント超過までは黄、それ以上は赤
function paceColor(used: number, elapsed: number): 'error' | 'warning' | 'success' {
  const baseline = Math.max(elapsed, 15)
  if (used <= baseline) return 'success'
  if (used <= baseline + 15) return 'warning'
  return 'error'
}

const pad = (n: number) => String(n).padStart(2, '0')
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const dateClock = (d: Date) =>
  `${d.getMonth() + 1}/${d.getDate()}(${'日月火水木金土'[d.getDay()]}) ${clock(d)}`

async function refresh($: Engine) {
  const [u, model, cwd] = await Promise.all([
    $.session.usage(),
    $.session.model(),
    $.session.cwd(),
  ])
  let branch: string | undefined
  try {
    const r = await $.process.run(['git', '--no-optional-locks', 'branch', '--show-current'], {
      cwd,
      timeoutMs: 5000,
    })
    if (r.exitCode === 0) branch = r.stdout.trim() || 'detached'
  } catch {
    // git が無い・リポジトリ外
  }
  const next: Usage = {
    model,
    dir: cwd.split('/').pop() || cwd,
    branch,
    ctxTokens: u.context.tokens,
    ctxWindow: u.context.window,
    ctxPercent: u.context.percent,
    limits: u.rateLimits.map((l): Limit => ({
      kind: l.kind,
      percentUsed: l.percentUsed,
      resetsAt: l.resetsAt,
    })),
  }
  await update($, usage, () => next)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'usage-pane',
      description: 'モデル・コンテキスト・レート制限をペインに表示する',
    })
    const result = await next(e)
    await refresh($)
    // ターミナルには status line があるので、自動で開くのはデスクトップアプリだけ
    if ((await $.session.surfaces()).includes('desktop')) {
      void $.ui.open({ id: PANE, title: TITLE, placement: 'widget' })
    }

    return result
  })

  // デスクトップアプリが後から接続した場合も開く
  on('session.attach', { surface: 'desktop' }, async ($, e, next) => {
    const result = await next(e)
    await refresh($)
    void $.ui.open({ id: PANE, title: TITLE, placement: 'widget' })

    return result
  })

  on('command.run', { command: 'usage-pane' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: TITLE, placement: 'widget' })

    return { text: '使用量ペインを開きました。' }
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const u = await read($, usage)
    if (!u) return <Text dimColor>読み込み中…</Text>

    const now = await $.clock.now()
    const pct = Math.round(u.ctxPercent ?? 0)
    const five = u.limits.find(l => l.kind === 'five_hour')
    const seven = u.limits.find(l => l.kind === 'seven_day')
    const remaining = Math.round(u.ctxWindow * (1 - (u.ctxPercent ?? 0) / 100))

    let weekRow = null
    if (seven) {
      const used = Math.round(seven.percentUsed)
      if (seven.resetsAt) {
        const reset = new Date(seven.resetsAt)
        const elapsed = Math.min(100, Math.max(0, (1 - (reset.getTime() - now) / WEEK_MS) * 100))
        weekRow = (
          <Text>
            📅 7d <Text color={paceColor(used, elapsed)}>{used}%</Text>/{Math.round(elapsed)}%経過
            <Text dimColor> ({dateClock(reset)}回復)</Text>
          </Text>
        )
      } else {
        weekRow = (
          <Text>
            📅 7d <Text color={colorFor(used)}>{used}%</Text>
          </Text>
        )
      }
    }

    return (
      <Box flexDirection="column">
        <Text dimColor>
          {u.dir}
          {u.branch ? ` [${u.branch}]` : ''}
        </Text>
        <Text bold>{u.model}</Text>
        <Text>
          📝 {formatTokens(u.ctxTokens ?? 0)}/{formatTokens(u.ctxWindow)} (
          <Text color={colorFor(pct)}>{pct}%</Text>)
        </Text>
        {pct >= 80 && <Text color={colorFor(pct)}>⚠ 残り{formatTokens(remaining)}</Text>}
        {five && (
          <Text>
            🔋 5h <Text color={colorFor(five.percentUsed)}>{Math.round(five.percentUsed)}%</Text>
            {five.resetsAt && <Text dimColor> ({clock(new Date(five.resetsAt))}回復)</Text>}
          </Text>
        )}
        {weekRow}
      </Box>
    )
  })
}
