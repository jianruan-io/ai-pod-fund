# Temporal Activity Unit Test Procedure

**What:** Tests for activity functions — do they throw the right errors, send heartbeats, and handle cancellation?

**Why:** Activities sit between your service and Temporal. If error wrapping is wrong, Temporal will retry when it shouldn't (or won't retry when it should). Catch it here, not in prod.

**How:** Call the activity function directly or wrap it in `MockActivityEnvironment`. Fake all service calls with mocks.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: functions exported from `*.activity.ts` — error wrapping into `ApplicationFailure`, cancellation checks via `Context.current()`, heartbeat emission.

Subject does not belong:
- Business logic inside the activity's backing service → use `be/unit.md`

---

## Step 2 · Create the test file

Place at: `src/__tests__/unit/<domain>-<name>.activity.test.ts` within the worker lib.

Example: `activities/factoring/funding.activity.ts` → `src/__tests__/unit/factoring-funding.activity.test.ts`

---

## Step 3 · Set up the environment and mocks

Use `MockActivityEnvironment` when the activity calls `Context.current()` (heartbeating, cancellation). Call the function directly otherwise.

```ts
import { MockActivityEnvironment } from '@temporalio/testing'
import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { makeFactoringActivities } from '../../activities/factoring/funding.activity'
import type { FundingService } from '../../lib/factoring/funding.service'

let env: MockActivityEnvironment
let fundingService: DeepMocked<FundingService>
let activities: ReturnType<typeof makeFactoringActivities>

beforeEach(() => {
  env = new MockActivityEnvironment()
  fundingService = createMock<FundingService>()
  activities = makeFactoringActivities(fundingService)
})

afterEach(() => {
  env.cancel()
})
```

---

## Step 4 · Write each it()

```mermaid
flowchart TD
    A["Arrange — configure mock for this path"] --> B
    B{"Activity calls Context.current()?"}
    B -->|Yes| C["Act — env.run(activities.fn, ...args)"]
    B -->|No| D["Act — activities.fn(...args) directly"]
    C & D --> E{Assert}
    E -->|return value| F["expect the value the caller receives"]
    E -->|side effect| G["expect mock called with correct args"]
    E -->|error| H["rejects.toThrow(ApplicationFailure)"]
```

```ts
it('returns the transaction id when disbursement succeeds', async () => {
  fundingService.disburse.mockResolvedValue({ transactionId: 'tx-001' })

  const result = await env.run(activities.disburseFunds, { invoiceId: 'inv-001' })

  expect(result.transactionId).toBe('tx-001')
})

it('throws non-retryable ApplicationFailure when the service rejects permanently', async () => {
  fundingService.disburse.mockRejectedValue(new Error('insufficient funds'))

  await expect(env.run(activities.disburseFunds, { invoiceId: 'inv-001' }))
    .rejects.toThrow(ApplicationFailure)
})

it('emits a heartbeat on each processed chunk', async () => {
  const heartbeatSpy = vi.spyOn(env, 'heartbeat')
  fundingService.processChunks.mockResolvedValue(undefined)

  await env.run(activities.processInBatches, { invoiceId: 'inv-001' })

  expect(heartbeatSpy).toHaveBeenCalled()
})
```

**Run:** `nx run <worker-lib>:test:unit`
