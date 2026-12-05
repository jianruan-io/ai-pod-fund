import { useEffect, useState } from 'react'
import { loadBooks, type BooksView, type Network } from './data.js'
import { sha256Web } from './hash.js'

const MIRROR: Record<Network, string> = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet.mirrornode.hedera.com',
}
const DEFAULT_TOPIC = '0.0.11736805'
const REFRESH_MS = 15_000

const params = new URLSearchParams(window.location.search)
const NETWORK: Network = params.get('network') === 'mainnet' ? 'mainnet' : 'testnet'
const TOPIC = params.get('topic') ?? DEFAULT_TOPIC

const POD_NAME = { pod_a: 'Pod A · Polymarket', pod_b: 'Pod B · SaucerSwap' } as const
type Scope = 'fund' | 'pod_a' | 'pod_b'

function money(v: number, signed = false): string {
  const digits = Math.abs(v) > 0 && Math.abs(v) < 1 ? 4 : 2
  const body = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const sign = v < 0 ? '−' : signed && v > 0 ? '+' : ''
  return `${sign}$${body}`
}
const tone = (v: number) => (v > 0.00005 ? 'pos' : v < -0.00005 ? 'neg' : '')
const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`
const time = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function App() {
  const [view, setView] = useState<BooksView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const next = await loadBooks({ mirrorUrl: MIRROR[NETWORK], topicId: TOPIC, network: NETWORK, sha256: sha256Web })
        if (!alive) return
        setView(next)
        setError(null)
        setLoadedAt(new Date())
      } catch (e) {
        if (alive) setError((e as Error).message)
      }
    }
    void load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  return (
    <div className="shell">
      <header className="bar">
        <div className="brand">AI Pod Fund</div>
        <div className="bar-right">
          {view && <VerifyPill view={view} />}
          <span className={`mode ${view?.mode === 'live' ? 'live' : 'paper'}`}>{view?.mode === 'live' ? 'LIVE' : 'PAPER · TESTNET'}</span>
          <a className="topic" href={`https://hashscan.io/${NETWORK}/topic/${TOPIC}`} target="_blank" rel="noreferrer">
            Topic {TOPIC} ↗
          </a>
          <span className="updated"><i className={`pulse ${error ? 'err' : ''}`} />{loadedAt ? loadedAt.toLocaleTimeString() : 'loading'}</span>
        </div>
      </header>
      <main className="content">
        {error && <div className="notice bad">Topic unreachable: {error}</div>}
        {!view && !error && <div className="notice">Reading topic…</div>}
        {view && <Books view={view} />}
      </main>
    </div>
  )
}

function VerifyPill({ view }: { view: BooksView }) {
  const v = view.verify
  if (!v.ok) {
    return <span className="pill bad" title={v.issues.map((i) => i.detail).join('\n')}>Chain broken · {v.issues.length}</span>
  }
  if (v.checked === 0) return <span className="pill" title="No message on this topic carries chain fields">Unchained · {v.legacy}</span>
  return (
    <span className="pill good" title={`${v.checked} chained messages, no gaps, no edits${v.legacy ? `; ${v.legacy} older unchained` : ''}`}>
      ✓ Verified · {v.checked}
    </span>
  )
}

function Books({ view }: { view: BooksView }) {
  const f = view.fund
  return (
    <>
      <section className="head">
        <Stat label="Net asset value" value={money(f.equity_usd)} sub={`from ${money(f.allocation_usd)}`} big />
        <Stat label="Net P&L" value={money(f.net_pnl_usd, true)} sub={pct(f.return_pct)} tone={tone(f.net_pnl_usd)} big />
        <Stat label="Costs" value={money(-f.costs_usd)} sub="gas · data · fees" tone={f.costs_usd > 0 ? 'neg' : ''} />
        <Stat label="Max drawdown" value={`${f.max_drawdown_pct.toFixed(2)}%`} sub={`now ${f.current_drawdown_pct.toFixed(2)}%`} />
        <Stat label="Trades" value={String(f.trades)} sub={f.win_rate === null ? 'none closed' : `${(f.win_rate * 100).toFixed(0)}% wins`} />
      </section>

      <Panel title="P&L over time">
        <PnlChart view={view} />
      </Panel>

      <Panel title="Income statement">
        <Attribution view={view} />
      </Panel>

      <Panel title="Open positions">
        <Positions view={view} />
      </Panel>

      <Panel title={`Ledger · ${view.messages} entries on the topic`}>
        <Blotter view={view} />
      </Panel>

      <footer className="foot">Rebuilt from the Hedera topic by the same replay code the fund runs. As of {time(view.asOf)}.</footer>
    </>
  )
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function Stat({ label, value, sub, tone: t, big }: { label: string; value: string; sub?: string; tone?: string; big?: boolean }) {
  return (
    <div className={`stat ${big ? 'big' : ''}`}>
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${t ?? ''}`}>{value}</div>
      {sub && <div className={`stat-sub ${big ? t ?? '' : ''}`}>{sub}</div>}
    </div>
  )
}

/** Cumulative net P&L against the starting allocation, one scope at a time, with a hover readout. */
function PnlChart({ view }: { view: BooksView }) {
  const [scope, setScope] = useState<Scope>('fund')
  const [hover, setHover] = useState<number | null>(null)
  const start = scope === 'fund' ? view.fund.allocation_usd : view.pods[scope].allocation_usd
  const series = view.nav.map((p) => ({ ts: p.ts, v: p[scope] - start }))
  const tabs: Array<[Scope, string]> = [['fund', 'Fund'], ['pod_a', 'Pod A'], ['pod_b', 'Pod B']]

  const W = 1080
  const H = 260
  const P = { l: 64, r: 16, t: 14, b: 28 }
  let body: React.ReactNode = <div className="empty">The chart starts at the first mark posted to the topic.</div>

  if (series.length >= 2) {
    const vals = series.map((s) => s.v)
    let lo = Math.min(0, ...vals)
    let hi = Math.max(0, ...vals)
    if (hi - lo < 0.02) {
      hi += 0.01
      lo -= 0.01
    }
    const padv = (hi - lo) * 0.12
    lo -= padv
    hi += padv
    const x = (i: number) => P.l + (i / (series.length - 1)) * (W - P.l - P.r)
    const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b)
    const path = series.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(s.v).toFixed(1)}`).join(' ')
    const area = `${path} L${x(series.length - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z`
    const last = series[series.length - 1]!.v
    const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4)
    const h = hover === null ? null : series[hover]!
    body = (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="chart"
        role="img"
        aria-label="Cumulative net P&L"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          const px = ((e.clientX - r.left) / r.width) * W
          setHover(Math.max(0, Math.min(series.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (series.length - 1)))))
        }}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={P.l - 10} y={y(t) + 4} textAnchor="end" className="axis">{money(t, true)}</text>
          </g>
        ))}
        <line x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} className="zero" />
        <path d={area} className={`area ${last >= 0 ? 'pos' : 'neg'}`} />
        <path d={path} className={`line ${last >= 0 ? 'pos' : 'neg'}`} />
        <text x={P.l} y={H - 8} className="axis">{time(series[0]!.ts)}</text>
        <text x={W - P.r} y={H - 8} textAnchor="end" className="axis">{time(series[series.length - 1]!.ts)}</text>
        {h && hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} className="cross" />
            <circle cx={x(hover)} cy={y(h.v)} r={4} className="dotmark" />
            <g transform={`translate(${Math.min(x(hover) + 10, W - 190)},${P.t + 4})`}>
              <rect width={176} height={42} rx={4} className="tipbox" />
              <text x={10} y={17} className="tiptime">{time(h.ts)}</text>
              <text x={10} y={34} className={`tipval ${tone(h.v)}`}>{money(h.v, true)}</text>
            </g>
          </g>
        )}
      </svg>
    )
  }

  return (
    <>
      <div className="tabs">
        {tabs.map(([k, label]) => (
          <button key={k} className={scope === k ? 'on' : ''} onClick={() => setScope(k)}>{label}</button>
        ))}
      </div>
      {body}
    </>
  )
}

/** Income-statement layout: line items down the side, one column per pod, fund total last. */
function Attribution({ view }: { view: BooksView }) {
  const cols: Scope[] = ['pod_a', 'pod_b', 'fund']
  const head: Record<Scope, [string, string]> = { pod_a: ['Pod A', 'Polymarket · paper'], pod_b: ['Pod B', 'SaucerSwap'], fund: ['Fund', 'Both pods'] }
  const sc = (k: Scope) => (k === 'fund' ? view.fund : view.pods[k])
  // cost lines by kind, summed from the ledger entries on the topic
  const kinds = [...new Set(view.blotter.filter((r) => r.type === 'cost').map((r) => r.label.replace(/^cost · /, '')))]
  const costOf = (k: Scope, kind: string) =>
    view.blotter.filter((r) => r.type === 'cost' && r.label.replace(/^cost · /, '') === kind && (k === 'fund' || r.pod === k)).reduce((n, r) => n + (r.usd ?? 0), 0)
  type Row = { label: string; cell: (k: Scope) => React.ReactNode; strong?: boolean; sub?: boolean }
  const rows: Row[] = [
    { label: 'Starting capital', cell: (k) => money(sc(k).allocation_usd) },
    { label: 'Result on positions and pool', cell: (k) => <span className={tone(view.bridge[k].result_usd)}>{money(view.bridge[k].result_usd, true)}</span> },
    ...kinds.map((kind): Row => ({ label: `Cost · ${kind}`, sub: true, cell: (k) => { const c = costOf(k, kind); return <span className={c > 0 ? 'neg' : ''}>{money(-c)}</span> } })),
    { label: 'Total costs', cell: (k) => <span className={view.bridge[k].costs_usd > 0 ? 'neg' : ''}>{money(-view.bridge[k].costs_usd)}</span> },
    { label: 'Net P&L', strong: true, cell: (k) => <span className={tone(view.bridge[k].net_usd)}>{money(view.bridge[k].net_usd, true)}</span> },
    { label: 'Ending NAV', strong: true, cell: (k) => money(sc(k).equity_usd) },
    { label: 'Return', cell: (k) => <span className={tone(sc(k).return_pct)}>{pct(sc(k).return_pct)}</span> },
    { label: 'Max drawdown', cell: (k) => `${sc(k).max_drawdown_pct.toFixed(2)}%` },
    { label: 'Trades', cell: (k) => String(sc(k).trades) },
    { label: 'Status', cell: (k) => <span className={`status ${sc(k).status}`}>{sc(k).status}</span> },
  ]
  return (
    <div className="scroll">
      <table className="dense stmt">
        <thead>
          <tr>
            <th></th>
            {cols.map((k) => (
              <th key={k} className="num">{head[k][0]}<span className="sub">{head[k][1]}</span></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className={r.strong ? 'strong-row' : ''}>
              <td className={r.sub ? 'indent' : ''}>{r.label}</td>
              {cols.map((k) => (
                <td key={k} className={`num ${k === 'fund' ? 'fund-col' : ''}`}>{r.cell(k)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Positions({ view }: { view: BooksView }) {
  const rows = view.positions.flatMap((p) => [
    ...p.positions.map((x) => ({
      key: `${p.pod}-${x.token_id}`,
      pod: p.pod,
      kind: x.outcome.toUpperCase(),
      name: x.question,
      size: x.shares.toLocaleString('en-US', { maximumFractionDigits: 2 }),
      avg: x.avg_price.toFixed(3),
      mark: x.mark_price.toFixed(3),
      value: x.value_usd,
      pnl: x.unrealized_pnl_usd,
    })),
    ...p.liquidity.map((x) => ({
      key: `${p.pod}-lp-${x.pool_id}`,
      pod: p.pod,
      kind: 'LP',
      name: `SaucerSwap USDC/HBAR · pool ${x.pool_id}`,
      size: x.lp_tokens.toLocaleString('en-US', { maximumFractionDigits: 4 }),
      avg: (x.lp_tokens > 0 ? x.cost_usd / x.lp_tokens : 0).toFixed(4),
      mark: x.lp_price_usd.toFixed(4),
      value: x.value_usd,
      pnl: x.unrealized_pnl_usd,
    })),
  ])
  const cash = view.positions.map((p) => ({ pod: p.pod, cash: p.cash_usd }))
  return (
    <>
      <div className="scroll">
        <table className="dense">
          <thead>
            <tr>
              <th>Pod</th>
              <th>Type</th>
              <th>Position</th>
              <th className="num">Size</th>
              <th className="num">Avg</th>
              <th className="num">Mark</th>
              <th className="num">Value</th>
              <th className="num">Unrealized</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={8} className="empty-row">No open positions</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="tk">{r.pod === 'pod_a' ? 'A' : 'B'}</td>
                <td><span className="type">{r.kind}</span></td>
                <td className="wrap">{r.name}</td>
                <td className="num">{r.size}</td>
                <td className="num">{r.avg}</td>
                <td className="num">{r.mark}</td>
                <td className="num">{money(r.value)}</td>
                <td className={`num ${tone(r.pnl)}`}>{money(r.pnl, true)}</td>
              </tr>
            ))}
            {cash.map((c) => (
              <tr key={c.pod} className="cash">
                <td className="tk">{c.pod === 'pod_a' ? 'A' : 'B'}</td>
                <td><span className="type">CASH</span></td>
                <td className="muted">{POD_NAME[c.pod]}</td>
                <td colSpan={3}></td>
                <td className="num">{money(c.cash)}</td>
                <td></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function Blotter({ view }: { view: BooksView }) {
  const rows = [...view.blotter].reverse()
  return (
    <div className="scroll tall">
      <table className="dense">
        <thead>
          <tr>
            <th>Time</th>
            <th>Pod</th>
            <th>Agent</th>
            <th>Type</th>
            <th>Entry</th>
            <th className="num">USD</th>
            <th>HashScan</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={7} className="empty-row">No entries yet</td></tr>
          )}
          {rows.map((r) => (
            <tr key={r.seq}>
              <td className="nowrap muted">{time(r.ts)}</td>
              <td className="tk">{r.pod === 'pod_a' ? 'A' : r.pod === 'pod_b' ? 'B' : '–'}</td>
              <td>{r.role}</td>
              <td><span className={`type t-${r.type}`}>{r.type}</span></td>
              <td className="wrap">{r.label}</td>
              <td className="num">{r.usd === null ? '' : money(r.usd)}</td>
              <td className="nowrap">
                <a href={r.hashscan} target="_blank" rel="noreferrer">#{r.seq} ↗</a>
                {r.txLinks.map((u, i) => (
                  <a key={u} href={u} target="_blank" rel="noreferrer" className="tx">tx{i + 1} ↗</a>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
