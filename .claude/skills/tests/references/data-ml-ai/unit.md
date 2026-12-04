# Data / ML / AI Unit Test Procedure

**What:** Write unit tests for Python analyzer, service, and mapper functions.

**Why:** One test per decision keeps failures isolated — no database or external call needed.

**How:** Pick the right subject file, mock its dependencies with `MagicMock`, and write one test function per code path.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: `*_analyzer.py` · `*_service.py` · `*_util.py` · `*_mapper.py` · `models.py` (validation methods only — not Pydantic field declarations).

Subject does not belong:
- `database.py` → use `integration.md`
- `main.py` · `config.py` → no test needed

---

## Step 2 · Create the test file

Place at: `tests/unit/test_<subject>.py` within the service.

Example: `cashflow_analysis/analyzer.py` → `tests/unit/test_analyzer.py`

---

## Step 3 · Write the test data builder

Inline in the test file, before the test class:

```python
def build_invoice(**overrides) -> Invoice:
    defaults = dict(id="inv-001", status=InvoiceStatus.DRAFT, amount=10_000_000)
    return Invoice(**(defaults | overrides))
```

Move to `tests/fixtures/<domain>.py` and export from `tests/fixtures/__init__.py` only when two or more test files share the builder.

---

## Step 4 · Write the class and setup_method

```python
from unittest.mock import MagicMock
import pytest
from src.cashflow_analysis.analyzer import CashflowAnalyzer
from src.cashflow_analysis.models import Invoice, InvoiceStatus
from src.cashflow_analysis.errors import InvalidStateError


class TestCashflowAnalyzer:
    def setup_method(self):
        self.repo = MagicMock()
        self.analyzer = CashflowAnalyzer(repo=self.repo)
```

Rules:
- One class per subject
- `setup_method` recreates mocks per test — side effects from one test must not leak into the next
- `MagicMock` for sync deps, `AsyncMock` for coroutine deps — never hand-write side effects

---

## Step 5 · Write each test function

Name encodes the scenario: `test_<method>_<condition>`. No "should".

```
invoice is already funded  →  test_submit_raises_when_invoice_already_funded
invoice is draft           →  test_submit_marks_invoice_pending_and_returns_it
```

Inside each test function, follow Arrange → Act → Assert.

Assertion rules:
- Exception: `pytest.raises(ErrorClass)` — not the message; no other asserts
- Return value: `assert result.field == ...` — assert the caller-visible field, not the mock's return
- State change: `assert subject.property == ...` — assert the changed field on the subject after the call
- Interaction: `mock.method.assert_called_once_with(...)` — only assert call counts when the spec requires exactly N
- Multiple observable outcomes on one path → assert all in the same test function

```python
def test_submit_raises_when_invoice_already_funded(self):
    self.repo.find_by_id.return_value = build_invoice(status=InvoiceStatus.FUNDED)
    with pytest.raises(InvalidStateError):
        self.analyzer.submit("inv-001")

def test_submit_marks_invoice_pending_and_returns_it(self):
    self.repo.find_by_id.return_value = build_invoice(status=InvoiceStatus.DRAFT)
    self.repo.save.return_value = build_invoice(status=InvoiceStatus.PENDING)
    result = self.analyzer.submit("inv-001")
    assert result.status == InvoiceStatus.PENDING
```

---

## Step 6 · Handle module-level patches

For module-level static deps that cannot be injected:

```python
@patch("src.cashflow_analysis.analyzer.some_external_call")
def test_something(self, mock_call):
    mock_call.return_value = ...
```

**Async deps:** Use `AsyncMock` for coroutine dependencies — no `asyncio_mode` config needed for unit tests.

**Run:** `uv run pytest tests/unit/`

---

## Full example — minimum viable unit test file

```python
# tests/unit/test_analyzer.py

from unittest.mock import MagicMock
import pytest
from src.cashflow_analysis.analyzer import CashflowAnalyzer
from src.cashflow_analysis.models import Invoice, InvoiceStatus
from src.cashflow_analysis.errors import InvalidStateError


# ── fixtures ──────────────────────────────────────────────────────────────────

def build_invoice(**overrides) -> Invoice:
    defaults = dict(id="inv-001", status=InvoiceStatus.DRAFT, amount=10_000_000)
    return Invoice(**(defaults | overrides))


# ── tests ─────────────────────────────────────────────────────────────────────

class TestCashflowAnalyzer:
    def setup_method(self):
        self.repo = MagicMock()
        self.analyzer = CashflowAnalyzer(repo=self.repo)

    def test_submit_raises_when_invoice_already_funded(self):
        self.repo.find_by_id.return_value = build_invoice(status=InvoiceStatus.FUNDED)
        with pytest.raises(InvalidStateError):
            self.analyzer.submit("inv-001")

    def test_submit_marks_invoice_pending_and_returns_it(self):
        self.repo.find_by_id.return_value = build_invoice(status=InvoiceStatus.DRAFT)
        self.repo.save.return_value = build_invoice(status=InvoiceStatus.PENDING)
        result = self.analyzer.submit("inv-001")
        assert result.status == InvoiceStatus.PENDING
```
