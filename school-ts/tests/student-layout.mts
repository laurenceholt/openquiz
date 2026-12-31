// Use saved school questions so both the stored layout and the teacher's
// plain-text question list are exercised, rather than hand-built MathML.
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";

async function painted(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
}

export async function checkBrackets(container: Locator, where: string) {
  const fraction = container.locator("mfrac").first();
  await fraction.waitFor();
  await painted(container.page());
  const enclosed = await fraction.evaluate((frac) => {
    const box = frac.getBoundingClientRect();
    const fences = [frac.previousElementSibling, frac.nextElementSibling];
    return fences.every((fence, i) => {
      if (fence?.textContent !== (i ? ")" : "(")) return false;
      const rect = fence.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.top <= box.top + 1 &&
        rect.bottom >= box.bottom - 1
      );
    });
  });
  assert.ok(enclosed, where + " should enclose the stacked fraction");
}

export async function checkWrittenSubmit(page: Page) {
  const field = page.locator("textarea[name=writing]");
  const preview = page.locator(".stepsPreview mfrac");
  const button = page.getByRole("button", {
    name: "Submit answer",
    exact: true,
  });
  await field.waitFor();
  for (const width of [1024, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    for (const value of ["", "4x − 12 = 20\n4x = 32\nx = 32/4 = 8"]) {
      await field.fill(value);
      await preview.waitFor({ state: value ? "visible" : "hidden" });
      await painted(page);
      const offset = await page.evaluate(() => window.scrollY);
      const box = await button.boundingBox();
      assert.equal(offset, 0);
      assert.ok(
        box && box.y >= 0 && box.y + box.height <= 768,
        width +
          "px, " +
          (value ? "three lines" : "empty") +
          ", Submit bottom " +
          (box && box.y + box.height),
      );
      assert.ok(
        await field.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      );
    }
  }
}
