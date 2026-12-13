import { prefersReducedMotion } from '../services/theme.js';

/**
 * 1. Connected Progress Stepper
 */
export function renderConnectedStepperHtml(steps = [], activeIndex = 0) {
  if (!Array.isArray(steps) || steps.length === 0) return '';
  return `
    <div class="scriptora-stepper-track" role="progressbar" aria-valuemin="0" aria-valuemax="${steps.length - 1}" aria-valuenow="${Math.max(0, activeIndex)}">
      ${steps.map((label, idx) => {
        const isDone = idx < activeIndex;
        const isCurrent = idx === activeIndex;
        const dotCls = isDone || isCurrent
          ? 'bg-blue-600 text-white border-blue-600'
          : 'bg-slate-100 text-slate-400 border-slate-200';
        const lineHtml = idx < steps.length - 1
          ? `<div class="scriptora-stepper-line ${isDone ? 'is-complete' : ''}"><div class="scriptora-stepper-line-fill"></div></div>`
          : '';
        return `
          <div class="flex items-center">
            <div class="w-6 h-6 rounded-full border text-[10px] font-bold flex items-center justify-center transition-colors duration-200 ${dotCls}" title="${label}">
              ${isDone ? '<span class="material-symbols-outlined text-[13px]">check</span>' : idx + 1}
            </div>
            ${lineHtml}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

/**
 * 2. Skeleton-to-Content Smooth Reveal
 */
export function revealLoadedContent(el) {
  if (!el || prefersReducedMotion()) return;
  el.classList.remove('scriptora-content-reveal');
  void el.offsetWidth;
  el.classList.add('scriptora-content-reveal');
}

/**
 * 4. Elastic Boundary Resistance for bounded scrollable lists
 * Never attaches to document, editor main scroll, or modal overlays.
 */
export function attachElasticScroll(listEl) {
  if (!listEl || listEl.dataset.elasticBound === 'true' || prefersReducedMotion()) return;
  listEl.dataset.elasticBound = 'true';
  listEl.classList.add('scriptora-elastic-list');

  let startY = 0;
  let dragging = false;
  let resetTimer = null;

  const resetTransform = () => {
    listEl.style.transform = '';
    dragging = false;
  };

  listEl.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    startY = e.touches[0].clientY;
    dragging = true;
    if (resetTimer) clearTimeout(resetTimer);
  }, { passive: true });

  listEl.addEventListener('touchmove', (e) => {
    if (!dragging || !e.touches || e.touches.length !== 1) return;
    if (listEl.scrollHeight <= listEl.clientHeight) return;
    const dy = e.touches[0].clientY - startY;
    const atTop = listEl.scrollTop <= 0 && dy > 0;
    const atBottom = listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 1 && dy < 0;
    if (atTop || atBottom) {
      const clamped = Math.max(-18, Math.min(18, dy * 0.18));
      listEl.style.transform = `translate3d(0, ${clamped}px, 0)`;
    } else if (listEl.style.transform) {
      listEl.style.transform = '';
    }
  }, { passive: true });

  listEl.addEventListener('touchend', resetTransform, { passive: true });
  listEl.addEventListener('touchcancel', resetTransform, { passive: true });

  listEl.addEventListener('wheel', (e) => {
    if (listEl.scrollHeight <= listEl.clientHeight) return;
    const atTop = listEl.scrollTop <= 0 && e.deltaY < 0;
    const atBottom = listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 1 && e.deltaY > 0;
    if (!atTop && !atBottom) return;
    const shift = atTop ? Math.min(10, Math.abs(e.deltaY) * 0.1) : -Math.min(10, Math.abs(e.deltaY) * 0.1);
    listEl.style.transform = `translate3d(0, ${shift}px, 0)`;
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = window.setTimeout(resetTransform, 140);
  }, { passive: true });
}

/**
 * 5. Progressive Swipe-to-Action on Workspace Screenplay Rows
 */
export function attachSwipeToAction(wrapperEl, { onOpen, onDelete } = {}) {
  if (!wrapperEl || wrapperEl.dataset.swipeBound === 'true') return;
  wrapperEl.dataset.swipeBound = 'true';

  const fg = wrapperEl.querySelector('.scriptora-swipe-foreground');
  const openBtn = wrapperEl.querySelector('[data-swipe-open]');
  const delBtn = wrapperEl.querySelector('[data-swipe-delete]');
  if (!fg) return;

  let startX = 0;
  let startY = 0;
  let currentOffset = 0;
  let isSwiping = false;
  const maxReveal = 112;

  const setOffset = (px, animate = false) => {
    currentOffset = Math.max(-maxReveal, Math.min(0, px));
    fg.style.transition = animate ? 'transform 220ms cubic-bezier(0.16, 1, 0.3, 1)' : 'none';
    fg.style.transform = currentOffset === 0 ? '' : `translate3d(${currentOffset}px, 0, 0)`;
    wrapperEl.dataset.swipeOpenState = currentOffset <= -56 ? 'open' : 'closed';
  };

  fg.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    isSwiping = false;
  }, { passive: true });

  fg.addEventListener('touchmove', (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!isSwiping && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      isSwiping = true;
    }
    if (isSwiping) {
      const base = wrapperEl.dataset.swipeOpenState === 'open' ? -maxReveal : 0;
      setOffset(base + dx, false);
    }
  }, { passive: true });

  fg.addEventListener('touchend', () => {
    if (!isSwiping) return;
    if (currentOffset <= -52) {
      setOffset(-maxReveal, true);
    } else {
      setOffset(0, true);
    }
    isSwiping = false;
  }, { passive: true });

  fg.addEventListener('touchcancel', () => {
    if (isSwiping) setOffset(0, true);
    isSwiping = false;
  }, { passive: true });

  if (openBtn && typeof onOpen === 'function') {
    openBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setOffset(0, true);
      onOpen();
    });
  }
  if (delBtn && typeof onDelete === 'function') {
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setOffset(0, true);
      onDelete();
    });
  }
}

/**
 * 6. Hold-to-Confirm (1.2s progress fill) for irreversible delete actions.
 * Early release cancels safely. Keyboard Enter/Space still triggers standard confirm flow.
 */
export function attachHoldToConfirm(btnEl, { durationMs = 1200, onConfirm } = {}) {
  if (!btnEl || typeof onConfirm !== 'function' || btnEl.dataset.holdBound === 'true') return;
  btnEl.dataset.holdBound = 'true';
  btnEl.classList.add('scriptora-hold-btn');

  let fillEl = btnEl.querySelector('.scriptora-hold-fill');
  if (!fillEl) {
    fillEl = document.createElement('span');
    fillEl.className = 'scriptora-hold-fill';
    fillEl.setAttribute('aria-hidden', 'true');
    btnEl.prepend(fillEl);
  }

  let holdTimer = null;
  let holdCompleted = false;

  const resetFill = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    fillEl.style.transition = 'transform 140ms ease-out';
    fillEl.style.transform = 'scaleX(0)';
  };

  const startHold = (e) => {
    if (btnEl.disabled) return;
    if (e.button && e.button !== 0) return;
    holdCompleted = false;
    const dur = prefersReducedMotion() ? 150 : durationMs;
    fillEl.style.transition = `transform ${dur}ms linear`;
    requestAnimationFrame(() => {
      fillEl.style.transform = 'scaleX(1)';
    });
    holdTimer = window.setTimeout(() => {
      holdCompleted = true;
      resetFill();
      onConfirm();
    }, dur);
  };

  btnEl.addEventListener('pointerdown', startHold);
  btnEl.addEventListener('pointerup', resetFill);
  btnEl.addEventListener('pointerleave', resetFill);
  btnEl.addEventListener('pointercancel', resetFill);

  // Preserve keyboard accessibility (Enter/Space click without pointer hold)
  btnEl.addEventListener('click', (e) => {
    if (holdCompleted) {
      holdCompleted = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.detail === 0) {
      // Keyboard activation
      onConfirm();
    } else {
      // Normal short mouse click cancels early instead of firing immediately
      e.preventDefault();
      e.stopPropagation();
      resetFill();
    }
  });
}

/**
 * 8. Restrained Completion Particles (300-400ms burst on genuine task completions)
 */
export function triggerCompletionParticles(anchorEl) {
  if (!anchorEl || prefersReducedMotion() || typeof document === 'undefined') return;
  try {
    const rect = anchorEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const colors = ['#2563eb', '#6f9bff', '#3b82f6', '#93c5fd', '#22c55e', '#60a5fa'];
    const count = 8;

    for (let i = 0; i < count; i++) {
      const dot = document.createElement('span');
      dot.className = 'scriptora-particle-dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.style.left = `${cx}px`;
      dot.style.top = `${cy}px`;
      dot.style.backgroundColor = colors[i % colors.length];
      dot.style.opacity = '1';
      document.body.appendChild(dot);

      const angle = (Math.PI * 2 * i) / count + (Math.random() * 0.35 - 0.175);
      const distance = 24 + Math.random() * 18;
      const dx = Math.cos(angle) * distance;
      const dy = Math.sin(angle) * distance - 6;

      requestAnimationFrame(() => {
        dot.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.4)`;
        dot.style.opacity = '0';
      });

      window.setTimeout(() => {
        try { dot.remove(); } catch (_) {}
      }, 380);
    }
  } catch (_) {}
}

/**
 * 10. Animated Empty State (220ms)
 */
export function animateEmptyState(el) {
  if (!el || prefersReducedMotion()) return;
  el.classList.remove('scriptora-empty-enter');
  void el.offsetWidth;
  el.classList.add('scriptora-empty-enter');
}
