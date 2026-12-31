import Ajv from "ajv";
import formats from "ajv-formats";
import { fail } from "./core.ts";
import { validateKey } from "./math/index.ts";
import contract from "../../docs/openapi.json" with { type: "json" };
const ajv = new Ajv({
  strict: false,
  ownProperties: true,
  validateFormats: true,
  allErrors: false,
  validateSchema: false,
});
formats(ajv);
const models: Record<string, any> = contract.components.schemas;
ajv.addSchema({ components: contract.components }, "oq");
const validators = new Map<string, any>();
function validate(schema: any, data: any) {
  const key = JSON.stringify(schema);
  let verify = validators.get(key);
  if (!verify) {
    // Keep all references local to our versioned contract.
    const def = JSON.parse(
      key.replaceAll('"#/components/', '"oq#/components/'),
    );
    verify = ajv.compile(def);
    validators.set(key, verify);
  }
  if (!verify(data)) fail(422);
}
function valid(ok: unknown) {
  if (!ok) fail(422);
}
export function validateQuestion(x: any) {
  validate({ $ref: "#/components/schemas/Question" }, x);
  x.grade ??= "Unspecified";
  x.widgets ??= [];
  x.rights ??= "School authored";
  x.standardIds ??= [];
  x.componentIds ??= [];
  x.sourceLabels ??= [];
  valid(
    Boolean(x.standardIds.length || x.componentIds.length) ===
      Boolean(x.release) && x.release !== "variant-labels-v1",
  );
  const cfg = x.config;
  if (x.itemType === "WrittenResponse") {
    valid(
      Number.isInteger(cfg.maxPoints) &&
        typeof x.rubric === "string" &&
        x.rubric.trim().length > 0,
    );
    return x;
  }
  if (["MultipleChoice", "MultipleResponse"].includes(x.itemType)) {
    valid(
      cfg.options &&
        cfg.min >= 1 &&
        cfg.min <= cfg.max &&
        cfg.max <= Object.keys(cfg.options).length &&
        (x.itemType === "MultipleChoice") === (cfg.max === 1) &&
        Object.keys(cfg.options).length >= 2,
    );
  } else if (x.itemType === "Matching") valid(cfg.targets && cfg.options);
  else
    valid(
      cfg.input === "text" ||
        cfg.input === "algebra" ||
        (cfg.forms &&
          typeof cfg.unit === "string" &&
          cfg.unit.length <= 120 &&
          cfg.forms.length <= 4),
    );
  for (const [field, order] of [
    ["options", "order"],
    ["targets", "targetOrder"],
  ]) {
    if (!cfg[field]) continue;
    const keys = Object.keys(cfg[field]);
    valid(
      keys.length >= 1 &&
        keys.length <= 100 &&
        keys.every(
          (k) =>
            k.trim() &&
            k.length <= 64 &&
            cfg[field][k].trim() &&
            cfg[field][k].length <= 1024,
        ),
    );
    cfg[order] ??= keys;
    valid(
      keys.length === cfg[order].length &&
        keys.every((k) => cfg[order].includes(k)),
    );
  }
  try {
    validateKey(x);
  } catch {
    fail(422, "Invalid scoring key");
  }
  return x;
}
function sanitize(value: any, depth = 0) {
  if (depth > 70) fail(422);
  if (typeof value === "string" && value.includes("\0")) fail(422);
  if (typeof value === "object" && value !== null)
    for (const [k, v] of Object.entries(value)) {
      if (
        k === "__proto__" ||
        k === "constructor" ||
        k === "prototype" ||
        k.includes("\0")
      )
        fail(422);
      sanitize(v, depth + 1);
    }
}
export function parameters(
  spec: any,
  req: Request,
  paths: Record<string, any>,
) {
  const search = new URL(req.url).searchParams,
    p = Object.create(null);
  for (const field of spec.parameters ?? []) {
    const k = field.name;
    let v =
      field.in === "header"
        ? req.headers.get(k)
        : field.in === "path"
          ? paths[k]
          : search.get(k);
    const rule = field.schema;
    if (v == null) {
      if (field.required) fail(422);
      p[k] = rule.default ?? null;
      continue;
    }
    const type = rule.type ?? rule.anyOf?.[0]?.type;
    if (type === "integer" && /^-?\d+$/.test(v)) v = Number(v);
    if (type === "boolean" && /^(true|false)$/.test(v)) v = v === "true";
    validate(rule, v);
    p[k] = v;
  }
  return p;
}
export function body(spec: any, x: any) {
  const schema = spec.requestBody?.content?.["application/json"]?.schema;
  if (!schema) return x;
  sanitize(x);
  const kind = schema.$ref?.split("/").pop();
  if (typeof x === "object" && x !== null && !Array.isArray(x)) {
    for (const k of [
      "username",
      "schoolCode",
      "joinCode",
      "title",
      "displayName",
      "agentName",
    ]) {
      if (typeof x[k] === "string") {
        x[k] = x[k].trim();
        if (k === "username" || k === "schoolCode") x[k] = x[k].toLowerCase();
        if (k === "joinCode") x[k] = x[k].toUpperCase();
      }
    }
  }
  validate(schema, x);
  for (const [field, rule] of Object.entries<any>(
    models[kind]?.properties ?? {},
  )) {
    if (
      x[field] === undefined &&
      rule.default !== undefined &&
      rule.default !== null
    )
      x[field] = rule.default;
  }
  for (const field of ["itemIds", "learnerIds", "workingItemIds"])
    if (x[field]) valid(new Set(x[field]).size === x[field].length);
  switch (spec.operationId) {
    case "create_question":
    case "revise_question":
    case "preview_question":
      return validateQuestion(x);
    case "import_collection":
      x.questions.forEach(validateQuestion);
      break;
    case "create_collection":
    case "update_collection":
      x.itemIds ??= [];
      break;
    case "staff_login":
    case "change_password":
      valid(x.password !== x.newPassword);
      break;
    case "learner_login":
      valid((x.pin == null) !== (x.icons == null));
      break;
    case "assign":
      valid(
        !!x.itemIds !== !!x.quizRevisionId &&
          !!x.wholeClass !== !!x.learnerIds &&
          (!x.autoEnroll || x.wholeClass) &&
          (!x.followUpFor || x.learnerIds?.length === 1),
      );
      valid(
        !x.opensAt ||
          !x.closesAt ||
          Date.parse(x.opensAt) < Date.parse(x.closesAt),
      );
      if (x.mode === "assessment")
        valid(
          (x.maxAttempts == null || x.maxAttempts === 1) &&
            x.scoreRelease !== "immediate" && x.answerRelease !== "question",
        );
      break;
    case "edit_assignment":
      valid(
        Object.keys(x).length > 1 &&
          Object.keys(x).every(
            (k) =>
              x[k] !== null || ["dueAt", "opensAt", "closesAt"].includes(k),
          ),
      );
      break;
    case "update_school":
    case "update_person":
      valid(Object.values(x).some((v) => v != null));
      break;
    case "import_case":
      x.package.CFAssociations ??= [];
      break;
  }
  return x;
}
