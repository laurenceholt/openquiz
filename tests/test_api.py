from uuid import UUID, uuid4


def person(s, who):
    return s.call(who, "/me")["personId"]


def classroom(s, who="teacher"):
    return "/classes/" + s.call(who, "/classes")["data"][0]["id"]


def items(s, who="teacher", **params):
    return s.call(who, "/items", **params)["data"]


def assign(s, who, cl, learner, item_ids, key="lesson"):
    return s.call(
        who,
        cl + "/assignments",
        "POST",
        {"title": "Unit rates", "learnerIds": [learner], "itemIds": item_ids},
        201,
        key,
    )


def test_agent_finds_evidence_and_assigns_prerequisite(s):
    cl = classroom(s)
    learner = person(s, "student")
    item = items(s, itemType="ShortAnswer")[0]
    task = assign(s, "teacher", cl, learner, [item["id"]])
    path = cl + "/practice/" + task["id"]
    delivery = s.call("student", path)
    assert set(delivery["items"][0]) == {"id", "itemType", "stem", "config"}
    assert "learnerIds" not in delivery
    assert s.call("classmate", cl + "/practice")["data"] == []
    s.call("classmate", path, status=404)
    response = {"submissionId": str(uuid4()), "itemId": item["id"], "answer": "22.50"}
    first = s.call("student", path + "/responses", "POST", response, 201)
    assert not first["correct"]
    assert first == s.call("student", path + "/responses", "POST", response)
    s.call("student", path + "/responses", "POST", {**response, "answer": "2.50"}, 409)
    s.connect()
    read = lambda path, **kw: s.call("agent", path, **kw)["data"]
    assert read(cl + "/learners") == s.call("teacher", cl + "/learners")["data"]
    progress = read(cl + "/learners/progress", learnerId=learner)[0]
    assert progress["firstCorrect"] == 0 and progress["firstAttempts"] == 1
    miss = read(cl + "/attempts", learnerId=learner)[0]
    assert miss["answer"] == "22.50" and not miss["correct"]
    assert s.call("agent", "/items/" + miss["itemId"])["rubric"] == "2.5"

    def links(standard):
        return s.call("agent", "/standards/" + standard, release=miss["release"])["links"]

    direct = links(miss["standardId"])[0]
    assert direct["code"] == "6.RP.A.2" and direct["relation"] == "hasStandardAlignment"
    precursor = next(x for x in links(direct["targetId"]) if x["code"] == "6.RP.A.1")
    assert precursor["relation"] == "hasPrerequisite"
    bank = read("/items", standardId=precursor["targetId"], release=miss["release"])
    assert len(bank) == 2
    follow = assign(s, "agent", cl, learner, [i["id"] for i in bank], key="check-ratios")
    assert follow["teacherId"] == person(s, "teacher") and follow["agentName"] == "Demo Coach"
    assert s.call("teacher", cl + "/assignments/" + follow["id"]) == follow
    assert len(s.call("student", cl + "/practice")["data"]) == 2
    assert s.call("classmate", cl + "/practice")["data"] == []
    audit = s.call("teacher", cl + "/activity")["data"]
    assert [x["agentName"] for x in audit] == [None, "Demo Coach"]
    assert audit[-1]["resourceId"] == follow["id"]


def test_admin_controls_live_classes_and_teacher_controls_delegation(s):
    cl = classroom(s)
    other = classroom(s, "teacher2")
    foreign = classroom(s, "other_teacher")
    teacher = person(s, "teacher")
    grant = s.connect()
    assert s.call("agent", "/me")["agentName"] == "Demo Coach"
    assert len(s.call("admin", "/admin/teachers")["data"]) == 2
    assert [
        t["id"] for t in s.call("admin", "/admin/teachers", classId=cl.split("/")[-1])["data"]
    ] == [teacher]
    assert "token" not in s.call("teacher", "/me/agents")["data"][0]
    for who in ("agent", "student"):
        s.call(who, "/me/agents", "POST", {"agentName": "Subdelegate"}, 403)
    for who in ("agent", "teacher", "student"):
        s.call(who, "/admin" + cl + "/teachers/" + teacher, "PUT", status=403)
    s.call("admin", "/admin" + foreign + "/teachers/" + teacher, "PUT", status=404)
    s.call("admin", "/admin" + cl + "/teachers/" + person(s, "other_teacher"), "PUT", status=404)
    s.call("agent", other + "/learners", status=404)
    s.call("admin", "/admin" + other + "/teachers/" + teacher, "PUT", status=204)
    assert s.call("agent", other + "/learners") == s.call("teacher", other + "/learners")
    cursor = s.call("agent", cl + "/learners", limit=1)["nextCursor"]
    assert cursor
    s.call("admin", "/admin" + cl + "/teachers/" + teacher, "DELETE", status=204)
    for who in ("teacher", "agent"):
        s.call(who, cl + "/learners", cursor=cursor, status=404)
        s.call(
            who,
            cl + "/assignments",
            "POST",
            {"title": "No", "wholeClass": True, "itemIds": [items(s)[0]["id"]]},
            404,
            "x",
        )
        assert len(s.call(who, "/classes")["data"]) == 1
    s.call("admin", "/admin" + other + "/teachers/" + teacher, "DELETE", status=204)
    s.call("agent", "/items", status=403)
    s.call("teacher", "/items", status=403)
    s.call("teacher2", "/me/agents/" + grant, "DELETE", status=404)
    s.call("teacher", "/me/agents/" + grant, "DELETE", status=204)
    s.call("agent", "/me", status=401)


def test_credentials(s):
    s.call(None, "/me", status=401)
    s.tokens["unknown"] = "invalid"
    s.call("unknown", "/classes", status=401)
    grant = s.connect()
    s.sql(
        """UPDATE credential SET issued_at=now()-interval '2 hours',expires_at=now()-interval '1 hour'
        WHERE id=$1""",
        UUID(grant),
    )
    s.call("agent", "/items", status=401)
    s.connect()
    s.sql("UPDATE person SET active=false WHERE id=$1", UUID(person(s, "teacher")))
    for who in ["agent", "teacher"]:
        s.call(who, "/classes", status=401)


def test_reject_mixed_class_and_school_before_any_change(s):
    s.connect()
    cl = classroom(s)
    learner = person(s, "student")
    other_id = items(s, "other_teacher")[0]["id"]
    local = items(s)[0]["id"]
    outside = person(s, "outside")
    foreign = person(s, "other_student")
    cmd = {"title": "A", "itemIds": [local], "learnerIds": [learner]}
    for who in ("teacher", "agent"):
        s.call(who, "/items/" + other_id, status=404)
        s.call(
            who,
            cl + "/assignments",
            "POST",
            {**cmd, "itemIds": [local, other_id]},
            404,
            "mixed-bank",
        )
        for outsider in (outside, foreign):
            s.call(
                who,
                cl + "/assignments",
                "POST",
                {**cmd, "learnerIds": [learner, outsider]},
                404,
                "mixed-roster",
            )
            for report in ("/learners/progress", "/attempts", "/assignments"):
                s.call(who, cl + report, learnerId=outsider, status=404)
        for bad in (
            {"learnerIds": []},
            {"wholeClass": True},
            {"itemIds": [local, local]},
            {"learnerIds": [learner, learner]},
            {"teacherId": str(uuid4())},
            {"title": " "},
        ):
            s.call(who, cl + "/assignments", "POST", {**cmd, **bad}, 422, "invalid")
        s.call(who, cl + "/assignments", "POST", cmd, 422)
    assert s.call("teacher", cl + "/assignments")["data"] == []
    assert s.sql("SELECT count(*) FROM audit_event WHERE outcome=404 AND action='assign'") == 6
    assert s.sql("SELECT count(*) FROM assessment_form") == 0
    s.call("agent", cl + "/assignments", "POST", cmd, 201, "mixed-roster")


def test_assignment_lifecycle(s):
    s.connect()
    cl = classroom(s)
    path = cl + "/assignments"
    ids = [x["id"] for x in items(s)[:3]][::-1]
    body = {
        "title": "Compare ratios",
        "itemIds": ids,
        "wholeClass": True,
        "dueAt": "2030-01-01T14:00:00Z",
    }
    first = s.call("agent", path, "POST", body, 201, "key")
    assert first["itemIds"] == ids and len(first["learnerIds"]) == 2
    assert first == s.call("agent", path, "POST", body, 200, "key")
    s.call("agent", path, "POST", {**body, "title": "changed"}, 409, "key")
    assert len(s.call("teacher", path)["data"]) == 1
    detail = path + "/" + first["id"]
    practice = cl + "/practice/" + first["id"]
    assert [i["id"] for i in s.call("classmate", practice)["items"]] == ids
    update = s.call(
        "teacher", detail, "PATCH", {"version": 1, "title": "Ratio check", "dueAt": None}
    )
    assert update["version"] == 2 and update["dueAt"] is None
    s.call("agent", detail, "PATCH", {"version": 1, "title": "stale"}, 409)
    s.call("agent", detail, "PATCH", {"version": 2, "status": "cancelled"})
    s.call("student", practice, status=404)
    s.call(
        "student",
        practice + "/responses",
        "POST",
        {"submissionId": str(uuid4()), "itemId": ids[0], "answer": "4"},
        404,
    )
    s.call("teacher", detail, "PATCH", {"version": 3, "status": "active"})
    assert s.call("student", practice)["version"] == 4
    s.sql("UPDATE assessment_item SET published=false WHERE id=$1", UUID(ids[0]))
    s.call("agent", "/items/" + ids[0], status=404)
    s.call("teacher", path, "POST", body, 404, "new")
    assert s.call("student", practice)["items"][0]["id"] == ids[0]
    s.call("teacher2", classroom(s, "teacher2") + "/assignments/" + first["id"], status=404)


def test_student_cannot_impersonate_or_read_keys(s):
    cl = classroom(s)
    for path in [
        "/items",
        "/items/" + items(s)[0]["id"],
        "/standards",
        cl + "/learners",
        cl + "/progress",
        cl + "/attempts",
        cl + "/assignments",
        cl + "/activity",
    ]:
        s.call("student", path, status=403)
    for who in ["teacher", "admin"]:
        s.call(who, cl + "/practice", status=403)
    bank = items(s, grade="6")
    task = assign(s, "teacher", cl, person(s, "student"), [i["id"] for i in bank])
    path = cl + "/practice/" + task["id"]
    actual = s.call("student", path)
    for item in actual["items"]:
        assert not {"rubric", "correct", "tests", "answer", "alignments"}.intersection(
            item["config"]
        )
    body = {"submissionId": str(uuid4()), "itemId": bank[0]["id"], "answer": "private-value"}
    s.call("classmate", path + "/responses", "POST", body, 404)
    s.call("teacher", path + "/responses", "POST", body, 403)
    error = s.call(
        "student", path + "/responses", "POST", {**body, "learnerId": person(s, "classmate")}, 422
    )
    assert "private-value" not in str(error)
    s.call("student", path + "/responses", "POST", {**body, "itemId": str(uuid4())}, 404)
    assert s.call("teacher", cl + "/attempts")["data"] == []


def test_all_four_types_retries_reports_and_filters(s):
    cl = classroom(s)
    student = person(s, "student")
    standard = s.call("teacher", "/standards", code="NY-6.RP.2")["data"][0]
    bank = items(s, standardId=standard["id"], subject="mathematics", grade="6")
    assert len(bank) == 4
    task = assign(s, "teacher", cl, student, [i["id"] for i in bank])
    path = cl + "/practice/" + task["id"] + "/responses"

    def post(item, answer, status=201):
        return s.call(
            "student",
            path,
            "POST",
            {"submissionId": str(uuid4()), "itemId": item["id"], "answer": answer},
            status,
        )

    for item in bank:
        key = s.call("teacher", "/items/" + item["id"])["rubric"]
        post(item, [], 422)
        if item["itemType"] == "ShortAnswer":
            post(item, "2/0", 422)
            assert not post(item, "2.49")["correct"]
            retry = post(item, "2 1/2")
            assert retry["correct"] and retry["attemptNumber"] == 2
        else:
            assert post(item, key)["correct"]
    s.connect()
    report = s.call("agent", cl + "/progress", assignmentId=task["id"])["data"][0]
    assert [
        report[k]
        for k in [
            "learnerCount",
            "distinctFamilies",
            "firstAttempts",
            "firstCorrect",
            "attempts",
            "correct",
        ]
    ] == [1, 4, 4, 3, 5, 4]
    filt = {"start": retry["submittedAt"], "standardId": standard["id"], "learnerId": student}
    since = s.call("agent", cl + "/learners/progress", **filt)["data"][0]
    assert since["firstAttempts"] == since["attempts"] - 1
    s.call(
        "agent",
        cl + "/progress",
        start=retry["submittedAt"],
        until=retry["submittedAt"],
        status=422,
    )
    assert not s.call("teacher", cl + "/learners/progress", learnerId=person(s, "classmate"))[
        "data"
    ]
    for url, n in [(cl + "/attempts", 5), ("/items", 9), ("/standards", 6)]:
        seen = []
        cursor = {}
        while True:
            result = s.call("agent", url, limit=2, **cursor)
            seen.extend(i["id"] for i in result["data"])
            if not result["nextCursor"]:
                break
            cursor = {"cursor": result["nextCursor"]}
            assert len(seen) <= n
        assert len(seen) == len(set(seen)) == n
    s.sql("UPDATE organization_person_role SET active=false WHERE person_id=$1", UUID(student))
    # Leaving the roster preserves historical evidence and ends current access.
    history = s.call("agent", cl + "/attempts")["data"]
    assert len(history) == 5 and all(r["withdrawn"] for r in history)
    assert sum(r["attempts"] for r in s.call("agent", cl + "/progress")["data"]) == 5
    assert s.call("agent", cl + "/assignments")["data"][0]["learnerIds"] == []
    s.call("student", cl + "/practice", status=404)


def test_simultaneous_retries(s):
    from concurrent.futures import ThreadPoolExecutor

    cl = classroom(s)
    learner = person(s, "student")
    item = items(s, itemType="ShortAnswer")[0]
    body = {"title": "Compare", "learnerIds": [learner], "itemIds": [item["id"]]}

    def submit(who, path, cmd, key):
        result = s.client.post(
            "/api/v1" + cl + path,
            headers={"Authorization": "Bearer " + s.tokens[who], "Idempotency-Key": key},
            json=cmd,
        )
        return result.status_code, result.json()["id"]

    with ThreadPoolExecutor(max_workers=4) as executor:
        rows = list(
            executor.map(lambda _: submit("teacher", "/assignments", body, "same"), range(4))
        )
        assert sorted(r[0] for r in rows) == [200, 200, 200, 201] and len({r[1] for r in rows}) == 1
        path = "/practice/" + rows[0][1] + "/responses"
        answer = {"submissionId": str(uuid4()), "itemId": item["id"], "answer": "2.50"}
        rows = list(executor.map(lambda _: submit("student", path, answer, "na"), range(4)))
        assert sorted(r[0] for r in rows) == [200, 200, 200, 201] and len({r[1] for r in rows}) == 1
    assert s.call("teacher", cl + "/progress")["data"][0]["attempts"] == 1


def test_revisions_and_alignment_gates(s):
    import pytest
    from asyncpg import RaiseError

    item = items(s)[0]
    with pytest.raises(RaiseError):
        s.sql("UPDATE assessment_item SET stem='Changed' WHERE id=$1", UUID(item["id"]))
    s.sql(
        "UPDATE competency_def_association SET review_status='candidate' WHERE item_id=$1",
        UUID(item["id"]),
    )
    s.call("teacher", "/items/" + item["id"], status=404)
    s.call(
        "teacher",
        classroom(s) + "/assignments",
        "POST",
        {"title": "Unchecked", "wholeClass": True, "itemIds": [item["id"]]},
        404,
        "c",
    )


def test_core_has_no_demo_login_or_browser_routes(s):
    assert s.client.post("/tour/session", headers={"x-oq-demo": "1"}).status_code == 404
    assert s.client.get("/").status_code == 404
    assert s.client.get("/api/v1/agent-openapi.json").status_code == 200
    assert s.client.get("/api/v1/openapi.json").status_code == 200


def test_same_learner_in_two_classes_does_not_carry_evidence_across(s):
    a = classroom(s)
    b = classroom(s, "teacher2")
    student = person(s, "student")
    s.sql(
        """INSERT INTO organization_person_role(school_id,class_id,person_id,role)
             SELECT school_id,$1,id,'student' FROM person WHERE id=$2""",
        UUID(b.split("/")[-1]),
        UUID(student),
    )
    item = items(s, itemType="ShortAnswer")[0]["id"]
    task = assign(s, "teacher2", b, student, [item])
    s.call(
        "student",
        b + "/practice/" + task["id"] + "/responses",
        "POST",
        {"itemId": item, "answer": "2.50", "submissionId": str(uuid4())},
        201,
    )
    s.connect()
    for who in ["agent", "teacher"]:
        for endpoint in ["/attempts", "/learners/progress", "/assignments"]:
            assert s.call(who, a + endpoint, learnerId=student)["data"] == []
            s.call(who, b + endpoint, learnerId=student, status=404)
    assert len(s.call("teacher2", b + "/attempts", learnerId=student)["data"]) == 1


def test_sibling_revisions_count_once_per_assignment(s):
    cl = classroom(s)
    student = person(s, "student")
    item = items(s, itemType="ShortAnswer")[0]
    sibling = uuid4()
    s.sql(
        """INSERT INTO assessment_item
            SELECT $1,school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published
            FROM assessment_item WHERE id=$2""",
        sibling,
        UUID(item["id"]),
    )
    s.sql(
        """INSERT INTO competency_def_association SELECT school_id,$1,release,standard_id,
          primary_alignment,source_label,review_status FROM competency_def_association WHERE item_id=$2""",
        sibling,
        UUID(item["id"]),
    )
    task = assign(s, "teacher", cl, student, [item["id"], str(sibling)])
    for identifier, answer in [(item["id"], "2"), (str(sibling), "2.5")]:
        s.call(
            "student",
            cl + "/practice/" + task["id"] + "/responses",
            "POST",
            {"submissionId": str(uuid4()), "itemId": identifier, "answer": answer},
            201,
        )
    totals = s.call("teacher", cl + "/progress")["data"][0]
    assert (
        totals["firstAttempts"],
        totals["firstCorrect"],
        totals["distinctFamilies"],
        totals["attempts"],
        totals["correct"],
    ) == (1, 0, 1, 2, 1)


def test_own_practice_scores_are_scoped_and_keep_first_attempt(s):
    cl = classroom(s)
    bank = [i["id"] for i in items(s, itemType="ShortAnswer")]
    assignment = s.call(
        "teacher",
        cl + "/assignments",
        "POST",
        {"title": "Practice", "wholeClass": True, "itemIds": bank},
        201,
        "classroom",
    )
    path = cl + "/practice/" + assignment["id"]
    initial = s.call("student", path)
    assert initial["responses"] == [] and initial["itemCount"] == 1
    for value in ["1", "2.5"]:
        s.call(
            "student",
            path + "/responses",
            "POST",
            {"itemId": bank[0], "submissionId": str(uuid4()), "answer": value},
            201,
        )
    task = s.call("student", cl + "/practice")["data"][0]
    assert (task["correctCount"], task["answeredCount"]) == (0, 1)
    assert [r["answer"] for r in s.call("student", path)["responses"]] == ["1"]
    assert s.call("classmate", path)["responses"] == []
    assert s.call("classmate", cl + "/practice")["data"][0]["answeredCount"] == 0
    assert s.call("teacher", "/classes")["data"][0]["learnerCount"] == 2
    assert s.call("student", "/classes")["data"][0]["learnerCount"] is None
