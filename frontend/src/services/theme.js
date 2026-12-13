const APPEARANCE_STORAGE_KEY = 'scriptora_appearance';
const LEGACY_THEME_STORAGE_KEY = 'scriptora_theme';

let systemMediaQuery = null;
let systemListenerAttached = false;

export function normalizeAppearance(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'dark') return 'Dark';
  if (raw === 'system') return 'System';
  return 'Light';
}

export function getStoredAppearance() {
  try {
    const saved = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (saved) return normalizeAppearance(saved);
    const legacy = localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (legacy) return normalizeAppearance(legacy);
  } catch (_) {}
  return 'Light';
}

export function resolveEffectiveTheme(appearance) {
  const norm = normalizeAppearance(appearance);
  if (norm === 'Dark') return 'dark';
  if (norm === 'System') {
    try {
      if (typeof window !== 'undefined' && window.matchMedia) {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
    } catch (_) {}
    return 'light';
  }
  return 'light';
}

export function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_) {
    return false;
  }
}

function applyDomTheme(normAppearance, effectiveTheme) {
  const root = document.documentElement;
  if (!root) return;
  root.classList.toggle('dark', effectiveTheme === 'dark');
  root.setAttribute('data-theme', effectiveTheme);
  root.setAttribute('data-appearance', normAppearance);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', effectiveTheme === 'dark' ? '#121417' : '#f9f9f8');
  }

  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, normAppearance);
    localStorage.setItem(LEGACY_THEME_STORAGE_KEY, effectiveTheme);
  } catch (_) {}
}

function runFallbackReveal(origin, nextEffectiveTheme) {
  try {
    const x = Number.isFinite(origin?.x) ? origin.x : window.innerWidth - 56;
    const y = Number.isFinite(origin?.y) ? origin.y : 28;
    const maxRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );
    const overlay = document.createElement('div');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.className = 'scriptora-theme-reveal-overlay';
    overlay.style.cssText = `
      position: fixed;
      inset: 0;
      z-index: 9998;
      pointer-events: none;
      background: ${nextEffectiveTheme === 'dark' ? 'rgba(18, 20, 23, 0.22)' : 'rgba(249, 249, 248, 0.22)'};
      clip-path: circle(0px at ${x}px ${y}px);
      transition: clip-path 220ms cubic-bezier(0.16, 1, 0.3, 1), opacity 220ms ease;
      opacity: 1;
    `;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => {
      overlay.style.clipPath = `circle(${Math.ceil(maxRadius)}px at ${x}px ${y}px)`;
      overlay.style.opacity = '0';
    });
    window.setTimeout(() => {
      try { overlay.remove(); } catch (_) {}
    }, 240);
  } catch (_) {}
}

export function applyTheme(appearance, options = {}) {
  const norm = normalizeAppearance(appearance);
  const nextEffective = resolveEffectiveTheme(norm);
  const prevEffective = document.documentElement?.classList.contains('dark') ? 'dark' : 'light';
  const shouldAnimate = Boolean(options.animate) && !prefersReducedMotion() && prevEffective !== nextEffective;

  if (!shouldAnimate) {
    applyDomTheme(norm, nextEffective);
    return { appearance: norm, effectiveTheme: nextEffective };
  }

  const x = Number.isFinite(options.origin?.x) ? options.origin.x : window.innerWidth - 56;
  const y = Number.isFinite(options.origin?.y) ? options.origin.y : 28;
  const maxRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  );

  if (typeof document.startViewTransition === 'function') {
    try {
      const transition = document.startViewTransition(() => {
        applyDomTheme(norm, nextEffective);
      });
      transition.ready.then(() => {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${Math.ceil(maxRadius)}px at ${x}px ${y}px)`
            ]
          },
          {
            duration: 220,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            pseudoElement: '::view-transition-new(root)'
          }
        );
      }).catch(() => {});
      return { appearance: norm, effectiveTheme: nextEffective };
    } catch (_) {
      // Fallback below
    }
  }

  applyDomTheme(norm, nextEffective);
  runFallbackReveal({ x, y }, nextEffective);
  return { appearance: norm, effectiveTheme: nextEffective };
}

export function initSystemThemeListener(getAppearanceFn) {
  if (typeof window === 'undefined' || !window.matchMedia || systemListenerAttached) return;
  systemMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => {
    const current = typeof getAppearanceFn === 'function' ? normalizeAppearance(getAppearanceFn()) : getStoredAppearance();
    if (current === 'System') {
      applyTheme('System', { animate: false });
      window.dispatchEvent(new CustomEvent('scriptora-theme-changed', {
        detail: { appearance: 'System', effectiveTheme: resolveEffectiveTheme('System') }
      }));
    }
  };
  if (typeof systemMediaQuery.addEventListener === 'function') {
    systemMediaQuery.addEventListener('change', handler);
  } else if (typeof systemMediaQuery.addListener === 'function') {
    systemMediaQuery.addListener(handler);
  }
  systemListenerAttached = true;
}
