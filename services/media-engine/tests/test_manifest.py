import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from reelforge_worker.models import validate_manifest
from reelforge_worker.main import app
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[3]
VALID = json.loads((REPO_ROOT / "templates/sample-manifest.json").read_text(encoding="utf-8"))
INVALID = json.loads(
    (REPO_ROOT / "templates/fixtures/invalid-manifest.json").read_text(encoding="utf-8")
)


def test_sample_manifest_is_accepted() -> None:
    assert validate_manifest(VALID).schemaVersion == 1


def test_invalid_manifest_is_rejected() -> None:
    with pytest.raises(ValidationError):
        validate_manifest(INVALID)


def test_storage_path_rejects_traversal() -> None:
    from reelforge_worker.main import resolve_storage_path

    with pytest.raises(ValueError, match="escapes"):
        resolve_storage_path("C:/ReelForge/storage", "../outside.txt")


def test_worker_health_and_authenticated_validator(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("INTERNAL_API_TOKEN", "t" * 40)
    client = TestClient(app)
    assert client.get("/health").json()["service"] == "worker"
    assert client.post("/internal/manifest/validate", json=VALID).status_code == 401
    assert (
        client.post(
            "/internal/manifest/validate",
            json=VALID,
            headers={"Authorization": f"Bearer {'t' * 40}"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/internal/manifest/validate",
            json=INVALID,
            headers={"Authorization": f"Bearer {'t' * 40}"},
        ).status_code
        == 422
    )
