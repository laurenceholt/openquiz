import { unpack } from "./presentation.ts";
import { isMathSubject } from "./math/latex.ts";
import {
  type Actor,
  type Context,
  fail,
  missing,
  present,
  same,
  page,
  sum,
  lengthOf,
} from "./core.ts";
import { classParam, endpoint } from "./onboarding.ts";
import { TASK } from "./assignments.ts";
import { score } from "./math/index.ts";
export const finishPath = {
  "/api/v1/classes/{classId}/practice/{assignmentId}/finish": {
    post: endpoint(
      "finish_practice",
      "Hand in my current run with the confirmed number of blank questions",
      {
        runNumber: { type: "integer", minimum: 1 },
        blankCount: { type: "integer", minimum: 1 },
      },
      200,
      true,
      [classParam, { ...classParam, name: "assignmentId" }],
      {
        type: "object",
        properties: { finished: { type: "boolean" } },
        required: ["finished"],
      },
    ),
  },
};

const MINE =
  "SELECT " +
  TASK +
  ',d.due_at AS "dueAt",d.closes_at AS "closesAt",d.run_number AS "runNumber"' +
  `, d.block_paste AS "blockPaste", summary.total AS "itemCount", summary.answered AS "answeredCount",
          (d.ended_at IS NOT NULL OR summary.total=summary.answered) AS finished,
          (d.handed_in_at IS NOT NULL OR d.opened_at IS NOT NULL OR summary.answered>0) AS "hasWork",
          CASE WHEN d.can_score THEN summary.right_count END AS "correctCount",
          CASE WHEN d.can_score THEN summary.earned END AS "pointsEarned",
          summary.possible AS "pointsPossible",
          NOT d.can_score AND coalesce(summary.waiting,false) AS "waitingForTeacher", d.opened_at AS "startedAt",
          d.deadline, clock_timestamp() AS "serverNow",d.paused,d.extra_minutes AS "extraMinutes" FROM assessment_form f
    JOIN learner_delivery d ON d.assignment_id=f.id
    CROSS JOIN LATERAL (
        SELECT count(*) AS total, count(s.item_id) AS answered,
            count(s.item_id) FILTER(WHERE s.effective_score=1) AS right_count,
            coalesce(sum(q.max_points),0) AS possible,coalesce(sum(s.points),0) AS earned,bool_or(s.waiting) AS waiting
        FROM graded_question q
        LEFT JOIN assignment_mark s ON s.assignment_id=q.assignment_id
          AND s.item_id=q.item_id AND s.learner_id=d.learner_id AND s.attempt_number=1
        WHERE q.assignment_id=f.id
    ) summary
    WHERE f.school_id=$1 AND f.class_id=$2 AND d.learner_id=$3 AND f.status='active'`;
const SCORE = `id,item_id AS "itemId",assignment_id AS "assignmentId",
        submission_id AS "submissionId",attempt_number AS "attemptNumber",
        (score_value=1) AS correct,submitted_at AS "submittedAt" `;
export async function access_task(
  a: Actor,
  section: any,
  task: any,
  start: any = false,
  check: any = true,
): Promise<any> {
  let args: any, state: any;
  a.require("student");
  a.resource = task;
  args = [a.school, section, task, a.person];
  if (
    !present(
      await a.db.fetchval("SELECT lock_practice_source($1,$2,$3,$4)", ...args),
    )
  ) {
    // An open tab may outlive a cancellation. Only an active member with
    // their own registration can learn that the assignment existed.
    if (
      await a.db.fetchval(
        `SELECT 1 FROM assignment_run r
           JOIN organization_person_role m ON m.class_id=r.class_id AND m.person_id=r.learner_id
           WHERE r.school_id=$1 AND r.class_id=$2 AND r.assignment_id=$3 AND r.learner_id=$4
             AND r.status='cancelled' AND m.active AND m.role='student'`,
        ...args,
      )
    )
      fail(404, "Your teacher has cancelled this assignment.");
    missing();
  }
  if (present(start)) {
    await a.db.execute(
      `UPDATE assessment_registration SET opened_at=clock_timestamp()
          WHERE assignment_id=$1 AND learner_id=$2 AND opened_at IS NULL`,
      task,
      a.person,
    );
  }
  state = await a.db.fetchrow(
    `SELECT d.*,delivery_blocked(d) AS blocked FROM learner_delivery d
        WHERE assignment_id=$1 AND learner_id=$2`,
    task,
    a.person,
  );
  if (!present(state)) {
    missing();
  }
  if (present(check && state.blocked)) {
    fail(409, state.blocked);
  }
  return state;
}
export async function start_practice(
  classId: string,
  assignmentId: string,
  a: Actor,
): Promise<any> {
  await access_task(a, classId, assignmentId, true);
  return await a.db.fetchrow(
    MINE + " AND f.id=$4",
    a.school,
    classId,
    a.person,
    assignmentId,
  );
}
export async function finish_practice(c: Context) {
  const { classId, assignmentId } = c.p;
  const { a, cmd } = c;
  // The same per-learner lock as answer submission and restart protects both
  // checks. A delayed confirmation must not finish a different attempt.
  const state = await access_task(a, classId, assignmentId, false, false);
  if (state.run_number !== cmd.runNumber)
    fail(409, "Your teacher restarted this assignment. Reopen it.");
  if (state.ended_at) return { finished: true };
  if (state.blocked) fail(409, state.blocked);
  const task = await a.db.fetchrow(
    MINE + " AND f.id=$4",
    a.school,
    classId,
    a.person,
    assignmentId,
  );
  if (task.itemCount - task.answeredCount !== cmd.blankCount)
    fail(409, "Your answers changed. Reopen the quiz before finishing.");
  await a.db.execute(
    "UPDATE assessment_registration SET handed_in_at=clock_timestamp() WHERE assignment_id=$1 AND learner_id=$2",
    assignmentId,
    a.person,
  );
  await a.db.execute(
    "DELETE FROM response_draft WHERE assignment_id=$1 AND learner_id=$2",
    assignmentId,
    a.person,
  );
  return { finished: true };
}

function checkWorking(config: any, working: string | null | undefined) {
  if (working != null && config.allowWorking !== true)
    fail(422, "This question does not accept separate working.");
}

export async function save_draft(
  classId: string,
  assignmentId: string,
  itemId: string,
  cmd: any,
  a: Actor,
): Promise<any> {
  let row: any;
  const state = await access_task(a, classId, assignmentId);
  if (state.run_number !== cmd.runNumber)
    fail(409, "Your teacher restarted this assignment. Reopen it.");
  const item = await a.db.fetchrow(
    `SELECT assigned_config(q.assignment_id,q.item_id,i.config) AS config FROM graded_question q JOIN assessment_item i ON i.id=q.item_id
      WHERE q.assignment_id=$1 AND q.item_id=$2
      AND NOT EXISTS(SELECT FROM current_response WHERE assignment_id=$1 AND item_id=$2 AND learner_id=$3)`,
    assignmentId,
    itemId,
    a.person,
  );
  if (!item) missing();
  checkWorking(item.config, cmd.working);
  row = await a.db.fetchrow(
    `INSERT INTO response_draft(assignment_id,learner_id,item_id,answer,working)
       SELECT $1,$2,$3,$4,$6 WHERE $5::int=0 OR EXISTS(SELECT FROM response_draft WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3)
       ON CONFLICT(assignment_id,learner_id,item_id) DO UPDATE SET answer=excluded.answer,working=excluded.working,version=response_draft.version+1
       WHERE response_draft.version=$5 RETURNING item_id AS "itemId",answer,version,working`,
    assignmentId,
    a.person,
    itemId,
    JSON.stringify(cmd.answer),
    cmd.version,
    cmd.working ?? null,
  );
  if (!present(row)) {
    fail(
      409,
      "Your draft has changed on another device. Reopen the assignment.",
    );
  }
  if (row.working == null) delete row.working;
  return row;
}
export async function session_signal(
  classId: string,
  assignmentId: string,
  cmd: any,
  a: Actor,
): Promise<any> {
  await access_task(a, classId, assignmentId);
  await a.db.execute(
    `INSERT INTO session_signal(assignment_id,learner_id,kind)
      VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
    assignmentId,
    a.person,
    cmd.kind,
  );
  return { accepted: true };
}
export async function practice_list(
  classId: string,
  a: Actor,
  cursor: any,
  limit: number,
): Promise<any> {
  a.require("student");
  return page(
    await a.db.fetch(
      MINE +
        ` AND ($4::uuid IS NULL OR f.id>$4) AND ($6::uuid IS NULL OR f.id=$6)
        ORDER BY f.id LIMIT $5`,
      a.school,
      classId,
      a.person,
      cursor,
      limit + 1,
      a.bound_assignment,
    ),
    limit,
  );
}
export async function practice(
  classId: string,
  assignmentId: string,
  a: Actor,
): Promise<any> {
  let drafts: any,
    feedback: any,
    items: any,
    responses: any,
    state: any,
    task: any;
  a.require("student");
  a.resource = assignmentId;
  state = await access_task(a, classId, assignmentId, false, false);
  task = await a.db.fetchrow(
    MINE + " AND f.id=$4 FOR SHARE OF f",
    a.school,
    classId,
    a.person,
    assignmentId,
  );
  if (!present(task)) {
    missing();
  }
  // A closed quiz that was never opened gets a score on the list, but
  // cannot be used to retrieve previously unseen questions after closing.
  if (
    state.blocked &&
    (!task.finished ||
      (state.paused && !state.ended_at) ||
      (!task.hasWork && task.itemCount > 0))
  ) {
    fail(409, state.blocked);
  }
  items = await a.db.fetch(
    `SELECT i.id,i.item_type AS "itemType",i.subject,i.stem,assigned_config(q.assignment_id,q.item_id,i.config) AS config,i.passage_id AS "passageId",coalesce(c.presentation,i.presentation) AS presentation,
        jsonb_path_query_array(i.authoring, '$.widgets[*] ? (@.kind == "table")') AS source_tables
        FROM graded_question q JOIN assessment_item i ON q.item_id=i.id
        LEFT JOIN catalog_item c ON c.id=i.catalog_id
        WHERE q.assignment_id=$1 ORDER BY CASE WHEN $2::boolean THEN
        md5(coalesce(i.passage_id,q.item_id)::text||$3::text||$1::uuid::text) END, q.sequence_number`,
    assignmentId,
    state.shuffle_items,
    String(a.person),
  );
  // Scope to this learner's delivered questions, including any omissions.
  const refs = [...new Set(items.map((i: any) => i.passageId).filter(Boolean))];
  const passages = refs.length
    ? await a.db.fetch(
        "SELECT id,title,body FROM reading_passage WHERE school_id=$1 AND id=ANY($2::uuid[])",
        a.school,
        refs,
      )
    : [];
  responses = await a.db.fetch(
    `SELECT item_id AS "itemId", raw_answer AS answer,
                  (SELECT working FROM assessment_item_response w WHERE w.id=assignment_mark.id) AS working,
                  CASE WHEN $3::boolean THEN effective_score=1 END AS correct,
                  CASE WHEN $3::boolean THEN points END AS points,max_points AS "maxPoints",
                  submitted_at AS "submittedAt"
           FROM assignment_mark
           WHERE assignment_id=$1 AND learner_id=$2 AND attempt_number=1
           ORDER BY submitted_at,id`,
    assignmentId,
    a.person,
    state.can_score,
  );
  drafts = await a.db.fetch(
    "SELECT item_id AS \"itemId\",answer,version,working FROM response_draft JOIN graded_question USING(assignment_id,item_id) WHERE assignment_id=$1 AND learner_id=$2 AND action IS DISTINCT FROM 'credit'",
    assignmentId,
    a.person,
  );
  for (const row of [...responses, ...drafts])
    if (row.working == null) delete row.working;
  feedback = present(state.can_score)
    ? await a.db.fetch(
        "SELECT item_id,feedback FROM reviewed_answer WHERE assignment_id=$1 AND learner_id=$2 AND attempt_number=1 AND feedback IS NOT NULL",
        assignmentId,
        a.person,
      )
    : [];
  return {
    ...task,
    blockPaste: state.block_paste,
    drafts: task.finished ? [] : drafts,
    solutions: await a.db.fetchval(
      "SELECT coalesce(jsonb_object_agg(item_id,solution),'{}') FROM released_solution WHERE assignment_id=$1 AND learner_id=$2",
      assignmentId,
      a.person,
    ),
    ...(state.can_score &&
      task.finished && {
        comments: await a.db.fetchval(
          "SELECT coalesce(jsonb_object_agg(target,body),'{}') FROM teacher_comment WHERE assignment_id=$1 AND learner_id=$2 AND run_number=$3",
          assignmentId,
          a.person,
          task.runNumber,
        ),
      }),
    feedback: Object.fromEntries(
      feedback.map((r: any) => [String(r.item_id), r.feedback]),
    ),
    ...(passages.length > 0 && {
      passages: Object.fromEntries(
        passages.map((p: any) => [p.id, { title: p.title, text: p.body }]),
      ),
    }),
    // Preserve the compact math bank response. Other subjects need literal slashes.
    items: items.map(({ subject, ...row }: any) =>
      unpack(
        row.itemType === "WrittenResponse" || row.config.allowWorking === true || !isMathSubject(subject)
          ? { ...row, subject }
          : row,
      ),
    ),
    responses: responses,
    answeredCount: lengthOf(responses),
    correctCount: present(state.can_score)
      ? sum(responses.map((x: any) => x.correct))
      : null,
  };
}
export async function respond(
  classId: string,
  assignmentId: string,
  cmd: any,
  a: Actor,
  response: Context,
): Promise<any> {
  let correct: any, data: any, item: any, prior: any, saved: any, state: any;
  a.require("student");
  a.resource = assignmentId;
  state = await access_task(a, classId, assignmentId, false, false);
  if (state.run_number !== cmd.runNumber)
    fail(409, "Your teacher restarted this assignment. Reopen it.");
  const withSolution = async (score: any) => {
    const solution = await a.db.fetchval(
      "SELECT solution FROM released_solution WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3",
      assignmentId,
      a.person,
      cmd.itemId,
    );
    return solution ? { ...score, solution } : score;
  };
  prior = await a.db.fetchrow(
    "SELECT " +
      SCORE.replaceAll("score_value", "effective_score") +
      `,raw_answer,(SELECT working FROM assessment_item_response w WHERE w.id=reviewed_answer.id) AS working FROM reviewed_answer
      WHERE assignment_id=$1 AND learner_id=$2 AND submission_id=$3`,
    assignmentId,
    a.person,
    cmd.submissionId,
  );
  if (present(prior)) {
    if (
      present(
        !same(prior.raw_answer, cmd.answer) ||
          !same(prior.itemId, cmd.itemId) ||
          prior.working !== (cmd.working ?? null),
      )
    ) {
      fail(409, "Submission ID already used");
    }
    response.status = 200;
    data = { ...prior };
    delete data.raw_answer;
    delete data.working;
    if (!present(state.can_score)) {
      data.correct = null;
    }
    return withSolution(data);
  }
  if (
    await a.db.fetchval(
      "SELECT 1 FROM assessment_item_response WHERE assignment_id=$1 AND learner_id=$2 AND submission_id=$3",
      assignmentId,
      a.person,
      cmd.submissionId,
    )
  )
    fail(409, "Submission ID already used");
  if (present(state.blocked)) {
    fail(409, state.blocked);
  }
  if (
    present(
      state.max_attempts != null &&
        (await a.db.fetchval(
          `SELECT count(*) FROM current_response WHERE
       assignment_id=$1 AND learner_id=$2 AND item_id=$3`,
          assignmentId,
          a.person,
          cmd.itemId,
        )) >= state.max_attempts,
    )
  ) {
    fail(409, "No further attempts are available for this question.");
  }
  item = await a.db.fetchrow(
    `SELECT i.item_type,i.stem,assigned_config(q.assignment_id,q.item_id,i.config) AS config,coalesce(q.rubric,i.rubric) AS rubric,q.action FROM assessment_item i
        JOIN graded_question q ON q.item_id=i.id
        WHERE q.assignment_id=$1 AND q.item_id=$2`,
    assignmentId,
    cmd.itemId,
  );
  if (!present(item)) {
    missing();
  }
  checkWorking(item.config, cmd.working);
  if (item.item_type === "WrittenResponse") {
    if (typeof cmd.answer !== "string" || !cmd.answer.trim())
      fail(422, "Write a response first.");
    if (
      await a.db.fetchval(
        "SELECT 1 FROM current_response WHERE assignment_id=$1 AND item_id=$2 AND learner_id=$3",
        assignmentId,
        cmd.itemId,
        a.person,
      )
    )
      fail(409, "Writing already submitted.");
    correct = null;
  } else
    try {
      correct = score(
        {
          itemType: item.item_type,
          stem: item.stem,
          config: item.config,
          rubric: item.rubric,
        },
        cmd.answer,
      );
    } catch (exc: any) {
      const cfg = item.config;
      if (cfg.input === "algebra")
        fail(
          422,
          "Type an " + cfg.mode + " using " + cfg.variables.join(", ") + ".",
        );
      if (cfg.forms) {
        if (
          typeof cmd.answer === "string" &&
          /\d\s*[-–—−]\s*\d+\//.test(cmd.answer) &&
          cfg.forms.includes("mixed")
        )
          fail(
            422,
            "For a mixed number, put a space between the whole number and the fraction.",
          );
        const formats: Record<string, string> = {
          integer: "whole number",
          decimal: "decimal",
          fraction: "fraction",
          mixed: "mixed number",
        };
        fail(
          422,
          "Type a number without units. Use a " +
            cfg.forms.map((f: string) => formats[f]).join(" or ") +
            ".",
        );
      }
      fail(422, "Complete the response using the allowed format");
    }
  if (item.action === "credit") correct = true;
  await a.db.execute(
    `INSERT INTO assessment_participant_session(assignment_id,learner_id)
        VALUES ($1,$2) ON CONFLICT DO NOTHING`,
    assignmentId,
    a.person,
  );
  saved = await a.db.fetchrow(
    `INSERT INTO assessment_item_response
        (participant_session_id,assignment_id,learner_id,item_id,submission_id,raw_answer,score_value,run_number,working,attempt_number)
        SELECT id,$1,$2,$3,$4,$5,$6,$7,$8,(SELECT coalesce(max(attempt_number),0)+1 FROM current_response
          WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3)
        FROM assessment_participant_session WHERE assignment_id=$1 AND learner_id=$2
        RETURNING ` + SCORE,
    assignmentId,
    a.person,
    cmd.itemId,
    cmd.submissionId,
    JSON.stringify(cmd.answer),
    correct === null ? null : Number(correct),
    cmd.runNumber,
    cmd.working ?? null,
  );
  await a.db.execute(
    "DELETE FROM response_draft WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3",
    assignmentId,
    a.person,
    cmd.itemId,
  );
  return withSolution(state.can_score ? saved : { ...saved, correct: null });
}
