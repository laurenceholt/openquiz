import json

import pytest
from jsonschema import Draft202012Validator
from pydantic import ValidationError

from openquizme.contract import agent_schema
from openquizme.db import ROOT
from openquizme.main import app
from openquizme.models import Delivery


def test_live_contract_is_reproducible():
    full = app.openapi()
    agents = agent_schema(full)
    admin = agent_schema(full, "admin")
    for name, spec, n in [
        ("openapi", full, 50),
        ("agent-openapi", agents, 39),
        ("admin-agent-openapi", admin, 16),
    ]:
        assert spec == json.loads((ROOT / f"docs/{name}.json").read_text())
        operations = [op for methods in spec["paths"].values() for op in methods.values()]
        assert len(operations) == len({op["operationId"] for op in operations}) >= n
        assert all(
            op.get("security") == [{"HTTPBearer": []}]
            or (
                path.startswith(("/api/v1/auth/", "/api/v1/lti/"))
                and path != "/api/v1/auth/logout"
                and spec is full
            )
            for path in spec["paths"]
            for op in spec["paths"][path].values()
        )
        for component in spec["components"]["schemas"].values():
            Draft202012Validator.check_schema(component)
    assert all(
        "/admin/" not in path and "/me/agents" not in path and "/practice" not in path
        for path in agents["paths"]
    )
    assert all(
        "/admin/" in path
        or path
        in {
            "/api/v1/classes",
            "/api/v1/me",
            "/api/v1/standards/case/import",
            "/api/v1/standards/case/crosswalk",
        }
        or (
            set(admin["paths"][path]) == {"get"}
            and admin["paths"][path]["get"]["operationId"]
            in {
                "assignments",
                "get_assignment",
                "response_grid",
                "class_progress",
                "learner_progress",
                "attempts",
            }
        )
        for path in admin["paths"]
    )
    assert "/api/v1/admin/classes/{classId}/teachers/{teacherId}" in admin["paths"]
    assert "NewConnection" not in admin["components"]["schemas"]
    assert "NewConnection" not in agents["components"]["schemas"]
    assert set(agents["paths"]["/api/v1/classes/{classId}/assignments"]) == {"get", "post"}
    assert "/api/v1/items/{itemId}" in agents["paths"]


def test_malformed_delivery_cannot_expose_keys():
    item = json.loads((ROOT / "examples/bank.json").read_text())[0]
    fields = {k: item[k] for k in ("id", "itemType", "stem", "config")}
    Delivery.model_validate(fields)
    fields["config"]["correct"] = item["rubric"]
    with pytest.raises(ValidationError):
        Delivery.model_validate(fields)
