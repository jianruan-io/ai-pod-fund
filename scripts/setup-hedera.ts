// One-time operator step: `pnpm setup:hedera` (testnet) or `pnpm setup:hedera:live` (mainnet, costs a cent of HBAR).
// Creates the HCS topic with the account in your env file (.env, or .env.live for --live) and prints its id: paste it into
// HEDERA_TESTNET_TOPIC_ID / HEDERA_MAINNET_TOPIC_ID. The key is used only in this process and never printed.
import { Client, PrivateKey, TopicCreateTransaction } from '@hiero-ledger/sdk'

const live = process.argv.includes('--live')
const NET = live ? 'mainnet' : 'testnet'
const PREFIX = live ? 'HEDERA_MAINNET' : 'HEDERA_TESTNET'
try {
  process.loadEnvFile(live ? '.env.live' : '.env')
} catch {
  // values may come from the shell
}

const accountId = process.env[`${PREFIX}_ACCOUNT_ID`]
const privateKey = process.env[`${PREFIX}_PRIVATE_KEY`]
const existing = process.env[`${PREFIX}_TOPIC_ID`]
if (!accountId || !privateKey) {
  console.error(`Set ${PREFIX}_ACCOUNT_ID and ${PREFIX}_PRIVATE_KEY in ${live ? '.env.live' : '.env'} (copy .env.example).`)
  process.exit(1)
}
if (existing && !process.argv.includes('--force')) {
  console.log(`${PREFIX}_TOPIC_ID is already set (${existing}). Use --force to create a new topic.`)
  console.log(`HashScan: https://hashscan.io/${NET}/topic/${existing}`)
  process.exit(0)
}

const client = live ? Client.forMainnet() : Client.forTestnet()
client.setOperator(accountId, PrivateKey.fromStringECDSA(privateKey))
try {
  const tx = await new TopicCreateTransaction().setTopicMemo(live ? 'ai-pod-fund ledger (live)' : 'ai-pod-fund ledger (paper)').execute(client)
  const topicId = String((await tx.getReceipt(client)).topicId)
  console.log(`Created topic ${topicId}. Put it in ${live ? '.env.live' : '.env'} as ${PREFIX}_TOPIC_ID=${topicId}`)
  console.log(`HashScan: https://hashscan.io/${NET}/topic/${topicId}`)
} catch (err) {
  console.error('setup failed:', (err as Error).message.replaceAll(privateKey, '[redacted]'))
  process.exitCode = 1
} finally {
  client.close()
}
