'use strict';
const {createOpenCode} = require('./opencode.cjs');

function createHarness(id, options) {
  if (id === 'opencode') return createOpenCode(options);
  if (id === 'codex') return require('./codex.cjs').createCodex(options);
  throw new Error('尚未接入的 Agent Runtime。');
}
module.exports={createHarness};
