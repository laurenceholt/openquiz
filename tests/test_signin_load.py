import os
from hashlib import sha256

import pytest

from tests.test_directory import setup


@pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="school service")
def test_one_school_address_and_card_limits(s):
    learner, section = setup(s)
    card = s.call("admin", f"/classes/{section}/learners/{learner}/card", "POST", {"mode": "pin"})
    auth = {"joinCode": card["joinCode"], "pin": card["pin"]}
    ip = sha256(b"127.0.0.1").digest()
    s.sql("INSERT INTO login_throttle VALUES($1,299,now()+interval '1 minute')", ip)
    assert s.call(None, "/auth/join", "POST", auth)["personId"] == learner
    assert s.sql("SELECT attempts FROM login_throttle WHERE network_hash=$1", ip) == 300
    assert s.sql("SELECT count(*) FROM login_throttle") >= 2
    s.sql("UPDATE login_throttle SET attempts=100 WHERE network_hash<>$1", ip)
    s.call(None, "/auth/join", "POST", auth, 429)
