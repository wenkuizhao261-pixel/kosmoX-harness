"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

module.exports = async function verifyWorkState({
  page,
  profile,
  python,
  output,
}) {
  const project = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("create_project", {
      name: "Work state comparison",
    }),
  );
  assert.ok(
    fs
      .realpathSync(project.path)
      .toLowerCase()
      .startsWith(fs.realpathSync(profile).toLowerCase() + path.sep),
  );
  const seed = `import sys
from pathlib import Path
from kosmox import service
repo=Path(sys.argv[1]); w=service.dispatch(repo,"work.create",{"title":"Reference comparison"})["work_id"]
def call(op,**args): return service.dispatch(repo,op,dict(work_id=w,**args))
file=repo/"reference.json";file.write_text('{"offset":0.125,"unit":"mm"}',encoding="utf-8")
m=call("material.attach",path=str(file))
call("work.commit",expected_revision=0,request_id="initial",changes=[
    dict(kind="question",id="sensitivity",text="Does spacing affect the result?",status="open"),
    dict(kind="result",id="table",text="A calibrated reference is available.",status="adopted",evidence=[
        dict(kind="material",material_id=m["material_id"],revision=m["revision"],locator="$.offset")]),
    dict(kind="decision",id="baseline",text="Use the calibrated reference.",status="proposed"),
    dict(kind="action",id="repeat",text="Repeat the sensitivity check.",status="decided")])
call("work.commit",expected_revision=1,request_id="blocked",changes=[
    dict(kind="action",id="repeat",text="Repeat the sensitivity check.",status="blocked",blocked_by="Awaiting an independent scan.")])
print(w)`;
  const result = spawnSync(python, ["-I", "-B", "-c", seed, project.path], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  const work = result.stdout.trim();
  async function enterFromHome() {
    await page.goto(new URL("/", page.url()).href);
    await page
      .getByTestId("research-home-canvas")
      .locator('[data-project-id="' + project.id + '"]')
      .click();
    await page
      .getByTestId("research-project-canvas")
      .locator('[data-work-id="' + work + '"]')
      .click();
    const host = page
      .getByTestId("work-view-workspace")
      .filter({ visible: true })
      .first();
    const state = host.getByTestId("work-state");
    // Revisiting restores the Work view. New layouts start with the native board.
    await state.or(host.getByTestId("dim0-work-canvas")).first().waitFor();
    if (!(await state.isVisible())) {
      const board = host.getByTestId("dim0-work-canvas").frameLocator("iframe");
      await board
        .getByTestId("work-board-index")
        .getByRole("button", { name: /工作状态|Work state/i })
        .click();
    }
    await state.waitFor();
    return state;
  }
  const state = await enterFromHome();
  await state
    .getByText("Does spacing affect the result?", { exact: true })
    .waitFor();
  await state.getByText(/Awaiting an independent scan/).waitFor();
  await state.getByRole("button", { name: /reference\.json/ }).click();
  await state.getByText("0.125", { exact: true }).waitFor();
  await page.screenshot({
    path: path.join(output, "01-work-state-evidence.png"),
  });
  await state
    .getByRole("button", { name: /采纳决定|Accept decision/i })
    .click();
  await state.getByText(/第 3 版|Revision 3/i).waitFor();
  await state.getByText(/^(已接受|Accepted)$/i).waitFor();
  const revisited = await enterFromHome();
  await revisited.getByText(/第 3 版|Revision 3/i).waitFor();
  await revisited.getByText(/^(已接受|Accepted)$/i).waitFor();
  await page.screenshot({
    path: path.join(output, "02-work-state-accepted.png"),
  });
  const before = await page.evaluate(
    ([projectId, workId]) =>
      window.__TAURI_INTERNALS__.invoke("project_work_state", {
        projectId,
        workId,
        revision: 2,
      }),
    [project.id, work],
  );
  assert.equal(
    before.items.find((item) => item.id === "baseline").status,
    "proposed",
  );
};
