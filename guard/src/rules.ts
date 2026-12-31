export const duration = (minutes: unknown) => {
  if (minutes !== 1 && minutes !== 5 && minutes !== 15 && minutes !== 30)
    throw new Error("Choose a focus duration.");
  return minutes * 60000;
};
export function quizRules(tabId: number, url: string) {
  const origin = new URL(url).origin;
  if (!Number.isInteger(tabId) || tabId < 0 || !/^https?:\/\//.test(origin))
    throw new Error("Invalid quiz tab.");
  const scope = { tabIds: [tabId], resourceTypes: ["main_frame" as const] };
  // Match the complete origin including its port. Subdomains receive no exception.
  return [
    {
      id: 1,
      priority: 1,
      action: { type: "block" as const },
      condition: { ...scope, regexFilter: "^https?://" },
    },
    {
      id: 2,
      priority: 2,
      action: { type: "allow" as const },
      condition: { ...scope, urlFilter: "|" + origin + "/" },
    },
  ];
}
