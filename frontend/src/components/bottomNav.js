const CHAT_ACTIVE_CLASSES = 'bg-blue-600 text-white ring-4 ring-blue-100/90 border border-blue-500 shadow-[0_6px_16px_rgba(37,99,235,0.35)] scale-105';
const CHAT_INACTIVE_CLASSES = 'bg-white text-blue-600 ring-4 ring-surface/95 border border-blue-200/90 shadow-[0_4px_12px_rgba(33,81,218,0.14),0_1px_3px_rgba(0,0,0,0.04)] hover:bg-blue-50/80 hover:border-blue-300 hover:shadow-[0_6px_16px_rgba(33,81,218,0.20)] hover:-translate-y-4 active:scale-95 active:bg-blue-100';

function normalizeActiveTab(activeTab = 'workspace') {
  if (activeTab === 'ai-chat') return 'chat';
  if (activeTab === 'pre-production') return 'production';
  return activeTab;
}

function renderTabLink({ id, href, tabKey, icon, label, ariaLabel, isActive }) {
  return `
    <a href="${href}" data-nav-tab="${tabKey}" class="nav-tab-item flex flex-col items-center justify-center min-w-0 px-0.5 min-h-[44px] transition-colors ${isActive ? 'is-active text-primary font-semibold' : 'text-slate-500 hover:text-slate-800'}" id="${id}" aria-label="${ariaLabel || label}" title="${ariaLabel || label}"${isActive ? ' aria-current="page"' : ''}>
      <span class="material-symbols-outlined nav-tab-icon text-[22px]">${icon}</span>
      <span class="nav-tab-label text-[9px] sm:text-[10px] font-medium leading-[1.25] whitespace-nowrap text-center">${label}</span>
    </a>
  `;
}

export function renderBottomNav(activeTab = 'workspace') {
  const norm = normalizeActiveTab(activeTab);
  const isChat = norm === 'chat';

  return `
    <nav class="fixed bottom-0 left-0 right-0 w-full z-40 pb-safe bg-surface/90 backdrop-blur-xl shadow-[0_-1px_8px_rgba(0,0,0,0.04)] border-t border-surface-container-high/60 overflow-visible select-none" data-global-bottom-nav="true" id="scriptora-bottom-nav">
      <div class="h-14 px-1 sm:px-3 grid grid-cols-5 items-center max-w-lg mx-auto relative overflow-visible">

        ${renderTabLink({ id: 'nav-tab-workspace', href: '/workspace', tabKey: 'workspace', icon: 'description', label: 'Workspace', isActive: norm === 'workspace' })}

        ${renderTabLink({ id: 'nav-tab-intelligence', href: '/intelligence', tabKey: 'intelligence', icon: 'insights', label: 'Intelligence', isActive: norm === 'intelligence' })}

        <!-- 3. Floating Center AI Chat Button (Raised rounded-square, symbol-only, SCRIPTORA light-blue palette) -->
        <div class="flex items-center justify-center relative h-full overflow-visible">
          <a
            href="/chat"
            class="group relative flex items-center justify-center w-12 h-12 rounded-[16px] -translate-y-3.5 transition-all duration-200 select-none ${isChat ? CHAT_ACTIVE_CLASSES : CHAT_INACTIVE_CLASSES} focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-400"
            id="nav-tab-chat"
            aria-label="AI Chat"
            title="AI Chat — Universal Assistant"${isChat ? ' aria-current="page"' : ''}
          >
            <span class="material-symbols-outlined text-[23px] transition-transform group-hover:scale-105" ${isChat ? 'style="font-variation-settings: \'FILL\' 1;"' : ''}>chat_bubble</span>
          </a>
        </div>

        ${renderTabLink({ id: 'nav-tab-production', href: '/production', tabKey: 'production', icon: 'movie_creation', label: 'Production', ariaLabel: 'Pre-Production', isActive: norm === 'production' })}

        ${renderTabLink({ id: 'nav-tab-profile', href: '/profile', tabKey: 'profile', icon: 'account_circle', label: 'Profile', isActive: norm === 'profile' })}

      </div>
    </nav>
  `;
}

export function updateBottomNav(activeTab = 'workspace') {
  const navEl = document.getElementById('scriptora-bottom-nav');
  if (!navEl) return false;
  const norm = normalizeActiveTab(activeTab);

  navEl.querySelectorAll('.nav-tab-item[data-nav-tab]').forEach(tabEl => {
    const key = tabEl.getAttribute('data-nav-tab');
    const wasActive = tabEl.classList.contains('is-active');
    const isNowActive = key === norm;

    tabEl.classList.toggle('is-active', isNowActive);
    tabEl.classList.toggle('text-primary', isNowActive);
    tabEl.classList.toggle('font-semibold', isNowActive);
    tabEl.classList.toggle('text-slate-500', !isNowActive);
    tabEl.classList.toggle('hover:text-slate-800', !isNowActive);

    if (isNowActive) {
      tabEl.setAttribute('aria-current', 'page');
      if (!wasActive) {
        tabEl.classList.remove('is-just-selected');
        void tabEl.offsetWidth;
        tabEl.classList.add('is-just-selected');
      }
    } else {
      tabEl.removeAttribute('aria-current');
      tabEl.classList.remove('is-just-selected');
    }
  });

  const chatBtn = document.getElementById('nav-tab-chat');
  if (chatBtn) {
    const isChat = norm === 'chat';
    chatBtn.className = `group relative flex items-center justify-center w-12 h-12 rounded-[16px] -translate-y-3.5 transition-all duration-200 select-none ${isChat ? CHAT_ACTIVE_CLASSES : CHAT_INACTIVE_CLASSES} focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-400`;
    if (isChat) chatBtn.setAttribute('aria-current', 'page');
    else chatBtn.removeAttribute('aria-current');
    const chatIcon = chatBtn.querySelector('.material-symbols-outlined');
    if (chatIcon) {
      chatIcon.style.fontVariationSettings = isChat ? "'FILL' 1" : '';
    }
  }

  return true;
}
