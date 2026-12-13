/**
 * SCRIPTORA Shared Overlay & Popup Positioning Engine
 * Robust, viewport-aware positioning for modals, dropdowns, popovers, and contextual menus.
 *
 * Core Guarantees:
 * 1. Modals are portaled directly to #scriptora-modal-portal on document.body,
 *    preventing parent containers, animations (e.g. .fade-in) or transforms from clipping,
 *    offsetting, or breaking fixed viewport coordinates.
 * 2. Positioned in the current visible viewport using flex centering and margin:auto,
 *    ensuring the dialog opens right in front of the user regardless of how far the page is scrolled.
 * 3. Self-healing, non-destructive scroll locking keeps the background at its exact scroll position
 *    without jumping or resetting to the top.
 * 4. Dropdowns, autocomplete panels, and contextual menus are placed relative to their trigger
 *    using getBoundingClientRect(), automatically flipping above if space below is limited,
 *    and clamping within the visible viewport bounds.
 */

/**
 * Get or create the top-level portal element on document.body for modals.
 * Guarantees zero interference from parent transforms or overflow rules.
 */
export function getModalPortal() {
  let portal = document.getElementById('scriptora-modal-portal');
  if (!portal) {
    portal = document.createElement('div');
    portal.id = 'scriptora-modal-portal';
    document.body.appendChild(portal);
  }
  return portal;
}

/**
 * Move a modal overlay element into the top-level portal container.
 * Always appends to the portal so that newly opened/focused modals are brought to the top of the DOM order.
 */
export function portalModal(overlayEl) {
  if (!overlayEl) return;
  const portal = getModalPortal();
  portal.appendChild(overlayEl);
}

/**
 * Active modal stack tracker for robust nested modal layering, z-index hierarchy,
 * backdrop dimming, and reverse navigation.
 */
export const activeModalStack = [];
const modalTriggerMap = new WeakMap();
const BASE_MODAL_Z_INDEX = 10000;
const Z_INDEX_STEP = 50;

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let modalKeyListenerBound = false;
function ensureModalKeyHandler() {
  if (modalKeyListenerBound || typeof document === 'undefined') return;
  modalKeyListenerBound = true;
  document.addEventListener('keydown', (e) => {
    pruneDetachedModals();
    if (activeModalStack.length === 0) return;
    const topModal = activeModalStack[activeModalStack.length - 1];
    if (!topModal || topModal.classList.contains('hidden')) return;

    if (e.key === 'Escape') {
      const closeBtn = topModal.querySelector('[aria-label="Close"], .btn-close, [id*="close"], [id*="cancel"]');
      if (closeBtn) {
        e.preventDefault();
        closeBtn.click();
      } else {
        closeModal(topModal);
      }
      return;
    }

    if (e.key === 'Tab') {
      const focusables = [...topModal.querySelectorAll(FOCUSABLE_SELECTOR)].filter(el => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
}

export function getActiveModalStack() {
  return [...activeModalStack];
}

/**
 * Self-healing scroll lock updater. Checks if any modal is currently visible
 * and applies or removes the scroll lock classes accordingly.
 */
export function pruneDetachedModals() {
  for (let i = activeModalStack.length - 1; i >= 0; i--) {
    const el = activeModalStack[i];
    if (!el || !el.isConnected || el.classList?.contains('hidden')) {
      activeModalStack.splice(i, 1);
    }
  }
}

export function updateBodyScrollLock() {
  pruneDetachedModals();
  const anyVisible = activeModalStack.length > 0 || !!document.querySelector(
    '#scriptora-modal-portal .scriptora-modal-overlay:not(.hidden), .scriptora-modal-overlay:not(.hidden)'
  );
  if (anyVisible) {
    document.documentElement.classList.add('scriptora-modal-open');
    document.body.classList.add('scriptora-modal-open');
  } else {
    document.documentElement.classList.remove('scriptora-modal-open');
    document.body.classList.remove('scriptora-modal-open');
  }
}

/**
 * Lock background page scroll without changing scroll position.
 */
export function lockBodyScroll() {
  document.documentElement?.classList.add('scriptora-modal-open');
  document.body?.classList.add('scriptora-modal-open');
}

/**
 * Unlock background page scroll.
 */
export function unlockBodyScroll() {
  updateBodyScrollLock();
}

/**
 * Open a modal overlay: portals it to the top of the DOM, layers its z-index
 * above all active parent modals, locks scroll, and manages focus.
 */
export function openModal(overlayEl) {
  if (!overlayEl) return;
  ensureModalKeyHandler();
  if (document.activeElement && !overlayEl.contains(document.activeElement)) {
    modalTriggerMap.set(overlayEl, document.activeElement);
  }
  overlayEl.setAttribute('role', 'dialog');
  overlayEl.setAttribute('aria-modal', 'true');
  portalModal(overlayEl);

  // Manage active modal stack
  const existingIdx = activeModalStack.indexOf(overlayEl);
  if (existingIdx !== -1) {
    activeModalStack.splice(existingIdx, 1);
  }
  activeModalStack.push(overlayEl);

  // Calculate dynamic progressive z-index (Base: 10000, Level 1: 10050, Level 2: 10100...)
  const stackLevel = activeModalStack.length - 1;
  const targetZ = BASE_MODAL_Z_INDEX + (stackLevel * Z_INDEX_STEP);
  overlayEl.style.setProperty('z-index', String(targetZ), 'important');

  overlayEl.classList.remove('hidden');
  overlayEl.classList.add('flex');
  lockBodyScroll();

  // Reset internal scroll position of the overlay and body/card so it starts at top
  overlayEl.scrollTop = 0;
  const card = overlayEl.querySelector('.scriptora-modal-card');
  if (card) {
    card.scrollTop = 0;
    const modalBody = card.querySelector('.scriptora-modal-body, .overflow-y-auto');
    if (modalBody) modalBody.scrollTop = 0;
  }

  // Focus management: focus first sensible interactive element in the newly opened modal
  requestAnimationFrame(() => {
    const focusTarget = overlayEl.querySelector('input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])');
    if (focusTarget && document.activeElement && !overlayEl.contains(document.activeElement)) {
      focusTarget.focus({ preventScroll: true });
    }
  });
}

/**
 * Close a modal overlay: hides it, pops it from the active stack, clears inline z-index,
 * and restores focus and foreground state to the previous parent modal.
 */
export function closeModal(overlayEl) {
  if (!overlayEl) return;
  if (!overlayEl.classList.contains('hidden')) {
    overlayEl.classList.add('hidden');
    overlayEl.classList.remove('flex');
  }

  // Remove from active modal stack
  const idx = activeModalStack.indexOf(overlayEl);
  if (idx !== -1) {
    activeModalStack.splice(idx, 1);
  }
  overlayEl.style.removeProperty('z-index');

  // If there are parent modals remaining in the stack, restore focus to the top active modal
  if (activeModalStack.length > 0) {
    const parentModal = activeModalStack[activeModalStack.length - 1];
    requestAnimationFrame(() => {
      if (parentModal && !parentModal.classList.contains('hidden')) {
        const parentFocus = parentModal.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), button:not([disabled])');
        if (parentFocus && document.activeElement && !parentModal.contains(document.activeElement)) {
          parentFocus.focus({ preventScroll: true });
        }
      }
    });
  } else {
    const triggerEl = modalTriggerMap.get(overlayEl);
    if (triggerEl && triggerEl.isConnected && typeof triggerEl.focus === 'function') {
      requestAnimationFrame(() => triggerEl.focus({ preventScroll: true }));
    }
  }

  updateBodyScrollLock();
}

/**
 * Calculate viewport-aware popup coordinates avoiding clipping by headers,
 * nav bars, and screen edges. Automatically flips above trigger if space below is limited.
 */
export function calculatePopupPosition(triggerEl, popupEl, options = {}) {
  if (!triggerEl || !popupEl) return null;

  const {
    placement = 'auto', // 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'auto'
    offset = 4,
    boundaryMargin = 8,
    preferPosition = 'bottom' // 'bottom' | 'top'
  } = options;

  const triggerRect = triggerEl.getBoundingClientRect();

  // Visual viewport metrics (crucial on mobile when virtual keyboard is open)
  const vv = window.visualViewport;
  const viewportWidth = vv ? vv.width : window.innerWidth;
  const viewportHeight = vv ? vv.height : window.innerHeight;
  const viewportTop = vv ? vv.offsetTop : 0;
  const viewportLeft = vv ? vv.offsetLeft : 0;

  // Check if trigger is inside an active modal overlay
  const isInsideModal = !!triggerEl.closest('.scriptora-modal-overlay');

  let topBound = viewportTop + boundaryMargin;
  let bottomBound = viewportTop + viewportHeight - boundaryMargin;

  // If outside a modal, respect persistent global header and bottom nav boundaries
  if (!isInsideModal) {
    const globalHeader = document.getElementById('editor-fixed-header') ||
                         document.getElementById('scriptora-global-header') ||
                         document.querySelector('header[data-global-header="true"]');
    const headerBottom = globalHeader && !globalHeader.classList.contains('hidden')
      ? globalHeader.getBoundingClientRect().bottom
      : (viewportTop + 56);

    const globalNav = document.getElementById('scriptora-global-nav') ||
                      document.getElementById('scriptora-bottom-nav') ||
                      document.querySelector('nav[data-global-bottom-nav="true"]');
    const navTop = globalNav && !globalNav.classList.contains('hidden')
      ? globalNav.getBoundingClientRect().top
      : (viewportTop + viewportHeight);

    topBound = Math.max(topBound, headerBottom + 4);
    bottomBound = Math.min(bottomBound, navTop - 4);
  }

  // Measure popup (ensure rendered/measured)
  const popupWidth = popupEl.offsetWidth || 200;
  const popupHeight = popupEl.offsetHeight || 160;

  // Space calculations
  const spaceBelow = bottomBound - triggerRect.bottom - offset;
  const spaceAbove = triggerRect.top - topBound - offset;

  // Determine vertical placement
  let placeTop = false;
  if (placement.startsWith('top')) {
    placeTop = spaceAbove >= popupHeight || spaceAbove > spaceBelow;
  } else if (placement.startsWith('bottom')) {
    placeTop = spaceBelow < popupHeight && spaceAbove > spaceBelow;
  } else {
    // 'auto'
    if (preferPosition === 'top') {
      placeTop = spaceAbove >= popupHeight || spaceAbove > spaceBelow;
    } else {
      placeTop = spaceBelow < popupHeight && spaceAbove > spaceBelow;
    }
  }

  // Calculate top coordinate & maxHeight
  let top;
  let maxHeight;
  if (placeTop) {
    maxHeight = Math.max(90, Math.min(popupHeight, spaceAbove));
    top = triggerRect.top - maxHeight - offset;
  } else {
    maxHeight = Math.max(90, Math.min(popupHeight, spaceBelow));
    top = triggerRect.bottom + offset;
  }

  // Clamp top to viewport bounds
  top = Math.max(topBound, Math.min(bottomBound - maxHeight, top));

  // Determine horizontal placement
  let left;
  const isRightAligned = placement.endsWith('end') || (triggerRect.left + popupWidth > viewportWidth - boundaryMargin);

  if (isRightAligned) {
    left = triggerRect.right - popupWidth;
  } else {
    left = triggerRect.left;
  }

  // Clamp left to viewport bounds
  left = Math.max(viewportLeft + boundaryMargin, Math.min(viewportLeft + viewportWidth - popupWidth - boundaryMargin, left));

  return {
    top: Math.round(top),
    left: Math.round(left),
    maxHeight: Math.round(maxHeight),
    width: Math.min(popupWidth, viewportWidth - 2 * boundaryMargin),
    placement: placeTop ? 'top' : 'bottom'
  };
}

/**
 * Apply calculated position directly to a fixed popup element.
 */
export function positionPopup(triggerEl, popupEl, options = {}) {
  if (!triggerEl || !popupEl) return;

  if (options.portal === false) {
    if (options.zIndex) {
      popupEl.style.zIndex = options.zIndex;
    }
    return;
  }

  const isInsideModal = !!triggerEl.closest('.scriptora-modal-overlay');

  // Reparent to portal or document.body to avoid clipping by scrolling/overflow containers
  const targetParent = isInsideModal ? getModalPortal() : document.body;
  if (popupEl.parentElement !== targetParent) {
    targetParent.appendChild(popupEl);
  }

  // Ensure element is visible enough to measure
  const wasHidden = popupEl.classList.contains('hidden');
  if (wasHidden) {
    popupEl.style.visibility = 'hidden';
    popupEl.classList.remove('hidden');
  }

  popupEl.style.position = 'fixed';
  popupEl.style.zIndex = options.zIndex || (isInsideModal ? '10000' : '120');

  const coords = calculatePopupPosition(triggerEl, popupEl, options);
  if (coords) {
    popupEl.style.top = `${coords.top}px`;
    popupEl.style.left = `${coords.left}px`;
    if (options.matchWidth) {
      popupEl.style.width = `${triggerEl.offsetWidth}px`;
    }
    popupEl.style.maxHeight = `${coords.maxHeight}px`;
    popupEl.style.overflowY = 'auto';
  }

  if (wasHidden) {
    popupEl.style.visibility = '';
  }
}

/**
 * Helper to bind a trigger and popup with auto-closing on outside click
 * and auto-repositioning on scroll / resize.
 */
export function setupPopupToggle(triggerEl, popupEl, options = {}) {
  if (!triggerEl || !popupEl) return;

  popupEl.classList.add('scriptora-popup');
  popupEl.setAttribute('data-scriptora-popup', 'true');

  const update = () => {
    if (!popupEl.classList.contains('hidden') && options.portal !== false) {
      positionPopup(triggerEl, popupEl, options);
    }
  };

  const open = () => {
    popupEl.classList.remove('hidden');
    if (options.portal !== false) {
      positionPopup(triggerEl, popupEl, options);
    }
    if (typeof options.onOpen === 'function') {
      options.onOpen();
    }
  };

  const close = () => {
    popupEl.classList.add('hidden');
    if (typeof options.onClose === 'function') {
      options.onClose();
    }
  };

  const toggle = () => {
    if (popupEl.classList.contains('hidden')) {
      open();
    } else {
      close();
    }
  };

  // Bind click listener on trigger element
  const onTriggerClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggle();
  };

  if (triggerEl.__scriptoraPopupToggleHandler) {
    triggerEl.removeEventListener('click', triggerEl.__scriptoraPopupToggleHandler);
  }
  triggerEl.__scriptoraPopupToggleHandler = onTriggerClick;
  triggerEl.addEventListener('click', onTriggerClick);

  // Close on click outside
  const onDocClick = (e) => {
    if (popupEl.classList.contains('hidden')) return;
    if (!triggerEl.contains(e.target) && !popupEl.contains(e.target)) {
      close();
    }
  };

  // Close on Escape key
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !popupEl.classList.contains('hidden')) {
      close();
    }
  };

  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('scroll', update, { passive: true, capture: true });
  window.addEventListener('resize', update, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', update, { passive: true });
    window.visualViewport.addEventListener('scroll', update, { passive: true });
  }

  return {
    open,
    close,
    toggle,
    update,
    destroy: () => {
      triggerEl.removeEventListener('click', onTriggerClick);
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    }
  };
}

/**
 * Standard SCRIPTORA Modal Initializer
 * Wires up portal placement, background scroll lock, backdrop click,
 * escape key closing, and scroll preservation.
 */
export function setupModal(overlayEl, options = {}) {
  if (!overlayEl) return null;

  portalModal(overlayEl);
  overlayEl.classList.add('scriptora-modal-overlay');
  const card = overlayEl.querySelector('.scriptora-modal-card') || overlayEl.firstElementChild;
  if (card) {
    card.classList.add('scriptora-modal-card');
  }

  const { closeSelectors = [], onClose = null, onOpen = null } = options;

  const open = () => {
    openModal(overlayEl);
    if (typeof onOpen === 'function') onOpen();
  };

  const close = () => {
    closeModal(overlayEl);
    if (typeof onClose === 'function') onClose();
  };

  // Close when clicking directly on the backdrop outside the card
  overlayEl.addEventListener('click', (e) => {
    if (e.target === overlayEl) {
      close();
    }
  });

  // Wire close buttons
  closeSelectors.forEach(sel => {
    const btn = typeof sel === 'string' ? overlayEl.querySelector(sel) : sel;
    if (btn) btn.addEventListener('click', close);
  });

  return { open, close };
}

// Global delegated listeners for modal backdrop click, Escape key, and auto-portaling
if (typeof document !== 'undefined') {
  // 1. Delegated backdrop click
  document.addEventListener('click', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('scriptora-modal-overlay')) {
      closeModal(e.target);
    }
  });

  // 2. Escape key to close topmost modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (activeModalStack.length > 0) {
        closeModal(activeModalStack[activeModalStack.length - 1]);
        return;
      }
      const openModals = Array.from(document.querySelectorAll(
        '#scriptora-modal-portal .scriptora-modal-overlay:not(.hidden), .scriptora-modal-overlay:not(.hidden)'
      ));
      if (openModals.length > 0) {
        closeModal(openModals[openModals.length - 1]);
      }
    }
  });

  // 3. MutationObserver to automatically portal any modal overlay that is displayed
  const initModalObserver = () => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
          const target = mutation.target;
          if (target && target.classList && target.classList.contains('scriptora-modal-overlay')) {
            if (!target.classList.contains('hidden')) {
              if (!activeModalStack.includes(target)) {
                activeModalStack.push(target);
                const stackLevel = activeModalStack.length - 1;
                const targetZ = BASE_MODAL_Z_INDEX + (stackLevel * Z_INDEX_STEP);
                target.style.setProperty('z-index', String(targetZ), 'important');
              }
              portalModal(target);
              updateBodyScrollLock();
            } else {
              const idx = activeModalStack.indexOf(target);
              if (idx !== -1) {
                activeModalStack.splice(idx, 1);
              }
              target.style.removeProperty('z-index');
              updateBodyScrollLock();
            }
          }
        }
      }
    });

    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
      subtree: true
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initModalObserver);
  } else {
    initModalObserver();
  }
}
