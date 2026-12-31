import { checkInput as requireMath } from "./exact.ts";
import {
  latexNode as parseMath,
  renderText as parseText,
} from "../../../examples/tour/latex.js";

export { isMathSubject } from "../../../examples/tour/latex.js";

type Node = [string, Record<string, string>, ...(Node | string)[]];
export function latexNode(raw: string, display = false): Node {
  return parseMath(raw, display, requireMath);
}
export function renderText(
  text: string,
  stackFractions = true,
): (string | Node)[] {
  return parseText(text, stackFractions, requireMath);
}
