# BE Unit Test Procedure

**What:** Write unit tests for backend service, util, and adapter logic.

**Why:** One test per decision path makes failures easy to pinpoint — no database or server needed.

**How:** Pick a `.service.ts`, `.util.ts`, or `.adapter.ts` file, mock its dependencies, and write one `it()` per code path.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: `.service.ts` · `.util.ts` · `.adapter.ts` (only when it contains translation logic — not pass-through).

Subject does not belong:
- `.repository.ts` · `.controller.ts` · `.dto.ts` · `.module.ts` · `.error.ts` → no unit test needed (repositories are covered by API integration tests; the rest have no logic to isolate)

---

## Step 2 · Create the test file

Place at: `src/__tests__/unit/<subject>.test.ts` within the lib.

Example: `invoice.service.ts` → `src/__tests__/unit/invoice.service.test.ts`

---

## Step 3 · Write module-level mocks (if needed)

For module-level static deps that cannot be injected, place at the top of the file before all `describe` blocks:

```ts
vi.mock('@libs/backend/infra/id-generator', () => ({
  generateEntityId: vi.fn().mockReturnValue('inv-generated-001'),
}))
```

---

## Step 4 · Write the test data builder

Inline in the test file, after module-level mocks and before the class describe:

```ts
function buildInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return { id: 'inv-001', status: 'draft', amount: '10000000', currency: 'USD', ...overrides }
}
```

Move to `__tests__/__fixtures__/xxx.fixture.ts` and export via `__tests__/__fixtures__/index.ts` only when two or more test files in the same lib share the builder.

---

## Step 5 · Write the class describe and beforeEach

```ts
import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { InvoiceService } from '../../src/lib/invoice/invoice.service'
import { InvoiceRepository } from '../../src/lib/invoice/invoice.repository'

describe('InvoiceService', () => {
  let repo: DeepMocked<InvoiceRepository>
  let service: InvoiceService

  beforeEach(() => {
    repo = createMock<InvoiceRepository>()
    service = new InvoiceService(repo)
  })

  // method describes go here
})
```

Rules:
- One `describe('ClassName')` per class
- `beforeEach` recreates per test; `clearMocks: true` clears call history, not `mockResolvedValue` implementations
- `createMock<T>()` only — never `vi.fn()`

---

## Step 6 · Nest one describe per class method

```ts
describe('submit', () => {
  // one it() per decision path
})
```

---

## Step 7 · Write each it()

Name what happens — no "should". Each `it()` maps to one test from the approved Test Plan.

Inside each `it()`, follow Arrange → Act → Assert. Arrange only what controls this path using `buildXxx` with one override; Act is one call only.

Assertion rules:
- Exception: `rejects.toThrow(ErrorClass)` — not the message; no other asserts
- Return value: `expect(result.field).toBe(...)` — assert the caller-visible field, not the mock's return
- State change: `expect(subject.property).toBe(...)` — assert the changed field on the subject after the call
- Interaction: `expect(repo.x).toHaveBeenCalledWith(...)` — always valid; `.toHaveBeenCalledTimes(N)` only when the plan requires an exact count
- Multiple observable outcomes on one path → assert all in the same `it()`

```ts
it('throws when the invoice is already funded', async () => {
  repo.findById.mockResolvedValue(buildInvoice({ status: 'funded' }))
  await expect(service.submit('inv-001')).rejects.toThrow(InvalidStateError)
})

it('marks the invoice as pending and saves it', async () => {
  repo.findById.mockResolvedValue(buildInvoice({ status: 'draft' }))
  repo.save.mockResolvedValue(buildInvoice({ status: 'pending' }))
  const result = await service.submit('inv-001')
  expect(result.status).toBe('pending')
  expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending' }))
})
```

**Run:** `nx run <lib>:test:unit`

---

## Full example — minimum viable unit test file

```ts
// src/__tests__/unit/invoice.service.test.ts

import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { InvoiceService } from '../../lib/invoice/invoice.service'
import { InvoiceRepository } from '../../lib/invoice/invoice.repository'
import { InvalidStateError } from '../../lib/invoice/invoice.error'
import type { Invoice } from '../../lib/invoice/invoice.interface'

vi.mock('@libs/backend/infra/id-generator', () => ({
  generateEntityId: vi.fn().mockReturnValue('inv-generated-001'),
}))

// ── fixtures ──────────────────────────────────────────────────────────────────

function buildInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-001',
    status: 'draft',
    amount: '10000000',
    currency: 'USD',
    ...overrides,
  }
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe('InvoiceService', () => {
  let repo: DeepMocked<InvoiceRepository>
  let service: InvoiceService

  beforeEach(() => {
    repo = createMock<InvoiceRepository>()
    service = new InvoiceService(repo)
  })

  describe('submit', () => {
    it('throws when the invoice is already funded', async () => {
      repo.findById.mockResolvedValue(buildInvoice({ status: 'funded' }))

      await expect(service.submit('inv-001')).rejects.toThrow(InvalidStateError)
    })

    it('marks the invoice as pending and saves it', async () => {
      repo.findById.mockResolvedValue(buildInvoice({ status: 'draft' }))
      repo.save.mockResolvedValue(buildInvoice({ status: 'pending' }))

      const result = await service.submit('inv-001')

      expect(result.status).toBe('pending')
    })
  })
})
```
