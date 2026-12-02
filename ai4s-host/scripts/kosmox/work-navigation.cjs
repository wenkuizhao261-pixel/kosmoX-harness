'use strict';

async function projectEntry(page, projectId) {
  const selector = '[data-project-id="' + projectId + '"]';
  return page.getByTestId('home-project-list').locator(selector)
    .or(page.getByTestId('research-home-canvas').locator(selector))
    .filter({visible: true}).first().click();
}

async function workTools(page, workId, inspectProject) {
  const legacy = page.getByTestId('research-project-canvas');
  const current = page.getByTestId('project-workspace');
  const project = legacy.or(current).filter({visible: true}).first();
  await project.waitFor();
  if (inspectProject) await inspectProject(project);
  const selector = '[data-work-id="' + workId + '"]';
  if (await legacy.isVisible()) {
    await legacy.locator(selector).first().click();
    return;
  }
  const toggle = current.getByTestId('project-board-directory');
  const list = current.getByTestId('project-board-research-list');
  await toggle.click();
  await list.locator(selector).click();
  // Focusing a research topic closes its picker. The existing Work tools
  // are an explicit subsequent action, with their original session semantics.
  await toggle.click();
  await list.getByTestId('project-work-tools').click();
}

module.exports = {projectEntry, workTools};
