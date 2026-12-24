/**
 * Automated verification for collaboration autosave default OFF,
 * 3-button unsaved-changes exit guard, live canonical sync,
 * and Owner-only export restriction wording across all paths.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name}: ${err.message}`);
  }
}

const EXPECTED_MSG = 'Export is restricted for collaborators. Please ask the screenplay Owner to export.';

test('editor.js defaults autoSaveEnabled to false and never forces true for Editor role', () => {
  const ed = read('frontend/src/screens/editor.js');
  assert.ok(ed.includes('let autoSaveEnabled = false;'));
  assert.ok(!ed.includes("if (currentUserRole === 'Editor') {\n    autoSaveEnabled = true;") && !ed.includes("if (currentUserRole === 'Editor') {\r\n    autoSaveEnabled = true;"));
  assert.ok(ed.includes('scriptora_autosave:${autoSaveUid}:${scriptId}'));
});

test('editor.js implements 3-button unsaved exit popup, beforeunload, and removes silent cleanup save', () => {
  const ed = read('frontend/src/screens/editor.js');
  assert.ok(ed.includes('You have unsaved changes'));
  assert.ok(ed.includes("Your latest screenplay changes haven't been saved. What would you like to do?"));
  assert.ok(ed.includes('btn-unsaved-save'));
  assert.ok(ed.includes('btn-unsaved-dont-save'));
  assert.ok(ed.includes('btn-unsaved-cancel'));
  assert.ok(ed.includes("window.addEventListener('beforeunload', handleBeforeUnload)"));
  assert.ok(ed.includes("window.removeEventListener('beforeunload', handleBeforeUnload)"));
  assert.ok(ed.includes('window.__scriptoraEditorBeforeLeave'));
});

test('router.js intercepts navigation centrally via __scriptoraEditorBeforeLeave', () => {
  const rt = read('frontend/src/router.js');
  assert.ok(rt.includes('window.__scriptoraEditorBeforeLeave'));
  assert.ok(rt.includes('_bypassLeaveGuard'));
});

test('editor.js refreshes canonical screenplay on new official revision without overwriting unsaved edits', () => {
  const ed = read('frontend/src/screens/editor.js');
  assert.ok(ed.includes('prevHistoryFp !== lastHistoryFp') || ed.includes('lastHistoryFp !== prevHistoryFp'));
  assert.ok(ed.includes('api.getScreenplay(scriptId)'));
  assert.ok(ed.includes('Your unsaved edits are preserved.'));
});

test('All export paths enforce Owner-only check and consistent collaborator restriction message', () => {
  const prod = read('backend/app/routes/productionRoutes.js');
  const ed = read('frontend/src/screens/editor.js');
  const brk = read('frontend/src/screens/production/breakdown.js');
  const sch = read('frontend/src/screens/production/schedule.js');
  const sb = read('frontend/src/screens/production/storyboard.js');

  assert.ok(prod.includes(EXPECTED_MSG));
  assert.ok(ed.includes(EXPECTED_MSG));
  assert.ok(brk.includes(EXPECTED_MSG));
  assert.ok(sch.includes(EXPECTED_MSG));
  assert.ok(sb.includes(EXPECTED_MSG));
  assert.ok(brk.includes("perms.role !== 'Owner'"));
  assert.ok(sch.includes("perms.role !== 'Owner'"));
  assert.ok(sb.includes("perms.role !== 'Owner'"));
});

console.log(`\nCOLLAB_AUTOSAVE_EXPORT_SUMMARY: passed=${passed}, failed=${failed}`);
process.exit(failed > 0 ? 1 : 0);
