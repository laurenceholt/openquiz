// Keep test hosts inert. A school opts in to exact origins when building the extension.
export function schoolMatches(value = "https://quiz.example,https://demo.quiz.example,https://school.example") {
  const origins = value.split(",").map((s) => s.trim());
  return [...new Set(origins)].map((origin) => {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || url.port || origin.includes("*")) {
      throw new Error("Use an exact HTTPS school origin without a path, wildcard or port.");
    }
    return origin + "/*";
  });
}
