# Temporal Workflow Integration Test Procedure

**What:** Tests for the whole workflow running with real activities, real task queues, and a real local Temporal server.

**Why:** Unit tests fake the activities — so they can't catch wiring bugs, bad retry configs, or timer issues. This does.

**How:** Start a local Temporal server with `TestWorkflowEnvironment.createLocal()`. Use real activity code but mock external APIs (Plaid, Moov, etc.) and a real DB.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: full workflow + activity wiring — scheduling, retry policies, real timers, and end-to-end data flow through the worker.

Subject does not belong:
- Orchestration logic (branching, signals, saga paths) in isolation → use `workflows/unit.md`
- Activity-level error translation or cancellation behavior → use `activities/unit.md`

---

## Step 2 · Create the test file

Place at: `src/__tests__/integration/<domain>-<name>.workflow.test.ts` within the worker lib.

Example: `workflows/factoring/funding.workflow.ts` → `src/__tests__/integration/factoring-funding.workflow.test.ts`

---

## Step 3 · Bootstrap TestWorkflowEnvironment

```ts
import { TestWorkflowEnvironment } from '@temporalio/testing'
import { Worker, Runtime, DefaultLogger } from '@temporalio/worker'

let env: TestWorkflowEnvironment

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger('WARN') })
  env = await TestWorkflowEnvironment.createLocal()
})

afterAll(async () => {
  await env.teardown()
})
```

---

## Step 4 · Wire real activities with mocked external services

Register the real activity implementations. Mock external services (Plaid, Moov, CDP, etc.) at the service boundary — not inside activities.

```ts
it('funds the invoice end-to-end', async () => {
  const moovClient = createMock<MoovClient>()
  moovClient.disburse.mockResolvedValue({ transactionId: 'tx-001' })

  const activities = makeFactoringActivities(
    new FactoringService(realDb),
    new FundingService(moovClient),
  )

  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: 'test',
    workflowsPath: require.resolve('../../workflows/factoring/funding.workflow'),
    activities,
  })

  const result = await worker.runUntil(
    env.client.workflow.execute(factoringFundingWorkflow, {
      taskQueue: 'test',
      workflowId: 'wf-int-001',
      args: [{ invoiceId: 'inv-001' }],
    })
  )

  expect(result.status).toBe('funded')

  const invoice = await realDb
    .selectFrom('invoices')
    .where('id', '=', 'inv-001')
    .selectAll()
    .executeTakeFirstOrThrow()
  expect(invoice.status).toBe('funded')
})
```

---

## Step 5 · Seed and tear down DB state

Each test seeds its own data and tears it down. Never share state between tests.

```ts
beforeEach(async () => {
  await realDb.insertInto('invoices').values({ id: 'inv-001', status: 'pending', ... }).execute()
})

afterEach(async () => {
  await realDb.deleteFrom('invoices').where('id', '=', 'inv-001').execute()
})
```

**Run:** `nx run <worker-lib>:test:integration`
