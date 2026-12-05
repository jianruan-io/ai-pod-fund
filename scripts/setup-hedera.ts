// One-time operator step (needs the 1Password CLI signed in): `pnpm setup:hedera` (testnet) or `pnpm setup:hedera -- --live` (mainnet, costs a cent of HBAR).
// Creates the HCS topic with the account in 1Password and stores its id back in the same item.
// Secrets go from 1Password into this process only. Nothing secret is printed or written to disk.
import { execFileSync } from 'node:child_process'
import { Client, PrivateKey, TopicCreateTransaction } from '@hiero-ledger/sdk'

const live = process.argv.includes('--live')
const ITEM = live ? 'Hedera Live' : 'Hedera Test'
const NET = live ? 'mainnet' : 'testnet'
const VAULT = 'ETHGlobal'
const op = (...args: string[]) => execFileSync('op', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

let existing = ''
try {
  existing = op('read', `op://${VAULT}/${ITEM}/TOPIC_ID`)
} catch {
  // no TOPIC_ID field yet
}
if (existing && !process.argv.includes('--force')) {
  console.log(`TOPIC_ID already in 1Password (${existing}). Use --force to create a new topic.`)
  console.log(`HashScan: https://hashscan.io/${NET}/topic/${existing}`)
  process.exit(0)
}

const accountId = op('read', `op://${VAULT}/${ITEM}/ACCOUNT_ID`)
const privateKey = op('read', `op://${VAULT}/${ITEM}/HEX_ENCODED_PRIVATE_KEY`)

const client = live ? Client.forMainnet() : Client.forTestnet()
client.setOperator(accountId, PrivateKey.fromStringECDSA(privateKey))
try {
  const tx = await new TopicCreateTransaction().setTopicMemo(live ? 'ai-pod-fund ledger (live)' : 'ai-pod-fund ledger (paper)').execute(client)
  const topicId = String((await tx.getReceipt(client)).topicId)
  op('item', 'edit', ITEM, '--vault', VAULT, `TOPIC_ID[text]=${topicId}`)
  console.log(`Created topic ${topicId} and saved it to 1Password (${VAULT}/${ITEM}/TOPIC_ID)`)
  console.log(`HashScan: https://hashscan.io/${NET}/topic/${topicId}`)
} catch (err) {
  console.error('setup failed:', (err as Error).message.replaceAll(privateKey, '[redacted]'))
  process.exitCode = 1
} finally {
  client.close()
}
