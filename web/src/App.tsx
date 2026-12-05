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
const POD_SHORT = { pod_a: ['Pod A', 'Polymarket'], pod_b: ['Pod B', 'SaucerSwap'], fund: ['Fund', 'both pods'] } as const

function money(v: number, signed = false): string {
  const digits = Math.abs(v) > 0 && Math.abs(v) < 1 ? 4 : 2
  const body = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const sign = v < 0 ? '−' : signed && v > 0 ? '+' : ''
  return `${sign}$${body}`
}
const tone = (v: number) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '')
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
    <div className="page">
      <header className="top">
        <div>
          <h1>AI Pod Fund</h1>
        </div>
        <div className="meta">
          <a className="chip" href={`https://hashscan.io/${NETWORK}/topic/${TOPIC}`} target="_blank" rel="noreferrer">
            {NETWORK} · topic {TOPIC} ↗
          </a>
          <span className={`chip ${view?.mode === 'live' ? 'live' : 'paper'}`}>{view?.mode === 'live' ? 'LIVE' : 'PAPER / TESTNET'}</span>
          <span className="muted">{loadedAt ? `updated ${loadedAt.toLocaleTimeString()}` : 'loading…'}</span>
        </div>
      </header>

      {error && <div className="banner bad">Topic unreachable: {error}</div>}
      {!view && !error && <div className="banner">Reading topic…</div>}
      {view && <Books view={view} />}
    </div>
  )
}

function Books({ view }: { view: BooksView }) {
  const f = view.fund
  return (
    <>
      <VerifyBanner view={view} />

      <section className="kpis">
        <Kpi label="Net asset value" value={money(f.equity_usd)} sub={`start ${money(f.allocation_usd)}`} />
        <Kpi label="Net P&L" value={money(f.net_pnl_usd, true)} tone={tone(f.net_pnl_usd)} sub={pct(f.return_pct)} />
        <Kpi label="Costs" value={money(f.costs_usd)} />
        <Kpi label="Max drawdown" value={`${f.max_drawdown_pct.toFixed(2)}%`} />
        <Kpi label="Trades" value={String(f.trades)} sub={f.win_rate === null ? 'none closed' : `${(f.win_rate * 100).toFixed(0)}% wins`} />
      </section>

      <section className="grid2">
        <div className="card">
          <h2>P&amp;L bridge</h2>
          <Bridge view={view} />
        </div>

        <div className="card">
          <h2>Net asset value</h2>
          <NavChart nav={view.nav} />
          <div className="legend">
            <span><i className="dot fund" /> Fund ÷ 2</span>
            <span><i className="dot a" /> Pod A</span>
            <span><i className="dot b" /> Pod B</span>
          </div>
        </div>
      </section>

      <section className="card">
        <h2>Open positions</h2>
        <Positions view={view} />
      </section>

      <section className="card">
        <h2>Every entry</h2>
        <Blotter view={view} />
      </section>

      <footer className="foot">
        {view.messages} messages · as of {time(view.asOf)}
      </footer>
    </>
  )
}

/** Result, costs and net for each pod as bars drawn to one scale. */
function Bridge({ view }: { view: BooksView }) {
  const keys = ['pod_a', 'pod_b', 'fund'] as const
  const max = Math.max(0.0001, ...keys.flatMap((k) => [Math.abs(view.bridge[k].result_usd), view.bridge[k].costs_usd, Math.abs(view.bridge[k].net_usd)]))
  const bar = (label: string, v: number) => {
    const w = (Math.abs(v) / max) * 50
    return (
      <div className="bar" key={label}>
        <div className="track" title={label}>
          <span className="zero" style={{ left: '50%' }} />
          <span className={`fill ${v >= 0 ? 'p' : 'n'}`} style={{ width: `${w}%`, left: v >= 0 ? '50%' : `${50 - w}%` }} />
        </div>
        <span className={`val ${tone(v)}`}>{money(v, true)}</span>
      </div>
    )
  }
  return (
    <div className="bridge">
      {keys.map((k) => (
        <div className="bridge-row" key={k}>
          <div className="bridge-name">
            {POD_SHORT[k][0]}
            <small>{POD_SHORT[k][1]} · {k === 'fund' ? view.fund.status : view.pods[k].status}</small>
          </div>
          <div className="bars">
            <div className="bar-head"><span>Result · Costs · Net</span><span></span></div>
            {bar('Result', view.bridge[k].result_usd)}
            {bar('Costs', -view.bridge[k].costs_usd)}
            {bar('Net', view.bridge[k].net_usd)}
          </div>
        </div>
      ))}
    </div>
  )
}

function Kpi({ label, value, sub, tone: t }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className={`kpi-value ${t ?? ''}`}>{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  )
}

function VerifyBanner({ view }: { view: BooksView }) {
  const v = view.verify
  if (!v.ok) {
    return (
      <div className="banner bad">
        <strong>Record broken.</strong> Numbers may be incomplete.
        <ul>
          {v.issues.slice(0, 6).map((i, n) => (
            <li key={n}>{i.detail}</li>
          ))}
        </ul>
      </div>
    )
  }
  if (v.checked === 0) {
    return (
      <div className="banner">
        <strong>Not checkable yet.</strong> {v.legacy} messages have no chain.
      </div>
    )
  }
  return (
    <div className="banner good">
      <strong>✓ Verified.</strong> {v.checked} chained messages, no gaps, no edits.
      {v.legacy > 0 && <span className="muted"> {v.legacy} older, unchained.</span>}
    </div>
  )
}

function NavChart({ nav }: { nav: BooksView['nav'] }) {
  if (nav.length < 2) return <div className="muted pad">No marks yet.</div>
  const W = 640
  const H = 220
  const P = { l: 56, r: 12, t: 12, b: 24 }
  const all = nav.flatMap((p) => [p.fund / 2, p.pod_a, p.pod_b])
  let lo = Math.min(...all)
  let hi = Math.max(...all)
  if (hi - lo < 1) {
    lo -= 0.5
    hi += 0.5
  }
  const pad = (hi - lo) * 0.15
  lo -= pad
  hi += pad
  const x = (i: number) => P.l + (i / (nav.length - 1)) * (W - P.l - P.r)
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b)
  const line = (pick: (p: BooksView['nav'][number]) => number) => nav.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(pick(p)).toFixed(1)}`).join(' ')
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Net asset value over time">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="grid" />
          <text x={P.l - 8} y={y(t) + 4} textAnchor="end" className="axis">{`$${t.toFixed(2)}`}</text>
        </g>
      ))}
      <path d={line((p) => p.pod_a)} className="ln a" />
      <path d={line((p) => p.pod_b)} className="ln b" />
      <path d={line((p) => p.fund / 2)} className="ln fund" />
      {nav.map((p, i) => (
        <circle key={i} cx={x(i)} cy={y(p.fund / 2)} r={2.5} className="pt" />
      ))}
      <text x={P.l} y={H - 6} className="axis">{time(nav[0]!.ts)}</text>
      <text x={W - P.r} y={H - 6} textAnchor="end" className="axis">{time(nav[nav.length - 1]!.ts)}</text>
    </svg>
  )
}

function Positions({ view }: { view: BooksView }) {
  const rows = view.positions.flatMap((p) => [
    ...p.positions.map((x) => ({
      key: `${p.pod}-${x.token_id}`,
      pod: p.pod,
      name: `${x.outcome} · ${x.question}`,
      size: `${x.shares.toLocaleString('en-US', { maximumFractionDigits: 2 })} shares`,
      avg: x.avg_price.toFixed(3),
      mark: x.mark_price.toFixed(3),
      value: x.value_usd,
      pnl: x.unrealized_pnl_usd,
    })),
    ...p.liquidity.map((x) => ({
      key: `${p.pod}-lp-${x.pool_id}`,
      pod: p.pod,
      name: `SaucerSwap USDC/HBAR liquidity (pool ${x.pool_id})`,
      size: `${x.lp_tokens.toLocaleString('en-US', { maximumFractionDigits: 4 })} LP tokens`,
      avg: (x.lp_tokens > 0 ? x.cost_usd / x.lp_tokens : 0).toFixed(4),
      mark: x.lp_price_usd.toFixed(4),
      value: x.value_usd,
      pnl: x.unrealized_pnl_usd,
    })),
  ])
  const cash = view.positions.map((p) => `${POD_NAME[p.pod]} cash ${money(p.cash_usd)}`).join(' · ')
  if (rows.length === 0) return <div className="muted pad">No open positions. {cash}</div>
  return (
    <>
      <div className="scroll"><table>
        <thead>
          <tr>
            <th>Pod</th>
            <th>Position</th>
            <th className="num">Size</th>
            <th className="num">Avg</th>
            <th className="num">Mark</th>
            <th className="num">Value</th>
            <th className="num">Unrealized</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="nowrap"><i className={`pod-dot ${r.pod === 'pod_a' ? 'a' : 'b'}`} />{POD_NAME[r.pod]}</td>
              <td className="wrap">{r.name}</td>
              <td className="num">{r.size}</td>
              <td className="num">{r.avg}</td>
              <td className="num">{r.mark}</td>
              <td className="num">{money(r.value)}</td>
              <td className={`num ${tone(r.pnl)}`}>{money(r.pnl, true)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <p className="muted small">{cash}</p>
    </>
  )
}

function Blotter({ view }: { view: BooksView }) {
  const rows = [...view.blotter].reverse()
  if (rows.length === 0) return <div className="muted pad">No entries yet.</div>
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Pod</th>
            <th>Agent</th>
            <th>Entry</th>
            <th className="num">USD</th>
            <th>Proof</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.seq}>
              <td className="nowrap">{time(r.ts)}</td>
              <td><i className={`pod-dot ${r.pod === 'pod_a' ? 'a' : r.pod === 'pod_b' ? 'b' : 'n'}`} />{r.pod === 'pod_a' ? 'A' : r.pod === 'pod_b' ? 'B' : '—'}</td>
              <td>{r.role}</td>
              <td className="wrap"><span className={`tag ${r.type}`}>{r.type}</span> {r.label}</td>
              <td className="num">{r.usd === null ? '' : money(r.usd)}</td>
              <td className="nowrap">
                <a href={r.hashscan} target="_blank" rel="noreferrer">message #{r.seq} ↗</a>
                {r.txLinks.map((u, i) => (
                  <a key={u} href={u} target="_blank" rel="noreferrer" className="tx">tx {i + 1} ↗</a>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
