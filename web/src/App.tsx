import { useEffect, useState } from 'react'
import { loadBooks, type BooksView, type Network } from './data.js'
import { sha256Web } from './hash.js'
import { LIVE_START } from '../../src/config.js'

const MIRROR: Record<Network, string> = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet.mirrornode.hedera.com',
}
const REFRESH_MS = 15_000
/** Hedera's published fee for one topic message. Shown as an estimate: the page cannot read the paying account's records. */
const TOPIC_MESSAGE_FEE_USD = 0.0001

// Test reads a Hedera testnet topic, Live reads a mainnet topic. Override with ?test=0.0.N&live=0.0.N.
const params = new URLSearchParams(window.location.search)
type Env = 'test' | 'live'
/** Hedera mainnet topic of the live fund; set it once `pnpm setup:hedera:live` has created it. */
const LIVE_TOPIC: string | null = '0.0.10978354'
const LIVE_START_USD = { pod_a: LIVE_START.pod_a, pod_b: LIVE_START.pod_b }

const ENVS: Record<Env, { network: Network; topic: string | null }> = {
  test: { network: 'testnet', topic: params.get('test') ?? params.get('topic') ?? '0.0.11738405' },
  live: { network: 'mainnet', topic: params.get('live') ?? LIVE_TOPIC },
}

type Scope = 'fund' | 'pod_a' | 'pod_b'
const SECTIONS = [
  ['pnl', 'P&L'],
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
        const next = await loadBooks({ mirrorUrl: MIRROR[NETWORK], topicId: TOPIC, network: NETWORK, sha256: sha256Web, podStartUsd: env === 'live' ? LIVE_START_USD : undefined, startAt: env === 'live' ? LIVE_START.at : undefined })
        if (!alive) return
        setView(next)
        setError(null)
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
    <div className="report">
      <header className="top">
        <h1>
          <svg className="logo" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="6.5" r="3.6" /><circle cx="6" cy="17" r="3.6" /><circle cx="18" cy="17" r="3.6" /></svg>
          AI Pod Fund
        </h1>
        <div className="seg" role="tablist" aria-label="Environment">
          <button role="tab" aria-selected={env === 'test'} className={env === 'test' ? 'on' : ''} onClick={() => pick('test')}>Test</button>
          <button role="tab" aria-selected={env === 'live'} className={env === 'live' ? 'on' : ''} onClick={() => pick('live')}>Live</button>
        </div>
      </header>
      <div className="cols">
        <aside className="toc">
          <nav aria-label="Contents">
            {SECTIONS.map(([id, label]) => (
              <a key={id} href={`#${id}`}>{label}</a>
            ))}
          </nav>
          <div className="proof">
            {TOPIC && <a href={`https://hashscan.io/${NETWORK}/topic/${TOPIC}`} target="_blank" rel="noreferrer" title="The public Hedera topic every number on this page is computed from">Hedera {NETWORK} topic ↗</a>}
            {view && <VerifyText view={view} />}
          </div>
        </aside>
        <main className="main">
          {!TOPIC && <div className="notice">Live has no mainnet topic yet. Nothing has traded with real money. Open with <code>?live=0.0.N</code> once the live topic exists.</div>}
          {error && <div className="notice bad">Topic unreachable: {error}</div>}
          {TOPIC && !view && !error && <div className="notice">Reading topic…</div>}
          {view && <Books view={view} />}
        </main>
      </div>
    </div>
  )
}

function VerifyText({ view }: { view: BooksView }) {
  const v = view.verify
  if (!v.ok) return <span className="neg" title={v.issues.map((i) => i.detail).join('\n')}>Record broken ({v.issues.length})</span>
  if (v.checked === 0) return <span title="No message carries chain fields">Unchained ({v.legacy})</span>
  return null
}

function Books({ view }: { view: BooksView }) {
  return (
    <>
      <section id="pnl">
        <Head title="P&L" note={view.mode === 'live' ? `USD · marked to market · measured against the real wallet balances at ${new Date(LIVE_START.at).toLocaleString()}` : 'USD · marked to market'} />
        <Statement view={view} />
      </section>

      <section id="performance">
        <Head title="Performance" note="USD · P&L since start, one point per mark posted to the topic" />
        <PnlChart view={view} />
        <Performance view={view} />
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
  const live = view.mode === 'live'
  const head: Record<Scope, [string, string]> = { pod_a: ['Pod A', `Polymarket · ${live ? 'live' : 'paper'}`], pod_b: ['Pod B', `SaucerSwap · ${live ? 'mainnet' : 'testnet'}`], fund: ['Fund', 'Total'] }
  const sc = (k: Scope) => (k === 'fund' ? view.fund : view.pods[k])
  // Overhead is fund-level and self-reported, so it sits below Net P&L instead of inside it.
  const kinds = [...new Set(view.blotter.filter((r) => r.type === 'cost').map((r) => r.label.replace(/^cost · /, '')))].filter((kind) => kind !== 'overhead')
  const topicFeesUsd = view.messages * TOPIC_MESSAGE_FEE_USD
  const overheadUsd = view.fund.overhead_usd ?? 0
  const fundOnly = (k: Scope, v: React.ReactNode) => (k === 'fund' ? v : '–')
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
    { group: 'After shared overhead' },
    { label: `Topic message fees (estimated, ${view.messages} messages)`, sub: true, cell: (k) => fundOnly(k, money(-topicFeesUsd)) },
    { label: 'Inference overhead (self-reported)', sub: true, cell: (k) => fundOnly(k, money(-overheadUsd)) },
    { label: 'P&L after overhead', bold: true, cell: (k) => fundOnly(k, <span className={tone(view.bridge.fund.net_usd - topicFeesUsd - overheadUsd)}>{money(view.bridge.fund.net_usd - topicFeesUsd - overheadUsd, true)}</span>) },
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

/** Net P&L after each mark posted to the topic, as plain numbers. */
const W = 760

/** P&L over time for the fund or one pod, relative to starting capital. */
function PnlChart({ view }: { view: BooksView }) {
  const [scope, setScope] = useState<Scope>('fund')
  const start = { pod_a: view.pods.pod_a.allocation_usd, pod_b: view.pods.pod_b.allocation_usd, fund: view.pods.pod_a.allocation_usd + view.pods.pod_b.allocation_usd }
  const pts = view.nav.map((r) => ({ t: Date.parse(r.ts), v: r[scope] - start[scope] }))
  const H = 190, L = 56, R = 16, T = 14, B = 24
  const body = (() => {
    if (pts.length < 2) return <div className="empty">Not enough marks yet to draw a line.</div>
    const t0 = pts[0]!.t, t1 = Math.max(pts[pts.length - 1]!.t, t0 + 1)
    const lo = Math.min(0, ...pts.map((p) => p.v)), hi = Math.max(0, ...pts.map((p) => p.v))
    const pad = (hi - lo || 1) * 0.15
    const y0 = lo - pad, y1 = hi + pad
    const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R)
    const y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B)
    const last = pts[pts.length - 1]!
    const ticks = [y1 - pad, 0, y0 + pad]
    return (
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`P&L over time, ${scope}`}>
        {ticks.map((v, i) => (
          <g key={i}>
            <line className={v === 0 ? 'zero' : 'grid'} x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
            <text className="axis" x={L - 8} y={y(v) + 3.5} textAnchor="end">{money(v, true)}</text>
          </g>
        ))}
        <polyline className="line" points={pts.map((p) => `${x(p.t)},${y(p.v)}`).join(' ')} />
        <circle className="dotmark" cx={x(last.t)} cy={y(last.v)} r="3.5" />
        <text className={`tipval ${tone(last.v)}`} x={x(last.t) - 8} y={y(last.v) - 9} textAnchor="end">{money(last.v, true)}</text>
        <text className="axis" x={L} y={H - 6}>{time(view.nav[0]!.ts)}</text>
        <text className="axis" x={W - R} y={H - 6} textAnchor="end">{time(view.nav[view.nav.length - 1]!.ts)}</text>
      </svg>
    )
  })()
  return (
    <div className="chartbox">
      <div className="tabs" role="tablist" aria-label="Chart scope">
        {(['fund', 'pod_a', 'pod_b'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={scope === k} className={scope === k ? 'on' : ''} onClick={() => setScope(k)}>{k === 'fund' ? 'Fund' : k === 'pod_a' ? 'Pod A' : 'Pod B'}</button>
        ))}
      </div>
      {body}
    </div>
  )
}

function Performance({ view }: { view: BooksView }) {
  const sa = view.pods.pod_a.allocation_usd
  const sb = view.pods.pod_b.allocation_usd
  const rows = [...view.nav].reverse()
  return (
    <div className="sheet tall">
      <table>
        <thead>
          <tr>
            <th>Mark time</th>
            <th className="num">Pod A NAV</th>
            <th className="num">Pod B NAV</th>
            <th className="num">Fund NAV</th>
            <th className="num">Pod A P&amp;L</th>
            <th className="num">Pod B P&amp;L</th>
            <th className="num">Fund P&amp;L</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.ts}-${i}`}>
              <td className="nowrap">{time(r.ts)}</td>
              <td className="num">{money(r.pod_a)}</td>
              <td className="num">{money(r.pod_b)}</td>
              <td className="num">{money(r.fund)}</td>
              <td className={`num ${tone(r.pod_a - sa)}`}>{money(r.pod_a - sa, true)}</td>
              <td className={`num ${tone(r.pod_b - sb)}`}>{money(r.pod_b - sb, true)}</td>
              <td className={`num ${tone(r.fund - sa - sb)}`}>{money(r.fund - sa - sb, true)}</td>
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
              <td className="num nowrap">{r.legs.length ? r.legs.map((l) => <div key={l}>{l}</div>) : r.native}</td>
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
