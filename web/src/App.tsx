import { useEffect, useState } from 'react'
import { loadBooks, type Bet, type BooksView, type Network } from './data.js'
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
const LIVE_TOPIC: string | null = '0.0.10978449'
const LIVE_START_USD = { pod_a: LIVE_START.pod_a, pod_b: LIVE_START.pod_b }

const ENVS: Record<Env, { network: Network; topic: string | null }> = {
  test: { network: 'testnet', topic: params.get('test') ?? params.get('topic') ?? '0.0.11738405' },
  live: { network: 'mainnet', topic: params.get('live') ?? LIVE_TOPIC },
}

type Scope = 'fund' | 'pod_a' | 'pod_b'
const SECTIONS = [
  ['pnl', 'P&L'],
  ['bets', 'Bets'],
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
  const [env, setEnv] = useState<Env>(params.get('env') === 'test' ? 'test' : 'live')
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
        const next = await loadBooks({ mirrorUrl: MIRROR[NETWORK], topicId: TOPIC, network: NETWORK, sha256: sha256Web, settleLocally: true, podStartUsd: env === 'live' ? LIVE_START_USD : undefined, startAt: env === 'live' ? LIVE_START.at : undefined })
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

      <section id="bets">
        <Head title="Bets" note="Same lines as Polymarket's History tab: Buy, then Redeem (won) or Loss. Each links to its proof on HashScan." />
        <Bets bets={view.bets} />
      </section>

      <section id="ledger">
        <Head title="Ledger" note={`All ${view.messages} records on the topic, including fees and snapshots · each row links to its proof on HashScan`} action={<button className="btn" onClick={() => downloadCsv(view)}>CSV</button>} />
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
    ...view.blotter.map((r) => [r.ts, r.pod ?? '', r.role, r.type, r.label, r.native, r.usd ?? '', r.onchain ? 'hedera' : r.seq === 0 ? 'pending' : 'topic', r.hashscan, r.txLinks.join(' ')].map(q).join(',')),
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

type MarketInfo = { question: string; outcomes: string[]; tokens: string[] }

/** Market names come from Polymarket's public API; the topic only stores the market number. */
function useMarketInfo(ids: string[]) {
  const [info, setInfo] = useState<Record<string, MarketInfo>>({})
  const key = ids.join(',')
  useEffect(() => {
    let alive = true
    ids.filter((id) => !info[id]).forEach(async (id) => {
      try {
        const m = await (await fetch(`https://gamma-api.polymarket.com/markets/${id}`)).json()
        const next: MarketInfo = { question: String(m.question ?? id), outcomes: JSON.parse(m.outcomes ?? '[]'), tokens: JSON.parse(m.clobTokenIds ?? '[]') }
        if (alive) setInfo((cur) => ({ ...cur, [id]: next }))
      } catch {
        // no name available: the row shows the market number
      }
    })
    return () => {
      alive = false
    }
  }, [key])
  return info
}

/** The bet record in Polymarket's own shape, newest first. */
function Bets({ bets }: { bets: Bet[] }) {
  const ids = [...new Set(bets.map((b) => b.market_id))]
  const info = useMarketInfo(ids)
  const rows = [...bets].reverse()
  const side = (b: Bet) => {
    const m = info[b.market_id]
    const i = m ? m.tokens.indexOf(b.token_id) : -1
    return i >= 0 ? (m!.outcomes[i] ?? '') : b.outcome === 'Yes' ? 'Up' : b.outcome === 'No' ? 'Down' : b.outcome
  }
  return (
    <>
      <div className="sheet tall">
        <table>
          <thead>
            <tr>
              <th>Activity</th>
              <th>Market</th>
              <th className="num">Value</th>
              <th>Time</th>
              <th>Proof</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={5} className="empty-row">No bets yet</td></tr>
            )}
            {rows.map((b) => (
              <tr key={b.key}>
                <td className={b.activity === 'Loss' ? 'neg' : b.activity === 'Redeem' ? 'pos' : ''}>{b.activity}</td>
                <td className="wrap">
                  <div>{info[b.market_id]?.question ?? `Market ${b.market_id}`}</div>
                  <div className="muted">
                    {side(b)} {b.price > 0 ? `${(b.price * 100).toFixed(1)}¢` : ''} · {b.shares.toFixed(2)} shares
                    {b.activity === 'Buy' && b.fee_usd > 0 ? ` · est. fee $${b.fee_usd.toFixed(4)}` : ''}
                  </div>
                </td>
                <td className="num">{b.value_usd === null ? '–' : money(b.value_usd, true)}</td>
                <td className="nowrap">{time(b.ts)}</td>
                <td className="nowrap">
                  {b.pending ? <span className="muted">waiting for the agent to write it</span> : <a href={b.hashscan} target="_blank" rel="noreferrer">msg {b.seq} ↗</a>}
                  {b.txLinks.map((u, i) => (
                    <a key={u} href={u} target="_blank" rel="noreferrer" className="tx">tx {i + 1} ↗</a>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">Value is dollars in or out, as Polymarket shows it. A taker fee is what Polymarket charges for buying immediately at the market price: shares × a fee rate × price × (1 − price), about 1 cent per $1 on BTC markets and under half a cent on the others. It is estimated here, because Polymarket's History tab does not list it.</p>
    </>
  )
}

/** Every event on the topic, newest first, each with its proof on HashScan. */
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
            <th>Recorded</th>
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
              <td>{r.onchain ? 'Hedera' : r.seq === 0 ? 'Not written yet' : 'Topic'}</td>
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
