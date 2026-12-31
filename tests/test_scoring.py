import json

import pytest

from openquizme.db import ROOT
from openquizme.scoring import score

BANK = json.loads((ROOT / "examples/bank.json").read_text())
CASES = [(item, answer, expect) for item in BANK for answer, expect in item["tests"]]
EXACT = {**BANK[1], "config": {**BANK[1]["config"], "min": 2, "max": 2}}
CASES.extend(
    (EXACT, answer, expect)
    for answer, expect in [
        (["b", "a"], "Correct"),
        (["a"], "Incomplete"),
        (["a", "b", "d"], "invalid"),
        (["a", "c"], "Incorrect"),
    ]
)


@pytest.mark.parametrize("item,answer,expect", CASES)
def test_response(item, answer, expect):
    args = (item["itemType"], item["config"], item["rubric"], answer)
    if expect in ("Incomplete", "invalid"):
        with pytest.raises((ValueError, ZeroDivisionError)):
            score(*args)
    else:
        assert score(*args) is (expect == "Correct")


def test_no_reuse_when_matching_requires_distinct_options():
    config = {**BANK[3]["config"], "reuse": False}
    with pytest.raises(ValueError):
        score("Matching", config, {"x": "a", "y": "b", "z": "c"}, {"x": "a", "y": "b", "z": "a"})
