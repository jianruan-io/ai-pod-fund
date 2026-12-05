import { useEffect, useState } from 'react'
import { loadBooks, type BooksView, type Network } from './data.js'
import { sha256Web } from './hash.js'

const MIRROR: Record<Network, string> = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet.mirrornode.hedera.com',
}
const REFRESH_MS = 15_000

// Test reads a Hedera testnet topic, Live reads a mainnet topic. Override with ?test=0.0.N&live=0.0.N.
const params = new URLSearchParams(window.location.search)
type Env = 'test' | 'live'
const ENVS: Record<Env, { network: Network; topic: string | null }> = {
  test: { network: 'testnet', topic: params.get('test') ?? params.get('topic') ?? '0.0.11738405' },
  live: { network: 'mainnet', topic: params.get('live') },
}

type Scope = 'fund' | 'pod_a' | 'pod_b'
const SECTIONS = [
  ['statement', 'Statement'],
  ['performance', 'Performance'],
  ['positions', 'Positions'],
  ['ledger', 'Ledger'],
] as const

function money(v: number, signed = false): string {
  const digits = Math.abs(v) > 0 && Math.abs(v) < 1 ? 4 : 2
  const body = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const sign = v < 0 ? '−' : signed && v > 0 ? '+' : ''
  return `${sign}${body}`
}
const tone = (v: number) => (v > 0.00005 ? 'pos' : v < -0.00005 ? 'neg' : '')
const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`
const time = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function App() {
  const [env, setEnv] = useState<Env>(params.get('env') === 'live' ? 'live' : 'test')
  const [view, setView] = useState<BooksView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const { network: NETWORK, topic: TOPIC } = ENVS[env]

  const pick = (next: Env) => {
    setEnv(next)
    setView(null)
    setError(null)
    const u = new URL(window.location.href)
    u.searchParams.set('env', next)
    window.history.replaceState(null, '', u)
  }

  useEffect(() => {
    if (!TOPIC) return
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
  }, [env])

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">AI Pod Fund</div>
        <nav>
          {SECTIONS.map(([id, label]) => (
            <a key={id} href={`#${id}`}>{label}</a>
          ))}
        </nav>
        <dl className="meta">
          <dt>Source</dt>
          <dd>
            {TOPIC ? (
              <a href={`https://hashscan.io/${NETWORK}/topic/${TOPIC}`} target="_blank" rel="noreferrer">Hedera {NETWORK}<br />topic {TOPIC} ↗</a>
            ) : (
              'Hedera mainnet, no topic yet'
            )}
          </dd>
          <dt>Record</dt>
          <dd>{view ? <VerifyText view={view} /> : '–'}</dd>
          <dt>Refreshed</dt>
          <dd><i className={`pulse ${error ? 'err' : ''}`} />{loadedAt && view ? loadedAt.toLocaleTimeString() : TOPIC ? 'loading' : '–'}</dd>
        </dl>
      </aside>
      <main className="main">
        <div className="envbar">
          <div className="seg" role="tablist" aria-label="Environment">
            <button role="tab" aria-selected={env === 'test'} className={env === 'test' ? 'on' : ''} onClick={() => pick('test')}>Test · testnet · paper</button>
            <button role="tab" aria-selected={env === 'live'} className={env === 'live' ? 'on' : ''} onClick={() => pick('live')}>Live · mainnet</button>
          </div>
        </div>
        {!TOPIC && <div className="notice">Live has no mainnet topic yet. Nothing has traded with real money. Open with <code>?live=0.0.N</code> once the live topic exists.</div>}
        {error && <div className="notice bad">Topic unreachable: {error}</div>}
        {TOPIC && !view && !error && <div className="notice">Reading topic…</div>}
        {view && <Books view={view} />}
      </main>
    </div>
  )
}

function VerifyText({ view }: { view: BooksView }) {
  const v = view.verify
  if (!v.ok) return <span className="neg" title={v.issues.map((i) => i.detail).join('\n')}>Chain broken ({v.issues.length})</span>
  if (v.checked === 0) return <span title="No message carries chain fields">Unchained ({v.legacy})</span>
  return <span title={`${v.checked} chained messages, no gaps, no edits${v.legacy ? `; ${v.legacy} older unchained` : ''}`}>✓ {v.checked} chained, no gaps</span>
}

function Books({ view }: { view: BooksView }) {
  return (
    <>
      <section id="statement">
        <Head title="Fund statement" note="USD · marked to market · all pods" />
        <Statement view={view} />
      </section>

      <section id="performance">
        <Head title="Net P&L over time" note="USD, cumulative since start" />
        <PnlChart view={view} />
      </section>

      <section id="positions">
        <Head title="Open positions" note="USD" />
        <Positions view={view} />
      </section>

      <section id="ledger">
        <Head title="Ledger" note={`${view.messages} messages on the topic · each row links to its proof on HashScan`} action={<button className="btn" onClick={() => downloadCsv(view)}>CSV</button>} />
        <Blotter view={view} />
      </section>

      <footer className="foot">Rebuilt from the Hedera topic with the same replay code the fund runs. As of {time(view.asOf)}.</footer>
    </>
  )
}

function Head({ title, note, action }: { title: string; note?: string; action?: React.ReactNode }) {
  return (
    <div className="head">
      <div>
        <h2>{title}</h2>
        {note && <span className="note">{note}</span>}
      </div>
      {action}
    </div>
  )
}

function downloadCsv(view: BooksView) {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const lines = [
    ['time', 'pod', 'agent', 'type', 'entry', 'native', 'usd', 'settlement', 'message', 'transactions'].join(','),
    ...view.blotter.map((r) => [r.ts, r.pod ?? '', r.role, r.type, r.label, r.native, r.usd ?? '', r.onchain ? 'hedera' : 'paper', r.hashscan, r.txLinks.join(' ')].map(q).join(',')),
  ]
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }))
  a.download = `pod-fund-ledger-${view.topicId}.csv`
  a.click()
}

/** Sheet layout: group rows down the side, one column per pod, fund total last. */
function Statement({ view }: { view: BooksView }) {
  const cols: Scope[] = ['pod_a', 'pod_b', 'fund']
  const head: Record<Scope, [string, string]> = { pod_a: ['Pod A', 'Polymarket · paper'], pod_b: ['Pod B', 'SaucerSwap · testnet'], fund: ['Fund', 'Total'] }
  const sc = (k: Scope) => (k === 'fund' ? view.fund : view.pods[k])
  const kinds = [...new Set(view.blotter.filter((r) => r.type === 'cost').map((r) => r.label.replace(/^cost · /, '')))]
  const costOf = (k: Scope, kind: string) =>
    view.blotter.filter((r) => r.type === 'cost' && r.label.replace(/^cost · /, '') === kind && (k === 'fund' || r.pod === k)).reduce((x, r) => x + (r.usd ?? 0), 0)
  const hbarFees = (k: Scope) =>
    view.blotter.filter((r) => r.type === 'cost' && r.native.endsWith('HBAR') && (k === 'fund' || r.pod === k)).reduce((x, r) => x + parseFloat(r.native.replace(/,/g, '')), 0)

  type Row = { group: string } | { label: string; cell: (k: Scope) => React.ReactNode; bold?: boolean; sub?: boolean }
  const rows: Row[] = [
    { group: 'Capital' },
    { label: 'Starting capital', cell: (k) => money(sc(k).allocation_usd) },
    { label: 'Ending NAV', bold: true, cell: (k) => money(sc(k).equity_usd) },
    { group: 'Result' },
    { label: 'Gain / loss on positions and pool', cell: (k) => <span className={tone(view.bridge[k].result_usd)}>{money(view.bridge[k].result_usd, true)}</span> },
    ...kinds.map((kind): Row => ({ label: `Cost: ${kind}`, sub: true, cell: (k) => money(-costOf(k, kind)) })),
    { label: 'Total costs', cell: (k) => money(-view.bridge[k].costs_usd) },
    { label: 'Net P&L', bold: true, cell: (k) => <span className={tone(view.bridge[k].net_usd)}>{money(view.bridge[k].net_usd, true)}</span> },
    { label: 'Return', cell: (k) => <span className={tone(sc(k).return_pct)}>{pct(sc(k).return_pct)}</span> },
    { group: 'Risk and activity' },
    { label: 'Max drawdown', cell: (k) => `${sc(k).max_drawdown_pct.toFixed(2)}%` },
    { label: 'Current drawdown', cell: (k) => `${sc(k).current_drawdown_pct.toFixed(2)}%` },
    { label: 'Trades', cell: (k) => String(sc(k).trades) },
    { label: 'Win rate', cell: (k) => (sc(k).win_rate === null ? 'n/a' : `${(sc(k).win_rate! * 100).toFixed(0)}%`) },
    { label: 'Status', cell: (k) => sc(k).status },
    { group: 'Memo: gas paid in HBAR' },
    { label: 'HBAR fees', cell: (k) => (hbarFees(k) > 0 ? hbarFees(k).toFixed(6) : '–') },
  ]
  return (
    <div className="sheet">
      <table>
        <thead>
          <tr>
            <th className="lab">USD</th>
            {cols.map((k) => (
              <th key={k} className={`num ${k === 'fund' ? 'fund' : ''}`}>{head[k][0]}<span className="sub">{head[k][1]}</span></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) =>
            'group' in r ? (
              <tr key={i} className="grp"><td colSpan={4}>{r.group}</td></tr>
            ) : (
              <tr key={i} className={r.bold ? 'bold' : ''}>
                <td className={`lab ${r.sub ? 'indent' : ''}`}>{r.label}</td>
                {cols.map((k) => (
                  <td key={k} className={`num ${k === 'fund' ? 'fund' : ''}`}>{r.cell(k)}</td>
                ))}
              </tr>
            ),
          )}
        </tbody>
      </table>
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

  const W = 1000
  const H = 200
  const P = { l: 64, r: 12, t: 10, b: 24 }
  let body: React.ReactNode = <div className="empty">The chart starts at the first mark posted to the topic.</div>

  if (series.length >= 2) {
    const vals = series.map((s) => s.v)
    let lo = Math.min(0, ...vals)
    let hi = Math.max(0, ...vals)
    if (hi - lo < 0.02) {
      hi += 0.01
      lo -= 0.01
    }
    const padv = (hi - lo) * 0.1
    lo -= padv
    hi += padv
    const x = (i: number) => P.l + (i / (series.length - 1)) * (W - P.l - P.r)
    const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b)
    const path = series.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(s.v).toFixed(1)}`).join(' ')
    const ticks = Array.from({ length: 4 }, (_, i) => lo + ((hi - lo) * i) / 3)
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
            <text x={P.l - 8} y={y(t) + 4} textAnchor="end" className="axis">{money(t, true)}</text>
          </g>
        ))}
        <line x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} className="zero" />
        <path d={path} className="line" />
        <text x={P.l} y={H - 6} className="axis">{time(series[0]!.ts)}</text>
        <text x={W - P.r} y={H - 6} textAnchor="end" className="axis">{time(series[series.length - 1]!.ts)}</text>
        {h && hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} className="cross" />
            <circle cx={x(hover)} cy={y(h.v)} r={3.5} className="dotmark" />
            <g transform={`translate(${Math.min(x(hover) + 8, W - 170)},${P.t + 2})`}>
              <rect width={160} height={36} rx={3} className="tipbox" />
              <text x={8} y={14} className="tiptime">{time(h.ts)}</text>
              <text x={8} y={29} className="tipval">{money(h.v, true)}</text>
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

function Positions({ view }: { view: BooksView }) {
  const rows = view.positions.flatMap((p) => [
    ...p.positions.map((x) => ({
      key: `${p.pod}-${x.token_id}`,
      pod: p.pod,
      kind: x.outcome,
      name: x.question,
      size: `${x.shares.toLocaleString('en-US', { maximumFractionDigits: 2 })} sh`,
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
      size: `${x.lp_tokens.toLocaleString('en-US', { maximumFractionDigits: 4 })} LP`,
      avg: (x.lp_tokens > 0 ? x.cost_usd / x.lp_tokens : 0).toFixed(4),
      mark: x.lp_price_usd.toFixed(4),
      value: x.value_usd,
      pnl: x.unrealized_pnl_usd,
    })),
  ])
  return (
    <div className="sheet">
      <table>
        <thead>
          <tr>
            <th>Pod</th>
            <th>Side</th>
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
              <td>{r.kind}</td>
              <td className="wrap">{r.name}</td>
              <td className="num">{r.size}</td>
              <td className="num">{r.avg}</td>
              <td className="num">{r.mark}</td>
              <td className="num">{money(r.value)}</td>
              <td className={`num ${tone(r.pnl)}`}>{money(r.pnl, true)}</td>
            </tr>
          ))}
          {view.positions.map((p) => (
            <tr key={p.pod} className="cash">
              <td className="tk">{p.pod === 'pod_a' ? 'A' : 'B'}</td>
              <td>Cash</td>
              <td colSpan={4}>{p.pod === 'pod_a' ? 'Polymarket pod' : 'SaucerSwap pod'}</td>
              <td className="num">{money(p.cash_usd)}</td>
              <td></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Blotter({ view }: { view: BooksView }) {
  const rows = [...view.blotter].reverse()
  return (
    <div className="sheet tall">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Pod</th>
            <th>Agent</th>
            <th>Type</th>
            <th>Entry</th>
            <th className="num">Amount</th>
            <th className="num">USD</th>
            <th>Settled</th>
            <th>Proof</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={9} className="empty-row">No entries yet</td></tr>
          )}
          {rows.map((r) => (
            <tr key={r.seq}>
              <td className="nowrap">{time(r.ts)}</td>
              <td className="tk">{r.pod === 'pod_a' ? 'A' : r.pod === 'pod_b' ? 'B' : '–'}</td>
              <td>{r.role}</td>
              <td>{r.type}</td>
              <td className="wrap">{r.label}</td>
              <td className="num nowrap">{r.native}</td>
              <td className="num">{r.usd === null ? '' : money(r.usd)}</td>
              <td>{r.onchain ? 'Hedera' : r.type === 'fill' || r.type === 'cost' ? 'Paper' : ''}</td>
              <td className="nowrap">
                <a href={r.hashscan} target="_blank" rel="noreferrer">msg {r.seq} ↗</a>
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
