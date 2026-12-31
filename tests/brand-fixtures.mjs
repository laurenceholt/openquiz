// Synthetic API responses for student presentation checks. The production
// client, layout decoder, keyboard controls and all styling run unchanged.
export const taskId = "11111111-2222-4444-8888-555555555555";
const section = {
  id: "math",
  title: "Math 6A",
  subject: "Mathematics",
  learnerCount: 2,
};
const login = {
  classId: section.id,
  personId: "student",
  displayName: "Sam Rivera",
  role: "student",
  credentialId: "local-test-only",
};
const page = (data) => ({ data, nextCursor: null });
function question(id, stem, options, order, max = 1) {
  return {
    id,
    stem,
    itemType: max === 1 ? "MultipleChoice" : "MultipleResponse",
    config: { min: 1, max, options, order },
  };
}
function examples() {
  // A non-alphabetical answer order guards against using the answer ID as its letter.
  const first = question(
    "one",
    "Which fraction is equal to one half?",
    { x: "1/4", y: "3/4", z: "2/4", w: "1/3" },
    ["z", "x", "w", "y"],
  );
  const second = question(
    "two",
    "Which numbers are multiples of 7?",
    { F: "21", G: "35", H: "12", J: "19" },
    ["F", "G", "H", "J"],
    4,
  );
  // Imported paper choices may also have their original letters embedded.
  // The player must show exactly one label per answer.
  second.layout = {
    body: [["p", {}, second.stem]],
    options: Object.fromEntries(
      second.config.order.map((k) => [
        k,
        [k + ". " + second.config.options[k]],
      ]),
    ),
  };
  const third = question(
    "three",
    "Which model has one shaded section?",
    { a: "1", b: "2", c: "3", d: "4" },
    ["a", "b", "c", "d"],
  );
  third.layout = {
    body: [["p", {}, third.stem]],
    options: Object.fromEntries(
      ["a", "b", "c", "d"].map((v, i) => [
        v,
        [
          [
            "img",
            { alt: `${i + 1} sections shaded`, width: 184 },
            `<svg xmlns="http://www.w3.org/2000/svg" width="184" height="48" viewBox="0 0 184 48">${[0, 1, 2, 3].map((j) => `<rect x="${j * 45 + 2}" y="2" width="45" height="44" stroke="#202832" fill="${j <= i ? "#b1c4d1" : "white"}"/>`).join("")}</svg>`,
          ],
        ],
      ]),
    ),
  };
  const fourth = question(
    "four",
    "Which expression is equal to 105?",
    { a: "105", b: "106", c: "107", d: "108" },
    ["a", "b", "c", "d"],
  );
  const terms = Array.from({ length: 14 }, (_, i) => i + 1).flatMap((n, i) => [
    ...(i ? [["mo", {}, "+"]] : []),
    ["mn", {}, String(n)],
  ]);
  fourth.layout = {
    body: [["p", {}, fourth.stem]],
    options: Object.fromEntries(
      ["a", "b", "c", "d"].map((v, i) => [
        v,
        [
          [
            "math",
            {},
            ["mrow", {}, ...terms, ["mo", {}, "+"], ["mn", {}, String(i)]],
          ],
        ],
      ]),
    ),
  };
  return [first, second, third, fourth];
}

export function classroom({
  admin = false,
  teacher = false,
  editor = false,
  writing = false,
  paused = false,
  assessment = false,
  hidden = false,
  timed = true,
} = {}) {
  const items = writing ? [{
    id: "steps", itemType: "WrittenResponse", subject: "Mathematics",
    stem: "Explain your answer. Show your steps.", config: {maxPoints: 4},
  }] : editor
      ? [
          {
            id: "fraction",
            itemType: "ShortAnswer",
            stem: "What fraction of the strip is shaded?",
            config: { forms: ["fraction", "mixed"] },
          },
        ]
      : examples(),
    responses = [],
    attempts = new Map(),
    starts = [];
  const id = taskId;
  const path = "/classes/math/practice/" + id;
  let handedIn = false;
  const task = () => {
    const startedAt = starts[0] && new Date(starts[0]).toISOString();
    return {
      id,
      title: "Math warm-up",
      paused,
      classId: "math",
      mode: assessment ? "assessment" : "practice",
      scoreRelease: hidden ? "manual" : assessment ? "completion" : "immediate",
      timeLimitMinutes: timed ? 10 : null,
      extraMinutes: 0,
      startedAt,
      deadline: startedAt ? new Date(starts[0] + 600000).toISOString() : null,
      serverNow: new Date().toISOString(),
      blockPaste: true,
      runNumber: 1,
      ...(writing && { pointsEarned: null, pointsPossible: 4, waitingForTeacher: handedIn || responses.length > 0 }),
      hasWork: handedIn || !!startedAt || responses.length > 0,
      finished: handedIn || responses.length === items.length,
      items,
      itemCount: items.length,
      maxAttempts: assessment ? 1 : 2,
      drafts: [],
      responses,
      answeredCount: responses.length,
      correctCount: hidden ? null : responses.filter((r) => r.correct).length,
      createdAt: "2026-01-01T12:00:00Z",
    };
  };
  const observations = [];
  return {
    observations,
    starts,
    responses,
    attempts,
    async respond(req, pathname) {
      const url = pathname.replace(/^\/api\/v1/, "");
      if (url.endsWith("/cards")) return {pending:false,existing:0,count:1};
      if (url === "/me/events") {
        const batch = req.postDataJSON();
        const allowed = ["id", "action", "at"];
        for (const e of batch.events) {
          if (
            Object.keys(e).some((k) => !allowed.includes(k)) ||
            !Number.isFinite(Date.parse(e.at))
          )
            throw Error("Bad observation");
          observations.push(e);
        }
        return {};
      }
      if (teacher) {
        const group = "5ff531ae-c510-481b-8d0f-49712cc73e19",
          cl = "/classes/" + group;
        if (url === "/auth/login")
          return {
            ...login,
            role: "teacher",
            personId: "staff",
            displayName: "Teacher",
          };
        if (url === "/me") return { agentIdsOnly: true };
        if (url === "/classes") return page([{ ...section, id: group }]);
        if (url === cl + "/learners")
          return page(
            [1, 2].map((i) => ({
              displayName: "Alex Example",
              id: "591b1f64-1ab1-4c4a-ac58-9b8658ef635" + i,
            })),
          );
        if (url === cl + "/attempts" || url === cl + "/assignments")
          return page([]);
        if (url.endsWith("/return-activity"))
          return {
            matchedCount: 1,
            answeredCount: 5,
            returnsObserved: 2,
            data: [
              {
                itemId: "one",
                assignmentId: id,
                submittedAt: "2026-12-27T20:12:13Z",
                editKind: "entry",
                awayMs: 7000,
                editMs: 2100,
                submitMs: 6200,
              },
            ],
          };
      }
      if (admin && url === "/auth/login")
        return {
          ...login,
          displayName: "Demo Admin",
          personId: "staff",
          role: "admin",
        };
      if (url === "/admin/invitations") return {pending:false, data:[]};
      if (url === "/admin/archived-classes") return { data: [] };
      if (url === "/admin/teachers") return page([]);
      if (url.startsWith("/admin/events/")) {
        const agent = url.endsWith("/agents");
        return page([
          {
            id: 1,
            source: "server",
            requestId: taskId,
            personId: taskId,
            action: agent ? "assign" : "session_signal",
            signalKind: agent ? null : "hidden",
            role: agent ? "teacher" : "student",
            agentName: agent ? "Practice coach" : null,
            outcome: 200,
            occurredAt: "2026-12-27T22:32:24.865Z",
          },
        ]);
      }
      if (url === "/auth/session" || url === "/auth/logout") return {};
      if (url === "/auth/oidc") return { enabled: false };
      if (url === "/auth/join") return login;
      if (url === "/classes") return page([section]);
      if (url === "/classes/math/practice") return page([task()]);
      if (url === path) return task();
      if (url === path + "/finish") {
        const { runNumber, blankCount } = req.postDataJSON();
        if (runNumber !== 1 || blankCount !== items.length - responses.length)
          throw Error("Incorrect blank count or run");
        handedIn = true;
        return { finished: true };
      }
      if (url === path + "/start") {
        starts.push(Date.now());
        return task();
      }
      if (url.startsWith(path + "/drafts/")) return { version: 1 };
      if (url === path + "/signals") return {};
      if (url === path + "/responses") {
        const { answer, itemId } = req.postDataJSON();
        const expected = {
          fraction: ["3", "/", "4"],
          one: ["z"],
          two: ["F", "G"],
          three: ["a"],
          four: ["a"],
        }[itemId];
        const attemptNumber = 1 + (attempts.get(itemId) || 0);
        attempts.set(itemId, attemptNumber);
        const correct = hidden
          ? null
          : expected?.length === answer?.length &&
            expected.every((k) => answer.includes(k));
        const res = { itemId, attemptNumber, answer, correct };
        if (attemptNumber === 1) responses.push(res);
        return res;
      }
      throw Error("Unexpected local route " + url);
    },
  };
}
