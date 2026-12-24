/**
 * Regression & behavioral tests for:
 * 1. Role-based autosave defaults (Owner ON, Collaborator OFF) & per-user/per-screenplay persistence
 * 2. Local-mode & hosted-mode autosave preference restoration
 * 3. Unified 3-button unsaved-changes exit popup across Back button, browser/phone Back, and route navigation
 * 4. Canonical live sync & Owner-only export enforcement
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveInitialAutoSave,
  parseStoredAutoSavePreference,
  buildAutoSavePrefKey,
  runEditorBeforeLeaveGuard,
} from '../../frontend/src/utils/editorAutosaveAndExit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

const editorJs = fs.readFileSync(path.join(rootDir, 'frontend/src/screens/editor.js'), 'utf8');
const routerJs = fs.readFileSync(path.join(rootDir, 'frontend/src/router.js'), 'utf8');
const localRepoJs = fs.readFileSync(path.join(rootDir, 'frontend/src/services/localRepository.js'), 'utf8');
const prodRoutesJs = fs.readFileSync(path.join(rootDir, 'backend/app/routes/productionRoutes.js'), 'utf8');
const breakdownJs = fs.readFileSync(path.join(rootDir, 'frontend/src/screens/production/breakdown.js'), 'utf8');
const scheduleJs = fs.readFileSync(path.join(rootDir, 'frontend/src/screens/production/schedule.js'), 'utf8');
const storyboardJs = fs.readFileSync(path.join(rootDir, 'frontend/src/screens/production/storyboard.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}: ${err.message}`);
    failed++;
  }
}

check('Role-based autosave defaults: Owner ON, Collaborator OFF when no preference exists', () => {
  assert.equal(resolveInitialAutoSave({ role: 'Owner', storedValue: null }), true);
  assert.equal(resolveInitialAutoSave({ role: 'Owner', storedValue: undefined }), true);
  assert.equal(resolveInitialAutoSave({ role: 'Owner', storedValue: 'invalid' }), true);
  assert.equal(resolveInitialAutoSave({ role: 'Editor', storedValue: null }), false);
  assert.equal(resolveInitialAutoSave({ role: 'Editor', storedValue: undefined }), false);
  assert.equal(resolveInitialAutoSave({ role: 'Editor', storedValue: 'invalid' }), false);
  assert.equal(resolveInitialAutoSave({ role: 'Viewer', storedValue: null }), false);
});

check('Stored autosave preferences always survive reopening for Owner and Collaborator', () => {
  assert.equal(resolveInitialAutoSave({ role: 'Owner', storedValue: true }), true);
  assert.equal(resolveInitialAutoSave({ role: 'Owner', storedValue: 'true' }), true);
  assert.equal(resolveInitialAutoSave({ role: 'Owner', storedValue: false }), false);
  assert.equal(resolveInitialAutoSave({ role: 'Owner', storedValue: 'false' }), false);
  assert.equal(resolveInitialAutoSave({ role: 'Editor', storedValue: true }), true);
  assert.equal(resolveInitialAutoSave({ role: 'Editor', storedValue: 'true' }), true);
  assert.equal(resolveInitialAutoSave({ role: 'Editor', storedValue: false }), false);
  assert.equal(resolveInitialAutoSave({ role: 'Editor', storedValue: 'false' }), false);
  assert.equal(parseStoredAutoSavePreference('legacy-garbage'), null);
});

check('Autosave preference keys are isolated per user and per screenplay', () => {
  const k1 = buildAutoSavePrefKey('u1', 's1');
  const k2 = buildAutoSavePrefKey('u2', 's1');
  const k3 = buildAutoSavePrefKey('u1', 's2');
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k2, k3);
});

check('Local-mode and hosted-mode editor initialization both restore persisted per-script preferences', () => {
  assert.ok(localRepoJs.includes('export function getCachedAutoSaveForScript'), 'localRepository must expose getCachedAutoSaveForScript');
  assert.ok(localRepoJs.includes('export async function getAutoSavePreferenceForScript'), 'localRepository must expose getAutoSavePreferenceForScript');
  assert.ok(localRepoJs.includes('export async function setAutoSavePreferenceForScript'), 'localRepository must expose setAutoSavePreferenceForScript');
  assert.ok(editorJs.includes('resolveInitialAutoSave({ role: currentUserRole, storedValue:'), 'editor.js must use resolveInitialAutoSave');
  assert.ok(editorJs.includes('localRepo.getCachedAutoSaveForScript(autoSaveUid, scriptId)'), 'local mode must restore cached per-script pref');
  assert.ok(editorJs.includes('localRepo.setAutoSavePreferenceForScript(uid, sid, autoSaveEnabled)'), 'local mode toggle must persist per-script pref');
  assert.ok(editorJs.includes('localStorage.setItem(buildAutoSavePrefKey(uid, sid), String(autoSaveEnabled))'), 'hosted mode toggle must persist per-script pref');
});

check('runEditorBeforeLeaveGuard intercepts unsaved edits, prevents duplicate modals, and passes cleanly when clean', () => {
  let modalCalls = 0;
  let proceedCalls = 0;

  // Unsaved edits -> opens popup, does NOT proceed
  const intercepted = runEditorBeforeLeaveGuard({
    canEdit: true,
    hasUnsavedChanges: true,
    modalOpen: false,
    showModal: () => { modalCalls++; },
    proceed: () => { proceedCalls++; },
  });
  assert.equal(intercepted, true);
  assert.equal(modalCalls, 1);
  assert.equal(proceedCalls, 0);

  // Multiple Back events while modal open -> no duplicate modal
  const dup = runEditorBeforeLeaveGuard({
    canEdit: true,
    hasUnsavedChanges: true,
    modalOpen: true,
    showModal: () => { modalCalls++; },
    proceed: () => { proceedCalls++; },
  });
  assert.equal(dup, true);
  assert.equal(modalCalls, 1);
  assert.equal(proceedCalls, 0);

  // Clean editor -> no popup, proceeds immediately
  const clean = runEditorBeforeLeaveGuard({
    canEdit: true,
    hasUnsavedChanges: false,
    modalOpen: false,
    showModal: () => { modalCalls++; },
    proceed: () => { proceedCalls++; },
  });
  assert.equal(clean, false);
  assert.equal(modalCalls, 1);
  assert.equal(proceedCalls, 1);

  // Read-only viewer -> never blocked
  const ro = runEditorBeforeLeaveGuard({
    canEdit: false,
    hasUnsavedChanges: true,
    modalOpen: false,
    showModal: () => { modalCalls++; },
    proceed: () => { proceedCalls++; },
  });
  assert.equal(ro, false);
  assert.equal(proceedCalls, 2);
});

check('Editor Back handler, browser/phone popstate, and router navigate all share __scriptoraEditorBeforeLeave (zero silent save)', () => {
  assert.ok(!editorJs.includes('if (hasUnsavedChanges) {\r\n      performSave(false);\r\n    }') && !editorJs.includes('if (hasUnsavedChanges) {\n      performSave(false);\n    }'), 'Must NOT silently call performSave(false) in Back handler');
  assert.ok(editorJs.includes('btn-unsaved-save'), 'Must keep Save button');
  assert.ok(editorJs.includes('btn-unsaved-dont-save'), 'Must keep Don\'t Save button');
  assert.ok(editorJs.includes('btn-unsaved-cancel'), 'Must keep Cancel button');
  assert.ok(editorJs.includes('window.__scriptoraEditorBeforeLeave = (proceed) =>'), 'Must register central beforeLeave guard');
  assert.ok(editorJs.includes('window.__scriptoraEditorPopstate = (_ev, poppedDest = null) =>'), 'Must handle popstate with popped destination');
  assert.ok(editorJs.includes('window.history.pushState({ ...(window.history.state || {}), scriptoraPath: `/editor/${scriptId}` }, \'\', editorHashUrl)'), 'Popstate must restore editor URL so Cancel keeps history intact');
  assert.ok(editorJs.includes('window.__scriptoraEditorPopstate = null;'), 'Cleanup must clear popstate hook');
  assert.ok(routerJs.includes('window.__scriptoraEditorPopstate(e, this.getCurrentLocation())'), 'router.js must pass popped destination to editor popstate hook');
  assert.ok(routerJs.includes('typeof window.__scriptoraEditorBeforeLeave === \'function\''), 'router.js navigate must consult beforeLeave guard');
});

check('Save waits for completion & stays open on error; Cancel preserves edits; Don\'t Save discards unsaved session flag', () => {
  assert.ok(editorJs.includes('const res = await performSave(true);'), 'Save button must await performSave(true)');
  assert.ok(editorJs.includes('if (res && res.success !== false && !hasUnsavedChanges)'), 'Save must navigate ONLY on confirmed success');
  assert.ok(editorJs.includes('errBox.classList.remove(\'hidden\')'), 'Save failure must show error and stay open');
  assert.ok(editorJs.includes('overlay.querySelector(\'#btn-unsaved-cancel\').onclick = () => cleanupModal()'), 'Cancel must close modal without navigating or saving');
  assert.ok(editorJs.includes('hasUnsavedChanges = false;\r\n      clearTimeout(saveDebounceTimer);\r\n      cleanupModal();\r\n      onProceed();') || editorJs.includes('hasUnsavedChanges = false;\n      clearTimeout(saveDebounceTimer);\n      cleanupModal();\n      onProceed();'), 'Don\'t Save must clear unsaved state and proceed');
});

check('All export paths enforce Owner-only check and consistent collaborator restriction message', () => {
  const msg = 'Export is restricted for collaborators. Please ask the screenplay Owner to export.';
  assert.ok(prodRoutesJs.includes(msg) && prodRoutesJs.includes("checkScriptAccess(user, scriptId, 'Owner')"));
  assert.ok(editorJs.includes(msg));
  assert.ok(breakdownJs.includes(msg));
  assert.ok(scheduleJs.includes(msg));
  assert.ok(storyboardJs.includes(msg));
});

console.log(`\nCOLLAB_AUTOSAVE_EXPORT_SUMMARY: passed=${passed}, failed=${failed}`);
if (failed > 0) process.exit(1);
