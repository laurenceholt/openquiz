import { type Context, missing } from "../core.ts";
import { gradebook, roster } from "./roster.ts";
import { oidc } from "./identity.ts";
import { lti } from "./lti.ts";

export async function integrations(c: Context) {
  switch (c.op) {
    case "import_oneroster":
    case "import_google_classroom":
      return roster(c);
    case "export_oneroster":
      c.a.require("teacher");
      return gradebook(c);
    case "oidc_config":
    case "oidc_start":
    case "oidc_finish":
    case "link_identity":
    case "unlink_identity":
      return oidc(c);
    case "link_lti_resource":
    case "unlink_lti_resource":
      c.a.require("teacher");
      return lti(c);
    case "lti_login":
    case "lti_login_post":
    case "lti_launch":
    case "lti_redeem":
    case "link_lti_student":
    case "unlink_lti_student":
      return lti(c);
    default:
      missing();
  }
}
