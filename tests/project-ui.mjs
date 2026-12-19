import { execFileSync } from "node:child_process";
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
export async function projectUI({ page, invoke, root, dialog, probe }) {
  const title = page.getByLabel("Project title"),
    btn = (name) => page.getByRole("button", { name, exact: true }),
    item = (name) => page.getByRole("menuitem", { name, exact: false });
  const clip = page.locator(".nle-clip.picture").first();
  await clip.click({ button: "right" });
  await item("Disable clip").click();
  await expect(clip).toHaveClass(/disabled-clip/);
  await page.keyboard.press("Shift+E");
  await expect(clip).not.toHaveClass(/disabled-clip/);
  await clip.click({ button: "right" });
  await item("Create compound clip").click();
  const group = page.getByLabel("Select clip Compound clip");
  await expect(group).toHaveCount(1);
  await group.dblclick();
  await expect(btn("Parent timeline")).toBeVisible();
  await btn("Parent timeline").click();
  await group.click();
  await btn("Expand compound clip").click();
  await expect(group).toHaveCount(0);
  await expect.poll(async()=> (await invoke("load_project")).project.tracks.flatMap(t=>t.clips).some(c=>c.compound)).toBe(false);
  await clip.click({ button: "right" });
  const expected = await clip.getAttribute("aria-label");
  const project = (await invoke("load_project")).project;
  const selected = project.tracks
    .flatMap((t) => t.clips)
    .find((c) => "Select clip " + (c.text ?? c.name) === expected);
  await item("Export selected clips").click();
  await expect(page.getByRole("dialog")).toContainText("selection");
  const file = join(root, "selected-range.mp4");
  await btn("Choose file and export").click();
  dialog(file);
  await expect(page.getByRole("dialog")).toContainText("Saved to " + file, {
    timeout: 180000,
  });
  const seconds = Number(
    execFileSync(
      probe,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=nw=1:nk=1",
        file,
      ],
      { encoding: "utf8", windowsHide: true },
    ),
  );
  assert.ok(
    Math.abs(seconds - selected.duration / project.fps) < 0.09,
    "selected clip duration " + seconds,
  );
  await page.getByLabel("Close export").click();
  const original = (await invoke("load_project")).project.name;
  await title.click();
  await btn("Duplicate").click();
  await page.getByLabel("Project name").fill("Portable copy");
  await btn("Duplicate project").click();
  await expect(title).toHaveText("Portable copy");
  await title.click();
  await btn("Project settings").click();
  await page.getByRole("dialog").getByLabel("Canvas").selectOption("custom");
  await page.getByLabel("Width").fill("803");
  await page.getByLabel("Height").fill("601");
  await page.getByLabel("Project FPS").fill("23.976");
  await btn("Save changes").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const prior = (await invoke("load_project")).project;
  assert.equal(prior.fps, 23.976);
  const zip = join(root, "verified.mortar.zip");
  await title.click();
  await btn("Export portable project (.mortar.zip)").click();
  dialog(zip);
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 45000 });
  await title.click();
  await btn("Import portable project").click();
  dialog(zip);
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 90000 });
  const imported = (await invoke("load_project")).project;
  assert.deepEqual(
    imported.assets.map((a) => a.name),
    prior.assets.map((a) => a.name),
  );
  assert.equal(imported.width, 803);
  assert.notEqual(imported.projectId, prior.projectId);
  assert.ok(
    imported.assets.every((a) => !prior.assets.some((b) => b.id === a.id)),
  );
  await title.click();
  await btn(original).click();
  await expect(title).toHaveText(original);
  const old = structuredClone(prior);
  delete old.schemaVersion;
  old.version = 2;
  old.name = "Legacy transfer";
  old.aspect = "16:9";
  old.fps = 30;
  old.assets = [];
  old.transitions = [];
  for (const t of old.tracks) t.clips = [];
  const path = join(root, "legacy.mortar");
  const bytes = JSON.stringify(old);
  await writeFile(path, bytes);
  await title.click();
  await btn("Open project file").click();
  dialog(path);
  await expect(title).toHaveText(old.name);
  assert.equal(await readFile(path + ".pre-v04.bak", "utf8"), bytes);
  assert.equal((await invoke("load_project")).project.schemaVersion, 4);
  console.log(
    "PASS physical clip menu, compound expansion, selected-range MP4, project switcher, custom settings, portable media roundtrip, legacy backup",
  );
}
