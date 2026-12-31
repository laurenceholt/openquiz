"""A smaller tool catalog for classroom agents, generated from the same API contract."""

from copy import deepcopy

from .directory import ADMIN_OPERATIONS

AGENT_OPERATIONS = frozenset(
    {
        "export_question_qti",
        "import_question_qti",
        "import_collection",
        "export_collection",
        "learning_components",
        "create_passage",
        "get_passage",
        "preview_question",
        "question_revision",
        "create_question",
        "revise_question",
        "duplicate_question",
        "collections",
        "get_collection",
        "create_collection",
        "update_collection",
        "quizzes",
        "get_quiz",
        "create_quiz",
        "revise_quiz",
        "export_oneroster",
        "case_crosswalk",
        "link_lti_resource",
        "unlink_lti_resource",
        "preview_math",
        "check_math",
        "response_grid",
        "adjust_delivery",
        "component_evidence",
        "release_scores",
        "review_response",
        "identity",
        "classes",
        "learners",
        "activity",
        "standards",
        "standard",
        "item_bank",
        "inspect_item",
        "catalog",
        "preview_item",
        "follow_up",
        "assignments",
        "get_assignment",
        "assign",
        "edit_assignment",
        "class_progress",
        "learner_progress",
        "attempts",
    }
)


def agent_schema(contract, role="teacher"):
    if role not in ("teacher", "admin"):
        raise ValueError("Unknown role")
    allowed = ADMIN_OPERATIONS if role == "admin" else AGENT_OPERATIONS
    # Discoverability only. The same server-side role and class checks apply to every client.
    spec = deepcopy(contract)
    spec["info"]["title"] = f"Open Quiz {role} tools"
    paths = {}
    found = set()
    for path, ops in spec["paths"].items():
        for method, op in ops.items():
            if op["operationId"] in allowed:
                paths.setdefault(path, {})[method] = op
                found.add(op["operationId"])
    if found != allowed:
        raise RuntimeError(f"Missing agent operations: {allowed - found}")
    spec["paths"] = paths
    schemas = spec["components"]["schemas"]
    needed = set()

    def visit(node):
        if isinstance(node, dict):
            ref = node.get("$ref", "")
            if ref.startswith("#/components/schemas/"):
                key = ref.rsplit("/", 1)[1]
                if key not in needed:
                    needed.add(key)
                    visit(schemas[key])
            for child in node.values():
                visit(child)
        elif isinstance(node, list):
            for child in node:
                visit(child)

    visit(paths)
    spec["components"]["schemas"] = {k: v for k, v in schemas.items() if k in needed}
    return spec
