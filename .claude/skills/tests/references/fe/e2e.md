# FE E2E Test Procedure

**What:** Write one Playwright test per user journey.

**Why:** End-to-end tests catch failures in routing, UI interaction, and server wiring that unit and integration tests don't reach.

**How:** List user steps from the spec, automate what you can, pause for human input where needed (OTP, wallet approval), seed test data, and check the final state.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: the happy-path user journey for a frontend feature. One journey = one test.

```
Business submits an invoice for funding   →  one test
Investor deposits USDC into a pool        →  one test
HQ approves a submitted invoice           →  one test
```

Subject does not belong:
- Edge cases and error states → unit or integration tests
- Flows that move real money or make irreversible on-chain writes → excluded entirely

---

## Step 2 · Create the test file

Place at: `apps/[app]/e2e/src/[journey].test.ts`

Name mirrors the journey: `submit-invoice.test.ts`

---

## Step 3 · List the steps in order

From the spec, extract the ordered list of user actions. For each action, decide automated or gate:

```
navigate to /invoices          →  automated
fill invoice amount            →  automated
enter OTP                      →  gate (human enters OTP sent to email)
confirm invoice submitted      →  automated
```

---

## Step 4 · Write automated steps

```ts
await page.goto('/')
await page.getByTestId('email-input').fill('engineer+test@orbbit.co')
await page.getByTestId('send-otp-button').click()
await expect(page.getByTestId('dashboard')).toBeVisible()
```

After each automated action, assert something visible before moving on.

---

## Step 5 · Write human gate steps

```ts
console.log('ACTION REQUIRED: Enter the OTP sent to engineer+test@orbbit.co')
await page.pause()
// assert the gate completed before continuing
await expect(page.getByTestId('dashboard')).toBeVisible()
```

Every human gate: print `ACTION REQUIRED: <what to do in which UI>` → `page.pause()` → assert gate completed.

---

## Step 6 · Seed test data

Before the journey begins, create any records the journey depends on. Seed directly against the local Supabase instance — never assume the DB is pre-populated.

```ts
test.beforeAll(async () => {
  // insert the invoice, pool, or user record the journey acts on
})
```

If the journey creates its own data (e.g. submitting a new invoice), no seed is needed — the test creates it inline.

---

## Step 7 · Write the final assertion

Assert the journey's end state — the one thing that confirms the user completed the action:

```ts
await expect(page.getByTestId('invoice-status')).toHaveText('Funded')
```

---

## Step 8 · Wrap in a test() block

```ts
import { test, expect } from '@playwright/test'

test('business submits invoice for funding', async ({ page }) => {
  // all steps inline
})
```

Name what the user does — no "should".

**Run:** `pnpm nx e2e [app]-e2e --skipInstall --headed --grep "[test description]"` — always headed (human gates require a visible browser); always scoped with `--grep` to this sprint's tests only, never the full suite

**When to run:** Before every production deployment — not on every PR.

---

## Hard Rules

**`data-testid` selectors only**
Never use text, CSS class, or role selectors. A missing `data-testid` attribute is a bug in the component, not the test.

**No `page.waitForTimeout`**
Wait for an element to appear instead. Timeouts hide flakiness.

**Always run against `localhost`**
Never target staging or production. Human gates on live environments are not reversible.

**One test per journey**
Each test file covers exactly one happy-path journey. No shared state between tests.

---

## Exit Condition

The test runs `--headed`, reaches the final assertion without manual re-runs, and passes.
