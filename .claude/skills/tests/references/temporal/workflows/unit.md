# Temporal Workflow Unit Test Procedure

**What:** Tests for deterministic workflow logic — branching, signals, saga rollback, and timers — without running real activities.

**Why:** The workflow is just decision logic. Test it in isolation so failures are easy to pinpoint and timers don't make tests slow.

**How:** Use `TestWorkflowEnvironment.createTimeSkipping()` so timers skip instantly. Give each test a Worker with fake inline activities.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: orchestration logic in `*.workflow.ts` — branching on activity results, signal handling, `sleep`/timer paths, saga compensation.

Subject does not belong:
- Activity implementation logic → use `activities/unit.md`
- Business logic inside an activity's backing service → use `be/unit.md`
- Full workflow + real activity wiring → use `workflows/integration.md`

---

## Step 2 · Create the test file

Place at: `src/__tests__/unit/<domain>-<name>.workflow.test.ts` within the worker lib.

Example: `workflows/factoring/funding.workflow.ts` → `src/__tests__/unit/factoring-funding.workflow.test.ts`

---

## Step 3 · Bootstrap TestWorkflowEnvironment

```ts
import { TestWorkflowEnvironment } from '@temporalio/testing'
import { Worker, Runtime, DefaultLogger } from '@temporalio/worker'
import { ApplicationFailure } from '@temporalio/workflow'

let env: TestWorkflowEnvironment

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger('WARN') })
  env = await TestWorkflowEnvironment.createTimeSkipping()
})

afterAll(async () => {
  await env.teardown()
})
```

---

## Step 4 · Write each it() — mock activities inline

Create a Worker per test with mocked activities. Mock only what this workflow calls; leave everything else out.

```ts
it('marks the invoice as funded when all checks pass', async () => {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: 'test',
    workflowsPath: require.resolve('../../workflows/factoring/funding.workflow'),
    activities: {
      checkEligibility: async () => ({ eligible: true }),
      disburseFunds: async () => ({ transactionId: 'tx-001' }),
      recordFunding: async () => undefined,
    },
  })

  const result = await worker.runUntil(
    env.client.workflow.execute(factoringFundingWorkflow, {
      taskQueue: 'test',
      workflowId: 'wf-test-001',
      args: [{ invoiceId: 'inv-001' }],
    })
  )

  expect(result.status).toBe('funded')
})
```

---

## Step 5 · Test signal handlers

Send signals via the workflow handle inside `worker.runUntil`:

```ts
it('funds the invoice after a manual approval signal is received', async () => {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: 'test',
    workflowsPath: require.resolve('../../workflows/factoring/funding.workflow'),
    activities: {
      checkEligibility: async () => ({ eligible: false, requiresReview: true }),
      disburseFunds: async () => ({ transactionId: 'tx-002' }),
      recordFunding: async () => undefined,
    },
  })

  await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(factoringFundingWorkflow, {
      taskQueue: 'test',
      workflowId: 'wf-test-002',
      args: [{ invoiceId: 'inv-002' }],
    })

    await handle.signal(approvalSignal)
    const result = await handle.result()
    expect(result.status).toBe('funded')
  })
})
```

---

## Step 6 · Test non-retryable failure paths

Use `ApplicationFailure.nonRetryable` in the mocked activity to simulate permanent failure:

```ts
it('returns rejected status when disbursement fails permanently', async () => {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: 'test',
    workflowsPath: require.resolve('../../workflows/factoring/funding.workflow'),
    activities: {
      checkEligibility: async () => ({ eligible: true }),
      disburseFunds: async () => {
        throw ApplicationFailure.nonRetryable('payment failed')
      },
    },
  })

  const result = await worker.runUntil(
    env.client.workflow.execute(factoringFundingWorkflow, {
      taskQueue: 'test',
      workflowId: 'wf-test-003',
      args: [{ invoiceId: 'inv-003' }],
    })
  )

  expect(result.status).toBe('rejected')
})
```

**Run:** `nx run <worker-lib>:test:unit`
