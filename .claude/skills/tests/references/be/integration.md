# BE Integration Test Procedure

**What:** Write tests that send real HTTP requests through a NestJS app against a real database.

**Why:** Integration tests catch wiring problems — wrong dependencies, missing guards, bad queries — that unit tests miss.

**How:** Start a NestJS test module, mock only external services, hit routes with Supertest, check the response and database state, and clean up after each test.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: `.controller.ts` — the full HTTP pipeline.

Subject does not belong:
- Pure service logic with no HTTP layer → use `unit.md`
- Frontend flows → use `fe/e2e.md`

---

## Step 2 · Create the test file

Place at: `__tests__/integration/<module>/<name>.test.ts` within the app or lib.

Example: `__tests__/integration/invoices/invoices.test.ts`

---

## Step 2.5 · Confirm test helpers exist

Two shared helpers live in `__tests__/helpers/` at the app or lib root. Create them if absent.

**`helpers/db.ts`** — a Kysely instance pointed at the local Postgres test DB (the same DB config used by the app, resolved from `process.env`):

```ts
import { createKyselyDb } from '@libs/backend/infra/db'
export const db = createKyselyDb()
```

**`helpers/auth.ts`** — returns a signed JWT accepted by the app's auth guard for a given user id (Stytch test token or a local JWT depending on the guard implementation):

```ts
export function testToken(userId: string): string {
  // sign with the same secret the AuthGuard validates
  return signTestJwt({ sub: userId })
}
```

These helpers are import-only — they set up nothing at runtime. The NestJS module bootstrapped in Step 3 provides the HTTP server; these provide direct DB access and auth tokens.

---

## Step 3 · Bootstrap the NestJS module

```ts
import { Test, TestingModule } from '@nestjs/testing'
import * as request from 'supertest'
import { INestApplication } from '@nestjs/common'
import { InvoicesModule } from '../../../src/modules/invoices/invoices.module'
import { db } from '../../helpers/db'

let app: INestApplication

beforeAll(async () => {
  const module: TestingModule = await Test.createTestingModule({
    imports: [InvoicesModule],
  })
    .overrideProvider(ExternalSdkClient)
    .useValue(mockExternalSdkClient)
    .compile()

  app = module.createNestApplication()
  await app.init()
})

afterAll(async () => {
  await app.close()
})
```

---

## Step 4 · Mock external providers

Mock external SDKs at their provider boundary — not inside services.

```ts
const mockExternalSdkClient = {
  someMethod: vi.fn().mockResolvedValue({ ... }),
}
```

Providers to mock: Stytch, Plaid, Moov, CDP, Persona, Middesk.

Never mock the database — tests hit the real Postgres test DB.

---

## Step 5 · Wrap in describe blocks

Outer describe is the resource path; inner describe is the HTTP method + sub-path. This reflects the API surface, not the class.

```ts
describe('/invoices', () => {
  describe('POST /', () => {
    // it() blocks for POST /invoices
  })

  describe('GET /:id', () => {
    // it() blocks for GET /invoices/:id
  })
})
```

---

## Step 6 · Write each it()

One `it()` per Action Item verify clause. Each test is fully self-contained. Pattern: Seed → Act → Assert response → Assert DB state → Teardown.

```ts
it('creates an invoice and returns 201', async () => {
  // Seed
  const business = await db.insertInto('businesses').values({ ... }).returningAll().executeTakeFirstOrThrow()

  // Act
  const res = await request(app.getHttpServer())
    .post('/invoices')
    .set('Authorization', `Bearer ${testToken(business.id)}`)
    .send({ amount: 10000, due_date: '2026-06-01' })

  // Assert response
  expect(res.status).toBe(201)
  expect(res.body.id).toBeDefined()

  // Assert DB state
  const invoice = await db.selectFrom('invoices').where('id', '=', res.body.id).selectAll().executeTakeFirst()
  expect(invoice).toBeDefined()
  expect(invoice!.amount).toBe(10000)

  // Teardown
  await db.deleteFrom('invoices').where('id', '=', res.body.id).execute()
  await db.deleteFrom('businesses').where('id', '=', business.id).execute()
})
```

Never share state between `it()` blocks — each test seeds and tears down its own data.

**Run:** `nx run <app-or-lib>:test:integration`

---

## Full example — minimum viable integration test file

```ts
// __tests__/integration/invoices/invoices.test.ts

import { Test, TestingModule } from '@nestjs/testing'
import * as request from 'supertest'
import { INestApplication } from '@nestjs/common'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { InvoicesModule } from '../../../src/modules/invoices/invoices.module'
import { StytchClient } from '../../../src/modules/auth/stytch.client'
import { db } from '../../helpers/db'
import { testToken } from '../../helpers/auth'

// ── external provider mocks ───────────────────────────────────────────────────

const mockStytchClient = {
  sessions: {
    authenticate: vi.fn().mockResolvedValue({ user_id: 'user-test-001' }),
  },
}

// ── app bootstrap ─────────────────────────────────────────────────────────────

let app: INestApplication

beforeAll(async () => {
  const module: TestingModule = await Test.createTestingModule({
    imports: [InvoicesModule],
  })
    .overrideProvider(StytchClient)
    .useValue(mockStytchClient)
    .compile()

  app = module.createNestApplication()
  await app.init()
})

afterAll(async () => {
  await app.close()
})

// ── tests ─────────────────────────────────────────────────────────────────────

describe('/invoices', () => {
  describe('POST /', () => {
    it('creates an invoice and returns 201', async () => {
      // Seed
      const business = await db
        .insertInto('businesses')
        .values({ id: 'biz-test-001', name: 'Acme', status: 'active' })
        .returningAll()
        .executeTakeFirstOrThrow()

      // Act
      const res = await request(app.getHttpServer())
        .post('/invoices')
        .set('Authorization', `Bearer ${testToken(business.id)}`)
        .send({ amount: 10000, due_date: '2026-06-01' })

      // Assert response
      expect(res.status).toBe(201)
      expect(res.body.id).toBeDefined()

      // Assert DB state
      const invoice = await db
        .selectFrom('invoices')
        .where('id', '=', res.body.id)
        .selectAll()
        .executeTakeFirst()
      expect(invoice).toBeDefined()
      expect(invoice!.amount).toBe(10000)

      // Teardown
      await db.deleteFrom('invoices').where('id', '=', res.body.id).execute()
      await db.deleteFrom('businesses').where('id', '=', business.id).execute()
    })
  })
})
