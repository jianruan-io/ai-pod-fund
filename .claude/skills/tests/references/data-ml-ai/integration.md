# Data / ML / AI Integration Test Procedure

**What:** Write tests for FastAPI routes, database queries, and outbound HTTP calls.

**Why:** Integration tests confirm the full pipeline connects correctly and outbound calls actually fire — unit tests can't verify this.

**How:** Use `TestClient` from a shared `conftest.py`, intercept outbound HTTP with `respx`, and keep each test self-contained with its own data setup and cleanup.

---

## Step 1 · Confirm the subject belongs here

Subject belongs: FastAPI route handlers · `database.py` query functions · `webhook.py` (outbound HTTP calls).

Subject does not belong:
- Pure computation / business rules → use `unit.md`

---

## Step 2 · Create the test file

Place at: `tests/integration/test_<subject>.py` within the service.

Example: `tests/integration/test_routes.py` · `tests/integration/test_database.py`

---

## Step 2.5 · Confirm the conftest exists

The shared client fixture lives in `tests/integration/conftest.py`. Create it if absent:

```python
from collections.abc import Generator
import pytest
from fastapi.testclient import TestClient
from src.main import app


@pytest.fixture(scope="module")
def client() -> Generator[TestClient, None, None]:
    with TestClient(app) as c:
        yield c
```

`TestClient` runs the ASGI app in a thread — async route handlers work transparently without any async machinery in the test itself. Each test module gets one client instance.

For database tests, add a `db` fixture pointing at the test schema. Use real Postgres — never SQLite; schema and type semantics must match production.

---

## Step 3 · Write HTTP endpoint tests

One test per Action Item verify clause. Each test is fully self-contained. Use plain `def` — no `async def`, no `await`.

```python
def test_health_returns_healthy(client: TestClient):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "healthy"


def test_generate_analysis_accepts_valid_request(client: TestClient):
    response = client.post(
        "/analysis/generate",
        json={"analysis_id": "an-001", "external_bank_account_id": "acc-001"},
    )
    assert response.status_code == 200
    assert response.json()["accepted"] is True
```

Never assert internal state the endpoint does not expose.

---

## Step 4 · Write database query tests

Each test must clean up its own rows or run inside a transaction that rolls back. Never rely on test ordering.

---

## Step 5 · Mock outbound HTTP

Never let tests hit real external endpoints. Use `respx` to intercept `httpx` calls:

```python
import respx
import httpx


@respx.mock
def test_webhook_fires_on_completion(client: TestClient):
    mock_route = respx.post("https://external.example.com/webhook").mock(
        return_value=httpx.Response(200)
    )
    client.post("/analysis/complete", json={"analysis_id": "an-001"})
    assert mock_route.called
```

**Run:** `uv run pytest tests/integration/`

---

## Step 6 · Async tests (only when needed)

Use `AsyncClient` only when a test must `await` something alongside the HTTP call — e.g., an async database client or async fixture setup. Do not use it by default.

```python
import pytest
from httpx import ASGITransport, AsyncClient
from src.main import app


@pytest.mark.anyio
async def test_something_requiring_async(self):
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as ac:
        response = await ac.get("/health")
    assert response.status_code == 200
```

Requires `anyio` in dev dependencies. Add to `pyproject.toml`:

```toml
[tool.pytest.ini_options]
anyio_backends = ["asyncio"]
```

**Lifespan warning:** `AsyncClient` does not trigger FastAPI lifespan events (`startup` / `shutdown`). If the service initialises DB pools or external clients in lifespan, wrap with `LifespanManager` from `asgi-lifespan`:

```python
from asgi_lifespan import LifespanManager

@pytest.mark.anyio
async def test_with_lifespan():
    async with LifespanManager(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as ac:
            response = await ac.get("/health")
    assert response.status_code == 200
```

---

## Full example — minimum viable integration test file

```python
# tests/integration/test_routes.py

import respx
import httpx
from fastapi.testclient import TestClient


# ── HTTP endpoint tests ───────────────────────────────────────────────────────

def test_health_returns_healthy(client: TestClient):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "healthy"


def test_generate_analysis_accepts_valid_request(client: TestClient):
    response = client.post(
        "/analysis/generate",
        json={"analysis_id": "an-001", "external_bank_account_id": "acc-001"},
    )
    assert response.status_code == 200
    assert response.json()["accepted"] is True


# ── outbound HTTP mock tests ──────────────────────────────────────────────────

@respx.mock
def test_webhook_fires_on_completion(client: TestClient):
    mock_route = respx.post("https://external.example.com/webhook").mock(
        return_value=httpx.Response(200)
    )
    client.post("/analysis/complete", json={"analysis_id": "an-001"})
    assert mock_route.called
```

```python
# tests/integration/conftest.py

from collections.abc import Generator
import pytest
from fastapi.testclient import TestClient
from src.main import app


@pytest.fixture(scope="module")
def client() -> Generator[TestClient, None, None]:
    with TestClient(app) as c:
        yield c
```