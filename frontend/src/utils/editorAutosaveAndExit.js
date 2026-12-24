/**
 * Pure helpers for Editor role-based autosave defaults and unsaved-changes exit guard.
 * Zero DOM/browser-asset dependencies so behavior is directly testable in Node.
 */

export function parseStoredAutoSavePreference(raw) {
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return null;
}

/**
 * Resolve initial autosave state for a specific (user, screenplay).
 * - Preserves any valid explicitly stored preference (true/false or "true"/"false").
 * - Applies role-based default ONLY when no valid preference exists:
 *     Owner -> ON (true)
 *     Collaborator / non-Owner -> OFF (false)
 */
export function resolveInitialAutoSave({ role = 'Read-Only', storedValue = null } = {}) {
  const parsed = parseStoredAutoSavePreference(storedValue);
  if (parsed !== null) return parsed;
  return role === 'Owner';
}

export function buildAutoSavePrefKey(userId, scriptId) {
  const uid = String(userId || 'anon').trim() || 'anon';
  const sid = String(scriptId || 'global').trim() || 'global';
  return `scriptora_autosave:${uid}:${sid}`;
}

/**
 * Single authoritative leave guard logic shared by Editor Back, browser Back, and route navigation.
 * Returns true when navigation was intercepted and the confirmation popup was opened.
 */
export function runEditorBeforeLeaveGuard({
  canEdit = false,
  hasUnsavedChanges = false,
  modalOpen = false,
  showModal = () => {},
  proceed = () => {},
} = {}) {
  if (canEdit && hasUnsavedChanges) {
    if (!modalOpen) {
      showModal(proceed);
    }
    return true;
  }
  proceed();
  return false;
}
