// Started by TestAIPosterIntegration against a synthetic database and mock AI.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

async function main() {
  const [base, member] = process.argv.slice(2);
  assert.equal(new URL(base).hostname, "127.0.0.1");
  const browser = await chromium.launch({
    executablePath: process.env.EIR_TEST_BROWSER,
  });
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        timezoneId: "America/Los_Angeles",
      });
      if (width === 390)
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "canShare", {
            value: ({ files }) => files?.[0]?.type === "image/png",
          });
          Object.defineProperty(navigator, "share", {
            value: async ({ files }) => {
              window.sharedBytes = files[0].size;
            },
          });
        });
      const params = new URLSearchParams({
        period: "all",
        zoom_from: "2026-01-01T16:00:00Z",
        zoom_to: "2026-01-02T15:59:59Z",
      });
      if (width !== 390) params.set("member_id", member);
      await page.goto(base + "/?" + params);
      await page.getByRole("button", { name: "AI 生图分享" }).click();
      const dlg = page.getByRole("dialog");
      const generate = dlg.getByRole("button", { name: "生成分享图" });
      if (width === 390) {
        assert(await generate.isDisabled());
        await dlg.getByLabel("成员", { exact: true }).selectOption(member);
      } else {
        assert.equal(
          await dlg.getByLabel("成员", { exact: true }).inputValue(),
          member,
        );
        await dlg.getByLabel("画布尺寸").selectOption("square");
      }
      assert.deepEqual(
        await dlg.locator("label:has(input:checked)").allTextContents(),
        ["体重", "体脂率", "BMI"],
      );
      for (const name of ["血压", "腰围", "心率"])
        await dlg.getByLabel(name, { exact: true }).check();
      const pending = page.waitForRequest((r) =>
        r.url().endsWith("/ai/analysis"),
      );
      await generate.click();
      const body = (await pending).postDataJSON();
      assert.equal(body.member_id, member);
      assert.equal(Date.parse(body.from), Date.parse(params.get("zoom_from")));
      assert.equal(Date.parse(body.to), Date.parse(params.get("zoom_to")) + 1);
      const img = dlg.getByAltText("生成的健康手记分享图");
      await img.waitFor({ timeout: 20000 }).catch(async (e) => {
        throw new Error((await dlg.innerText()) + " " + e.message);
      });
      const download = page.waitForEvent("download");
      await dlg.getByRole("link", { name: "下载 PNG" }).click();
      const png = await fs.readFile(await (await download).path());
      assert.equal(png.subarray(1, 4).toString(), "PNG");
      if (process.env.EIR_TEST_POSTER_DIR)
        await fs.writeFile(
          require("node:path").join(
            process.env.EIR_TEST_POSTER_DIR,
            "poster-" + width + ".png",
          ),
          png,
        );
      assert.deepEqual(
        [png.readUInt32BE(16), png.readUInt32BE(20)],
        width === 390 ? [1179, 2556] : [1024, 1024],
      );
      if (width === 390) {
        await dlg.getByRole("button", { name: "分享图片" }).click();
        assert.equal(await page.evaluate(() => window.sharedBytes), png.length);
      }
      assert(await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
