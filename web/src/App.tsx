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
  ['thesis', 'Pod A thesis'],
  ['bets', 'Bets'],
  ['agents', 'Agents'],
] as const

function money(v: number, signed = false): string {
  const digits = Math.abs(v) > 0 && Math.abs(v) < 1 ? 4 : 2
  const body = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const sign = v < 0 ? '−' : signed && v > 0 ? '+' : ''
  return `${sign}${body}`
}
const tone = (v: number) => (v > 0.00005 ? 'pos' : v < -0.00005 ? 'neg' : '')
const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`
// Every time on the page is Eastern Time, the zone Polymarket names its markets in (and the deadline is set in), whatever the viewer's clock says.
const ET = 'America/New_York'
const time = (iso: string) => `${new Date(iso).toLocaleString('en-US', { timeZone: ET, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })} ET`
const timeShort = (iso: string) => `${new Date(iso).toLocaleString('en-US', { timeZone: ET, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET`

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
  if (!v.ok) {
    // Repeated entries (the same counter written twice by two overlapping runs) lose and change nothing: the replay already ignores them.
    // Only a missing message or a link that does not match is a real break, so only that is shown.
    const real = v.issues.filter((i) => i.kind !== 'duplicate')
    if (real.length === 0) return null
    return <span className="neg" title={real.map((i) => i.detail).join('\n')}>Record broken ({real.length})</span>
  }
  if (v.checked === 0) return <span title="No message carries chain fields">Unchained ({v.legacy})</span>
  return null
}

function Books({ view }: { view: BooksView }) {
  return (
    <>

      <section id="pnl">
        <Head title="P&L" note={view.mode === 'live' ? `USD · marked to market · measured against the real wallet balances at ${time(LIVE_START.at)}` : 'USD · marked to market'} />
        <Statement view={view} />
      </section>

      <section id="thesis">
        <Head title="Pod A thesis" note="Polymarket · Sherlock · real money" />
        <ul className="thesis">
          <li><b>Market:</b> Polymarket 15-minute Up/Down on Bitcoin, Ethereum, Solana and XRP. Will the price end the window higher than it started?</li>
          <li><b>Rule:</b> looked at twice a window (about 10 and 6 minutes left), buy $1 of a favorite (at most two bets per window, different coins) priced 70 to 90¢, only if Sherlock's chance of winning is at least 3 points above the price. If the first look finds nothing, the second look may place one fallback bet (price 60 to 90¢, chance at least the price) so no window is left empty.</li>
          <li><b>Prices:</b> from Chainlink, the same source Polymarket settles on.</li>
          <li><b>Limits:</b> $1 per bet, at most 3 open, a $5 wallet reserve never spent.</li>
          <li><b>Why late favorites:</b> in a one-week replay of 3,360 real markets, direction was right 63% with 13 minutes left and 86% with 5, and looking twice a window gave about 3.7 qualifying bets an hour at 91% wins, and favorites priced 80 to 90¢ with 3 to 5 minutes left won about 98% and those at 70 to 80¢ about 83%. Cheaper or earlier bets lost far more often.</li>
          <li><b>Fallback bets:</b> in the replay about 58% of windows had a bet with a real edge; the fallback lifts that to about 70% (78% of its bets won, about +12¢ per bet, replay prices can be stale). The other 30% of windows have no side worth buying, so he skips them.</li>
          <li><b>Expectation:</b> small average profit per bet, with an occasional full-dollar loss. Not guaranteed; it is tested against live results after about 30 bets.</li>
        </ul>
      </section>

      <section id="podb">
        <Head title="Pod B: liquidity" note="SaucerSwap USDC/HBAR pool · Mike · Hedera mainnet · real money" />
        <PodB view={view} />
      </section>

      <section id="bets">
        <Head title="Bets" note="Same lines as Polymarket's History tab: Buy, then Redeem (won) or Loss. Each links to its proof on HashScan." action={<button className="btn" onClick={() => downloadCsv(view)}>All records (CSV)</button>} />
        <Bets bets={view.bets} />
      </section>


      <section id="agents">
        <Head title="Agents" note="Three Claude agents on Buzz, set up like a multi-manager hedge fund" />
        <Agents view={view} />
      </section>

      <footer className="foot">Rebuilt from the Hedera topic with the same replay code the fund runs. As of {time(view.asOf)}.</footer>
    </>
  )
}

const AGENTS = [
  { id: 'tywin', name: 'Tywin', role: 'CIO', type: 'ENTJ', line: 'Decisive. Sets how much money each pod gets and halts a pod when its P&L does not look good. He never trades.', tools: 'Reads each pod\'s scorecard, then changes its allocation or halts it.' },
  { id: 'sherlock', name: 'Sherlock', role: 'Pod A · Polymarket', type: 'INTP', line: 'Analytical. Works out the odds himself and skips when he cannot show an edge.', tools: 'Reads Polymarket\'s order book and the real Chainlink price, then places a bet.' },
  { id: 'mike', name: 'Mike', role: 'Pod B · SaucerSwap', type: 'ISTJ', line: 'Disciplined and by the book. Sticks to a plan and does not churn.', tools: 'Reads the live USDC/HBAR pool, then adds or removes liquidity on Hedera.' },
]

function Agents({ view }: { view: BooksView }) {
  const a = view.pods.pod_a, b = view.pods.pod_b
  const won = view.bets.filter((x) => x.activity === 'Redeem').length
  const lost = view.bets.filter((x) => x.activity === 'Loss').length
  const buys = view.bets.filter((x) => x.activity === 'Buy').length
  const lpActions = view.blotter.filter((r) => r.pod === 'pod_b' && r.type === 'fill').length
  const evidence: Record<string, Array<[string, React.ReactNode]>> = {
    tywin: [
      ['Fund NAV', money(view.fund.equity_usd)],
      ['Pod A status', a.status],
      ['Pod B status', b.status],
      ['Guardrail', 'halts a pod at a 20% drop'],
    ],
    sherlock: [
      ['Bets placed', `${buys} (${won} won, ${lost} lost)`],
      ['Net P&L, live', <span className={tone(view.bridge.pod_a.net_usd)}>{money(view.bridge.pod_a.net_usd, true)}</span>],
      ['Rule', 'buys only when his chance beats the price by 3 points'],
      ['Prices from', 'Chainlink, the source Polymarket settles on'],
    ],
    mike: [
      ['Liquidity actions', String(lpActions)],
      ['Net P&L, live', <span className={tone(view.bridge.pod_b.net_usd)}>{money(view.bridge.pod_b.net_usd, true)}</span>],
      ['Rule', 'small, once, no churning'],
      ['Chain', 'Hedera mainnet, SaucerSwap'],
    ],
  }
  return (
    <>
      <ol className="loop">
        <li><b>1. Read</b> live prices and order books</li>
        <li><b>2. Work out</b> the chance each side wins</li>
        <li><b>3. Buy</b> only if that chance beats the price</li>
        <li><b>4. Write</b> the decision to Hedera</li>
        <li><b>5. Learn</b> from every finished bet</li>
      </ol>
      <div className="agents">
        {AGENTS.map((g) => (
          <div className="agent-card" key={g.id}>
            <div className="agent-frame"><img className={`agent-img ${g.id}`} src={`/agents/${g.id}.webp`} alt={g.name} /></div>
            <div className="agent-name">{g.name} <span className="agent-type">{g.type}</span></div>
            <div className="agent-role">{g.role}</div>
            <p>{g.line}</p>
            <p className="agent-tools"><b>Tools:</b> {g.tools}</p>
            <dl className="agent-evidence">
              {(evidence[g.id] ?? []).map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
            </dl>
            <div className="agent-meta">Harness: Claude · Model: default</div>
          </div>
        ))}
      </div>
      <p className="muted">Numbers above come straight from the Hedera record and update with it. They are real money, so a loss shows as a loss. Portraits are film and TV stills used as avatars.</p>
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
  const cols: Scope[] = ['pod_a', 'pod_b']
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
    { group: 'Risk and activity' },
    { label: 'Max drawdown', cell: (k) => `${sc(k).max_drawdown_pct.toFixed(2)}%` },
    { label: 'Current drawdown', cell: (k) => `${sc(k).current_drawdown_pct.toFixed(2)}%` },
    { label: 'Trades', cell: (k) => String(sc(k).trades) },
    { label: 'Win rate', cell: (k) => (sc(k).win_rate === null ? 'n/a' : `${(sc(k).win_rate! * 100).toFixed(0)}%`) },
    { label: 'Status', cell: (k) => sc(k).status },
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
              <tr key={i} className="grp"><td colSpan={cols.length + 1}>{r.group}</td></tr>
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

const COIN_FILE: Record<string, string> = { Bitcoin: 'btc.webp', Ethereum: 'eth.webp', Solana: 'sol.webp', XRP: 'xrp.svg' }
function CoinIcon({ question }: { question: string }) {
  const name = Object.keys(COIN_FILE).find((c) => question.startsWith(c))
  return name ? <img className={`coin ${name === 'XRP' ? 'xrp' : ''}`} src={`/coins/${COIN_FILE[name]}`} alt={name} title={name} /> : <span className="coin" />
}

function ActivityIcon({ kind }: { kind: Bet['activity'] }) {
  const style = kind === 'Redeem' ? { background: '#16a34a' } : kind === 'Loss' ? { background: '#dc2626' } : { background: '#9ca3af' }
  return <span className="act" style={style}>{kind === 'Redeem' ? '✓' : kind === 'Loss' ? '✕' : '+'}</span>
}

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`
}

/** The bet record laid out like Polymarket's History tab, newest first. */
/** Pod B's real actions on Hedera: every pool add or remove and its cost, straight from the topic. */
function PodB({ view }: { view: BooksView }) {
  const rows = view.blotter.filter((r) => r.pod === 'pod_b' && (r.type === 'fill' || r.type === 'cost')).slice().sort((a, b) => a.seq - b.seq)
  const b = view.pods.pod_b
  return (
    <>
      <ul className="thesis">
        <li><b>What Mike does:</b> puts a small amount into SaucerSwap's USDC/HBAR pool and earns a share of the swap fees. He decides, the fund checks the limits, and the result is written to Hedera.</li>
        <li><b>Limits:</b> $1 per add, a $5 wallet reserve never spent, and the position is closed before the deadline. At this size the fees will not beat the network fees, so this pod is here to prove a real on-chain decision and action, not to profit.</li>
        <li><b>Now:</b> NAV {money(b.equity_usd)} against {money(b.allocation_usd)} at the start ({money(view.bridge.pod_b.net_usd, true)} net, almost all network fees).</li>
      </ul>
      <div className="sheet">
        <table className="bets">
          <thead>
            <tr><th>Action</th><th>Moved</th><th className="num">USD</th><th>Time</th><th>Proof</th></tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={5} className="empty-row">No liquidity action yet</td></tr>}
            {rows.map((r) => (
              <tr key={`${r.seq}-${r.label}`}>
                <td className="wrap">{r.type === 'cost' ? 'Network fee (gas)' : r.label}</td>
                <td className="wrap">{r.legs.length ? r.legs.join(', ') : r.native}</td>
                <td className={`num ${r.type === 'cost' ? 'neg' : ''}`}>{r.usd === null ? '–' : money(r.type === 'cost' ? -Math.abs(r.usd) : r.usd, r.type === 'cost')}</td>
                <td className="nowrap muted" title={`${time(r.ts)} · ${ago(r.ts)}`}>{timeShort(r.ts)}</td>
                <td className="nowrap">
                  <a href={r.hashscan} target="_blank" rel="noreferrer">Hedera ↗</a>
                  {r.txLinks.map((u, i) => <a key={u} href={u} target="_blank" rel="noreferrer" className="tx">Tx {i + 1} ↗</a>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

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
        <table className="bets">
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
            {rows.map((b) => {
              const sd = side(b)
              const cents = b.activity === 'Redeem' ? '100¢' : b.price > 0 ? `${(b.price * 100).toFixed(1).replace(/\.0$/, '')}¢` : ''
              return (
                <tr key={b.key}>
                  <td className="nowrap"><span className="poly-act"><ActivityIcon kind={b.activity} />{b.activity}</span></td>
                  <td className="wrap">
                    <span className="mkt">
                      <CoinIcon question={info[b.market_id]?.question ?? ''} />
                      <span>{info[b.market_id]?.question ?? `Market ${b.market_id}`}</span>
                      <span className="chip">{sd === 'Up' ? '▲' : '▼'} {sd} {cents}</span>
                      {b.activity !== 'Redeem' && <span className="shares">{b.shares.toFixed(1)} shares</span>}
                    </span>
                  </td>
                  <td className={`num ${b.activity === 'Redeem' ? 'pos' : b.activity === 'Loss' ? 'neg' : ''}`}>{b.activity === 'Loss' || b.value_usd === null ? '–' : money(b.value_usd, true)}</td>
                  <td className="nowrap muted" title={`${time(b.ts)} · ${ago(b.ts)}`}>{timeShort(b.ts)}</td>
                  <td className="nowrap">
                    {b.pending ? <span title="Polymarket has settled it; the agent has not written it to Hedera yet">…</span> : <a href={b.hashscan} target="_blank" rel="noreferrer" title={`Hedera message ${b.seq}`}>Hedera ↗</a>}
                    {b.polygon.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer" className="tx" title="The trade on Polygon">Polygon ↗</a>)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="muted">Same lines as Polymarket's History tab. Buy shows dollars spent (Polymarket's fee is inside it), Redeem shows dollars paid back, Loss pays nothing. Proof links open the record on Hedera (our books) and, for buys, the trade on Polygon (Polymarket's chain).</p>
    </>
  )
}

