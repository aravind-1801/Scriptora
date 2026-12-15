import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { showToast } from '../components/toast.js';
import { LOGO_URL } from '../utils/brand.js';
import { setupPopupToggle } from '../utils/popupPosition.js';
import { renderRecycleBinIcon, renderRecycleBinHeader } from '../utils/recycleBinInteractions.js';

function escNotif(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNotifTimestamp(isoOrFallback, fallbackTime = '') {
  if (!isoOrFallback) return fallbackTime || 'Just now';
  const d = new Date(isoOrFallback);
  if (Number.isNaN(d.getTime())) return fallbackTime || String(isoOrFallback);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  if (diffMs >= 0 && diffMs < 60 * 1000) return 'Just now';
  if (diffMs >= 0 && diffMs < 60 * 60 * 1000) return `${Math.floor(diffMs / 60000)}m ago`;
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' · ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function getNotifGroup(isoOrFallback, existingGroup) {
  if (isoOrFallback) {
    const d = new Date(isoOrFallback);
    if (!Number.isNaN(d.getTime())) {
      return d.toDateString() === new Date().toDateString() ? 'today' : 'earlier';
    }
  }
  return existingGroup || 'today';
}

export function renderNotificationsScreen() {
  const userInitials = store.state.currentUser?.initials || (store.state.currentUser?.displayName || store.state.currentUser?.name || store.state.currentUser?.email || 'U').slice(0, 2).toUpperCase();

  return `
    <div class="flex flex-col min-h-screen bg-surface w-full relative">
      ${renderHeader('Notifications', 'Activity')}

      <!-- Main Notifications Stream with contextual subnav bar -->
      <main class="flex-1 flex flex-col relative w-full pt-16 pb-24 bg-surface">
        <div class="flex flex-col w-full max-w-2xl lg:max-w-[1120px] mx-auto px-4 sm:px-6 lg:px-8 pt-1 space-y-4 fade-in">
          
          <!-- Contextual Sub-bar: Back Navigation and Mark All Read Action -->
          <div id="notif-main-header" class="flex items-center justify-between gap-2 sm:gap-3 pb-2 border-b border-slate-200/70">
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
              <button aria-label="Back" id="btn-back-notif" data-scriptora-back="true" data-back-fallback="/workspace" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 hover:text-slate-900 transition-colors flex items-center justify-center shrink-0 cursor-pointer" title="Back">
                <span class="material-symbols-outlined text-[18px]">arrow_back</span>
              </button>
              <div class="flex flex-col min-w-0">
                <h1 class="page-heading font-heading font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight truncate">Notifications</h1>
                <p class="text-xs text-slate-500 mt-0.5 truncate">Updates, collaboration and system alerts.</p>
              </div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <button id="btn-notif-recycle-bin" class="h-8 px-2.5 rounded-full border border-slate-200 bg-white hover:bg-rose-50/70 text-xs font-semibold text-slate-700 active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer" title="Notifications Recycle Bin" aria-label="Notifications Recycle Bin">
                ${renderRecycleBinIcon('w-4 h-4', 'text-red-600')}
                <span id="notif-rb-badge" class="hidden px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold leading-none">0</span>
              </button>
              <button id="btn-mark-all-read" class="px-2.5 py-1.5 text-xs text-blue-600 font-semibold hover:bg-blue-50 rounded-lg active:scale-95 transition-all flex items-center gap-1 cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">done_all</span>
                <span class="hidden sm:inline">Mark all read</span>
              </button>
            </div>
          </div>
          
          <!-- Top Meta Bar: Filter Tabs & State Simulator -->
          <div id="notif-filter-bar" class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <button class="h-8 px-3 rounded-full bg-blue-600 text-white text-xs font-semibold shadow-xs flex items-center gap-1.5 transition-all cursor-pointer" id="filter-all-btn">
                <span>All</span>
                <span class="px-1.5 py-0.2 rounded-full bg-white/20 text-[10px]" id="badge-all-count">0</span>
              </button>
              <button class="h-8 px-3 rounded-full bg-slate-100 text-slate-600 hover:text-slate-900 text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer" id="filter-unread-btn">
                <span>Unread</span>
                <span class="px-1.5 py-0.2 rounded-full bg-blue-600 text-white text-[10px]" id="badge-unread-count">0</span>
              </button>
            </div>

            <!-- State Simulator Dropdown -->
            <div class="relative">
              <button id="btn-toggle-sim" class="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs flex items-center gap-1 transition-colors">
                <span class="material-symbols-outlined text-[15px]">tune</span>
                <span>Simulate</span>
              </button>

              <div id="sim-menu-dropdown" class="hidden absolute right-0 mt-1 w-44 bg-white border border-slate-200 rounded-xl shadow-lg p-1 z-40">
                <button class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-slate-700 hover:bg-slate-50 flex items-center justify-between sim-opt" data-state="normal">
                  <span>Active Feed</span>
                </button>
                <button class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-slate-700 hover:bg-slate-50 flex items-center justify-between sim-opt" data-state="loading">
                  <span>Loading Skeleton</span>
                </button>
                <button class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-slate-700 hover:bg-slate-50 flex items-center justify-between sim-opt" data-state="empty">
                  <span>Empty (Caught Up)</span>
                </button>
                <button class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-slate-700 hover:bg-slate-50 flex items-center justify-between sim-opt" data-state="error">
                  <span>Sync Error State</span>
                </button>
              </div>
            </div>
          </div>

          <!-- Real-time sync feedback telemetry -->
          <div id="notif-telemetry-bar" class="flex items-center justify-between px-3 py-1.5 rounded-lg bg-slate-100/80 border border-slate-200/70 text-slate-600 text-xs">
            <div class="flex items-center gap-1.5">
              <span class="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse"></span>
              <span class="text-[11px] font-medium">Local Workspace Activity Engine</span>
            </div>
            <span class="text-[10px] font-mono text-slate-400">v4.2.1</span>
          </div>

          <!-- Full-Page Recycle Bin Header (shown only in Recycle Bin view) -->
          <div id="notif-rb-header-mount" class="hidden"></div>

          <!-- Notification Selection Action Bar (shown only when >= 1 item selected; max 3 buttons, no Cancel) -->
          <div id="notif-selection-bar" class="hidden flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50/90 border border-slate-200/80 text-xs min-w-0">
            <span class="font-bold text-slate-700 shrink-0" id="notif-selection-count">0 selected</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <button type="button" id="btn-notif-select-all" class="h-8 px-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100 cursor-pointer whitespace-nowrap">Select All</button>
              <button type="button" id="btn-notif-bulk-restore" class="hidden h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap">
                <span class="material-symbols-outlined text-[14px]">restore</span>
                <span>Restore</span>
              </button>
              <button type="button" id="btn-notif-bulk-delete" class="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap">
                <span class="material-symbols-outlined text-[14px]">delete_forever</span>
                <span>Delete</span>
              </button>
            </div>
          </div>

          <!-- Notification Feed Container -->
          <div id="notif-feed-container" class="flex flex-col gap-3">
            <!-- Dynamic Content -->
          </div>

        </div>
      </main>

      ${renderBottomNav('workspace')}
    </div>
  `;
}

export function attachNotificationsEvents(navigate) {
  // Back navigation: go back to previous screen
  const backBtn = document.getElementById('btn-back-notif');
  if (backBtn) {
    backBtn.onclick = () => {
      if (window.scriptoraRouter) {
        window.scriptoraRouter.back('/workspace');
      } else {
        const prev = store.getPreviousRoute('/workspace');
        navigate(prev);
      }
    };
  }

  let filter = 'all';
  let simState = 'normal';
  let notifications = [];
  let trashedNotifications = [];
  let showingRecycleBin = false;
  let selectMode = false;
  const selectedIds = new Set();
  let revealedSwipeId = null;

  function syncChromeForRecycleBin() {
    const mainHeader = document.getElementById('notif-main-header');
    const filterBar = document.getElementById('notif-filter-bar');
    const telemetryBar = document.getElementById('notif-telemetry-bar');
    const rbHeaderMount = document.getElementById('notif-rb-header-mount');
    if (mainHeader) mainHeader.classList.toggle('hidden', showingRecycleBin);
    if (filterBar) filterBar.classList.toggle('hidden', showingRecycleBin);
    if (telemetryBar) telemetryBar.classList.toggle('hidden', showingRecycleBin);
    if (rbHeaderMount) {
      rbHeaderMount.classList.toggle('hidden', !showingRecycleBin);
      if (showingRecycleBin) {
        rbHeaderMount.innerHTML = renderRecycleBinHeader({
          title: 'Recycle Bin',
          subtitle: 'Restore deleted notifications or permanently remove them from your personal inbox.',
          backButtonId: 'btn-notif-rb-back',
          backLabel: 'Back to Notifications',
          countText: `${trashedNotifications.length} deleted notification(s)`
        });
        document.getElementById('btn-notif-rb-back')?.addEventListener('click', () => {
          showingRecycleBin = false;
          exitSelectMode();
          syncChromeForRecycleBin();
          loadData();
        });
      }
    }
  }

  function updateRecycleBinBadge(count) {
    const badge = document.getElementById('notif-rb-badge');
    if (!badge) return;
    const n = Number(count) || 0;
    badge.textContent = String(n);
    badge.classList.toggle('hidden', n <= 0);
  }

  function getVisibleSelectionPool() {
    if (showingRecycleBin) return trashedNotifications;
    return filter === 'unread' ? notifications.filter(n => n.unread) : notifications;
  }

  function updateSelectionBar() {
    const bar = document.getElementById('notif-selection-bar');
    const countEl = document.getElementById('notif-selection-count');
    const selectAllBtn = document.getElementById('btn-notif-select-all');
    const bulkRestore = document.getElementById('btn-notif-bulk-restore');
    const bulkDelete = document.getElementById('btn-notif-bulk-delete');
    if (!bar) return;
    if (selectedIds.size === 0) {
      selectMode = false;
    }
    if (!selectMode || selectedIds.size === 0) {
      bar.classList.add('hidden');
      bar.classList.remove('flex');
      return;
    }
    bar.classList.remove('hidden');
    bar.classList.add('flex');
    if (countEl) countEl.textContent = `${selectedIds.size} selected`;
    const pool = getVisibleSelectionPool();
    const allSelected = pool.length > 0 && pool.every(n => selectedIds.has(n.id));
    if (selectAllBtn) selectAllBtn.textContent = allSelected ? 'Deselect All' : 'Select All';
    if (bulkRestore) {
      bulkRestore.classList.toggle('hidden', !showingRecycleBin);
      bulkRestore.disabled = selectedIds.size === 0;
    }
    if (bulkDelete) {
      bulkDelete.disabled = selectedIds.size === 0;
    }
  }

  function exitSelectMode() {
    selectMode = false;
    selectedIds.clear();
    updateSelectionBar();
  }

  async function loadData() {
    const feedContainer = document.getElementById('notif-feed-container');
    if (!feedContainer) return;

    if (simState === 'loading') {
      feedContainer.innerHTML = `
        <div class="space-y-3 animate-pulse">
          <div class="h-20 bg-slate-100 rounded-xl"></div>
          <div class="h-20 bg-slate-100 rounded-xl"></div>
          <div class="h-20 bg-slate-100 rounded-xl"></div>
        </div>
      `;
      return;
    }

    if (simState === 'error') {
      feedContainer.innerHTML = `
        <div class="p-6 bg-white border border-red-200 rounded-2xl flex flex-col items-center text-center gap-2">
          <span class="material-symbols-outlined text-3xl text-red-500">wifi_off</span>
          <h3 class="font-bold text-sm text-slate-900">Sync Connection Lost</h3>
          <p class="text-xs text-slate-500 max-w-xs">Unable to refresh notification stream. Please check network connection.</p>
          <button id="btn-retry-sync" class="mt-2 px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-semibold shadow-xs hover:bg-blue-700">
            Retry Connection
          </button>
        </div>
      `;
      document.getElementById('btn-retry-sync')?.addEventListener('click', () => {
        simState = 'normal';
        loadData();
      });
      return;
    }

    if (showingRecycleBin) {
      syncChromeForRecycleBin();
      const trashData = await api.getTrashedNotifications();
      if (trashData?.error) {
        feedContainer.innerHTML = `
          <div class="p-6 bg-white border border-rose-200 rounded-2xl flex flex-col items-center text-center gap-2">
            <span class="material-symbols-outlined text-rose-500 text-2xl">cloud_off</span>
            <h3 class="font-bold text-sm text-slate-900">Unable to load Recycle Bin</h3>
            <p class="text-xs text-slate-500 max-w-xs">${escNotif(trashData.error)}</p>
          </div>
        `;
        return;
      }
      const rawTrash = Array.isArray(trashData?.notifications) ? trashData.notifications : [];
      trashedNotifications = rawTrash.map(n => ({
        ...n,
        isoTime: n.deletedAt || n.updatedAt || n.createdAt || '',
        timeLabel: formatNotifTimestamp(n.deletedAt || n.updatedAt || n.createdAt, n.time || ''),
        body: n.body || n.message || ''
      }));
      updateRecycleBinBadge(trashedNotifications.length);
      syncChromeForRecycleBin();

      if (trashedNotifications.length === 0) {
        feedContainer.innerHTML = `
          <div class="p-8 bg-white border border-slate-200/80 rounded-2xl flex flex-col items-center text-center gap-2">
            <div class="w-11 h-11 rounded-xl bg-red-50 text-red-600 border border-red-100 flex items-center justify-center">
              ${renderRecycleBinIcon('w-5 h-5', 'text-red-600')}
            </div>
            <h3 class="font-bold text-sm text-slate-900">Recycle Bin is empty</h3>
            <p class="text-xs text-slate-500 max-w-xs" style="overflow-wrap:anywhere;">Notifications you delete are kept here privately until you restore or permanently remove them.</p>
          </div>
        `;
        updateSelectionBar();
        return;
      }

      feedContainer.innerHTML = `
        <div class="flex items-center justify-between gap-2 flex-wrap px-1">
          <span class="text-[11px] font-semibold text-slate-500">Long-press an item to select multiple</span>
        </div>
        <div class="flex flex-col gap-2">
          ${trashedNotifications.map(n => {
            const isSel = selectedIds.has(n.id);
            return `
              <div class="notif-trash-row relative flex items-start gap-2.5 p-3 rounded-xl bg-white border ${isSel ? 'border-blue-500 bg-blue-50/30 ring-2 ring-blue-500/20' : 'border-slate-200/80'} transition-all cursor-pointer select-none min-w-0" data-id="${escNotif(n.id)}">
                <div class="w-8 h-8 rounded-lg ${isSel ? 'bg-blue-600 text-white' : 'bg-red-50 text-red-600 border border-red-100'} flex items-center justify-center shrink-0">
                  ${isSel ? `<span class="material-symbols-outlined text-[16px]">check</span>` : renderRecycleBinIcon('w-4 h-4', 'text-red-600')}
                </div>
                <div class="flex flex-col flex-1 min-w-0">
                  <div class="flex items-baseline justify-between gap-2 min-w-0">
                    <h3 class="text-xs font-bold text-slate-900 min-w-0" style="overflow-wrap:anywhere;">${escNotif(n.title || 'Notification')}</h3>
                    <span class="text-[10px] text-slate-400 shrink-0" title="${escNotif(n.isoTime)}">${escNotif(n.timeLabel)}</span>
                  </div>
                  <p class="text-xs text-slate-600 mt-0.5 leading-snug" style="overflow-wrap:anywhere;">${escNotif(n.body)}</p>
                  <div class="mt-2.5 flex items-center gap-2 flex-wrap">
                    <button type="button" class="btn-notif-restore-one flex-1 sm:flex-initial px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer" data-id="${escNotif(n.id)}">
                      <span class="material-symbols-outlined text-[14px]">restore</span>
                      <span>Restore</span>
                    </button>
                    <button type="button" class="btn-notif-perm-delete-one flex-1 sm:flex-initial px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer" data-id="${escNotif(n.id)}">
                      <span class="material-symbols-outlined text-[14px]">delete_forever</span>
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;

      document.querySelectorAll('.notif-trash-row').forEach(row => {
        const id = row.getAttribute('data-id');
        let pressTimer = null;
        let longPressed = false;
        let startX = 0;
        let startY = 0;
        const cancelLP = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
        row.addEventListener('pointerdown', (e) => {
          if (e.target.closest('button')) return;
          longPressed = false;
          startX = e.clientX;
          startY = e.clientY;
          pressTimer = setTimeout(() => {
            longPressed = true;
            selectMode = true;
            if (id) {
              if (selectedIds.has(id)) selectedIds.delete(id);
              else selectedIds.add(id);
            }
            updateSelectionBar();
            loadData();
          }, 420);
        });
        row.addEventListener('pointermove', (e) => {
          if (pressTimer && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancelLP();
        });
        row.addEventListener('pointerup', cancelLP);
        row.addEventListener('pointercancel', cancelLP);
        row.addEventListener('pointerleave', cancelLP);
        row.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          if (longPressed) return;
          if (selectMode && id) {
            if (selectedIds.has(id)) selectedIds.delete(id);
            else selectedIds.add(id);
            updateSelectionBar();
            loadData();
          }
        });
      });

      document.querySelectorAll('.btn-notif-restore-one').forEach(btn => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-id');
          const res = await api.restoreTrashedNotifications([id]);
          if (res?.error) { showToast(res.error, 'error'); return; }
          selectedIds.delete(id);
          showToast('Notification restored');
          await store.refreshNotifications().catch(() => {});
          loadData();
        };
      });

      document.querySelectorAll('.btn-notif-perm-delete-one').forEach(btn => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-id');
          if (!confirm('Permanently delete this notification from your Recycle Bin?')) return;
          const res = await api.permanentlyDeleteTrashedNotifications([id]);
          if (res?.error) { showToast(res.error, 'error'); return; }
          selectedIds.delete(id);
          showToast('Notification permanently deleted');
          loadData();
        };
      });

      updateSelectionBar();
      return;
    }

    syncChromeForRecycleBin();
    const data = await api.getNotifications();
    if (typeof data?.trashCount === 'number') {
      updateRecycleBinBadge(data.trashCount);
    }
    if (data?.error) {
      feedContainer.innerHTML = `
        <div class="p-8 bg-white border border-rose-200 rounded-2xl flex flex-col items-center text-center gap-2">
          <span class="material-symbols-outlined text-rose-500 text-2xl">cloud_off</span>
          <h3 class="font-bold text-sm text-slate-900">Unable to load notifications</h3>
          <p class="text-xs text-slate-500 max-w-xs">${escNotif(data.error)}</p>
          <button id="btn-retry-notif" class="mt-2 px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-semibold cursor-pointer">Retry</button>
        </div>
      `;
      document.getElementById('btn-retry-notif')?.addEventListener('click', () => loadData());
      return;
    }
    const rawList = Array.isArray(data?.notifications) ? data.notifications : [];
    notifications = rawList.map(n => {
      const isoTime = n.updatedAt || n.createdAt || '';
      return {
        ...n,
        unread: typeof n.unread === 'boolean' ? n.unread : !n.read,
        sender: n.sender || 'icon:notifications',
        isoTime,
        time: formatNotifTimestamp(isoTime, n.time || n.timestamp || ''),
        body: n.body || n.message || '',
        actionRoute: n.actionRoute || n.route || '',
        group: getNotifGroup(isoTime, n.group)
      };
    });

    const unreadCount = notifications.filter(n => n.unread).length;
    document.getElementById('badge-all-count').textContent = notifications.length;
    document.getElementById('badge-unread-count').textContent = unreadCount;
    store.setState({ unreadNotifications: unreadCount });

    if (simState === 'empty' || notifications.length === 0 || (filter === 'unread' && unreadCount === 0)) {
      feedContainer.innerHTML = `
        <div class="p-8 bg-white border border-slate-200/80 rounded-2xl flex flex-col items-center text-center gap-2 scriptora-empty-enter">
          <div class="w-12 h-12 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
            <span class="material-symbols-outlined text-2xl">check_circle</span>
          </div>
          <h3 class="font-bold text-sm text-slate-900">You’re all caught up!</h3>
          <p class="text-xs text-slate-500 max-w-xs">No pending notifications or requests requiring your review.</p>
        </div>
      `;
      updateSelectionBar();
      return;
    }

    let displayed = notifications;
    if (filter === 'unread') {
      displayed = displayed.filter(n => n.unread);
    }

    const todayItems = displayed.filter(n => n.group === 'today');
    const earlierItems = displayed.filter(n => n.group !== 'today');

    function renderGroup(title, items) {
      if (items.length === 0) return '';
      return `
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center justify-between px-1">
            <h2 class="text-[11px] font-bold text-slate-400 tracking-wider uppercase font-heading">${title}</h2>
          </div>
          <div class="flex flex-col gap-1.5">
            ${items.map(n => {
              const isSel = selectedIds.has(n.id);
              const isRevealed = revealedSwipeId === n.id;
              return `
              <div tabindex="0" class="notif-row relative overflow-hidden rounded-xl border ${isSel ? 'border-blue-500 bg-blue-50/30 ring-2 ring-blue-500/20' : isRevealed ? 'border-rose-300 bg-white' : n.unread ? 'border-l-4 border-l-blue-600 border-slate-200/80 bg-white shadow-xs' : 'border-slate-200/60 bg-white opacity-85'} hover:shadow-sm transition-all cursor-pointer select-none min-w-0" data-id="${escNotif(n.id)}" data-route="${escNotif(n.actionRoute)}">
                <div class="flex items-stretch min-w-0">
                  <div class="flex items-start gap-2.5 p-3 flex-1 min-w-0">
                    <div class="w-8 h-8 rounded-full ${isSel ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700'} flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                      ${isSel
                        ? `<span class="material-symbols-outlined text-[16px]">check</span>`
                        : (n.sender.startsWith('icon:') ? `<span class="material-symbols-outlined text-[16px] text-blue-600">${escNotif(n.sender.replace('icon:', ''))}</span>` : escNotif(n.sender))}
                    </div>
                    <div class="flex flex-col flex-1 min-w-0">
                      <div class="flex items-baseline justify-between gap-2 min-w-0">
                        <h3 class="text-xs font-bold text-slate-900 truncate min-w-0">${escNotif(n.title || 'Notification')}</h3>
                        <span class="text-[10px] text-slate-400 shrink-0" title="${escNotif(n.isoTime)}">${escNotif(n.time)}</span>
                      </div>
                      <p class="text-[11px] text-slate-600 mt-0.5 line-clamp-2 leading-snug" style="overflow-wrap:anywhere;">${escNotif(n.body)}</p>
                      <div class="mt-1.5 flex items-center gap-1.5 flex-wrap">
                        ${(n.tags || []).slice(0, 2).map(t => `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium">${escNotif(t)}</span>`).join('')}
                        ${!isRevealed ? `<span class="text-blue-600 text-[11px] font-semibold ml-auto">${escNotif(n.actionLabel || 'View →')}</span>` : ''}
                      </div>
                    </div>
                    ${n.unread && !isRevealed ? `<div class="w-2 h-2 rounded-full bg-blue-600 shrink-0 mt-1"></div>` : ''}
                  </div>
                  ${isRevealed ? `
                    <button type="button" class="btn-confirm-swipe-delete shrink-0 px-4 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors" data-id="${escNotif(n.id)}" aria-label="Delete notification">
                      <span class="material-symbols-outlined text-[18px]">delete</span>
                      <span>Delete</span>
                    </button>
                  ` : ''}
                </div>
              </div>
            `;
            }).join('')}
          </div>
        </div>
      `;
    }

    feedContainer.innerHTML = renderGroup('Today', todayItems) + renderGroup('Earlier', earlierItems);
    updateSelectionBar();

    async function performSoftDelete(id) {
      revealedSwipeId = null;
      const res = await api.softDeleteNotification(id);
      if (res?.error) {
        showToast(res.error, 'error');
        loadData();
        return;
      }
      selectedIds.delete(id);
      showToast('Moved to Recycle Bin');
      await store.refreshNotifications().catch(() => {});
      loadData();
    }

    // Row interactions: click, long-press multi-select, and 2-stage swipe delete (left/right/up)
    document.querySelectorAll('.notif-row').forEach(row => {
      const id = row.getAttribute('data-id');
      const route = row.getAttribute('data-route');
      let pressTimer = null;
      let longPressed = false;
      let gestureStartX = null;
      let gestureStartY = null;
      let handledSwipe = false;

      const clearPress = () => {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      };

      const resetGesture = () => {
        clearPress();
        gestureStartX = null;
        gestureStartY = null;
      };

      row.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        longPressed = false;
        handledSwipe = false;
        gestureStartX = e.clientX;
        gestureStartY = e.clientY;
        pressTimer = setTimeout(() => {
          longPressed = true;
          revealedSwipeId = null;
          selectMode = true;
          if (id) {
            if (selectedIds.has(id)) selectedIds.delete(id);
            else selectedIds.add(id);
          }
          updateSelectionBar();
          loadData();
        }, 420);
      });

      row.addEventListener('pointermove', (e) => {
        if (gestureStartX === null || gestureStartY === null) return;
        if (Math.hypot(e.clientX - gestureStartX, e.clientY - gestureStartY) > 10) {
          clearPress();
        }
      });

      row.addEventListener('pointerup', async (e) => {
        clearPress();
        if (gestureStartX !== null && gestureStartY !== null && !longPressed && !selectMode && id) {
          const dx = e.clientX - gestureStartX;
          const dy = e.clientY - gestureStartY;
          const isHorizontalSwipe = Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.25;
          const isUpwardSwipe = dy <= -42 && Math.abs(dy) > Math.abs(dx) * 1.3;
          if (isHorizontalSwipe || isUpwardSwipe) {
            handledSwipe = true;
            e.stopPropagation();
            resetGesture();
            if (revealedSwipeId !== id) {
              revealedSwipeId = id;
              loadData();
            } else {
              await performSoftDelete(id);
            }
            return;
          }
        }
        resetGesture();
      });

      row.addEventListener('pointercancel', resetGesture);
      row.addEventListener('pointerleave', clearPress);

      row.addEventListener('keydown', async (e) => {
        if (!id || selectMode) return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          if (revealedSwipeId !== id) {
            revealedSwipeId = id;
            loadData();
          } else {
            await performSoftDelete(id);
          }
        }
      });

      row.onclick = async (e) => {
        if (e.target.closest('button') || longPressed || handledSwipe) {
          handledSwipe = false;
          return;
        }
        if (selectMode && id) {
          if (selectedIds.has(id)) selectedIds.delete(id);
          else selectedIds.add(id);
          updateSelectionBar();
          loadData();
          return;
        }
        if (revealedSwipeId && revealedSwipeId !== id) {
          revealedSwipeId = null;
          loadData();
          return;
        }
        if (id && revealedSwipeId === id) {
          revealedSwipeId = null;
          loadData();
          return;
        }
        if (id) {
          await api.markNotificationRead(id).catch(() => {});
          await store.refreshNotifications().catch(() => {});
        }
        if (route) {
          navigate(route);
        } else {
          loadData();
        }
      };
    });

    document.querySelectorAll('.btn-confirm-swipe-delete').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-id');
        if (!id) return;
        await performSoftDelete(id);
      };
    });
  }

  loadData();

  // Filter Buttons
  const filterAll = document.getElementById('filter-all-btn');
  const filterUnread = document.getElementById('filter-unread-btn');

  if (filterAll) {
    filterAll.onclick = () => {
      filter = 'all';
      filterAll.className = "h-8 px-3 rounded-full bg-blue-600 text-white text-xs font-semibold shadow-xs flex items-center gap-1.5 transition-all cursor-pointer";
      filterUnread.className = "h-8 px-3 rounded-full bg-slate-100 text-slate-600 hover:text-slate-900 text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer";
      loadData();
    };
  }

  if (filterUnread) {
    filterUnread.onclick = () => {
      filter = 'unread';
      filterUnread.className = "h-8 px-3 rounded-full bg-blue-600 text-white text-xs font-semibold shadow-xs flex items-center gap-1.5 transition-all cursor-pointer";
      filterAll.className = "h-8 px-3 rounded-full bg-slate-100 text-slate-600 hover:text-slate-900 text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer";
      loadData();
    };
  }

  // Mark all read
  const markAllBtn = document.getElementById('btn-mark-all-read');
  if (markAllBtn) {
    markAllBtn.onclick = async () => {
      const res = await api.markAllNotificationsRead();
      if (res?.error) {
        showToast(res.error, 'error');
        return;
      }
      await store.refreshNotifications();
      showToast('All notifications marked as read');
      loadData();
    };
  }

  // Recycle Bin Toggle
  const recycleBtn = document.getElementById('btn-notif-recycle-bin');
  if (recycleBtn) {
    recycleBtn.onclick = () => {
      showingRecycleBin = true;
      revealedSwipeId = null;
      exitSelectMode();
      syncChromeForRecycleBin();
      loadData();
    };
  }

  // Selection Bar Actions (Select All / Deselect All, Restore, Delete — no Cancel button)
  document.getElementById('btn-notif-select-all')?.addEventListener('click', () => {
    const pool = getVisibleSelectionPool();
    const allSelected = pool.length > 0 && pool.every(n => selectedIds.has(n.id));
    if (allSelected) {
      selectedIds.clear();
    } else {
      pool.forEach(n => { if (n.id) selectedIds.add(n.id); });
    }
    updateSelectionBar();
    loadData();
  });

  document.getElementById('btn-notif-bulk-restore')?.addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const res = await api.restoreTrashedNotifications(ids);
    if (res?.error) { showToast(res.error, 'error'); return; }
    showToast(`Restored ${ids.length} notification(s)`);
    exitSelectMode();
    await store.refreshNotifications().catch(() => {});
    loadData();
  });

  document.getElementById('btn-notif-bulk-delete')?.addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    if (showingRecycleBin && !confirm(`Permanently delete ${ids.length} selected notification(s) from your Recycle Bin?`)) {
      return;
    }
    const res = showingRecycleBin
      ? await api.permanentlyDeleteTrashedNotifications(ids)
      : await api.trashNotifications(ids);
    if (res?.error) { showToast(res.error, 'error'); return; }
    showToast(showingRecycleBin ? `Permanently deleted ${ids.length} notification(s)` : `Moved ${ids.length} notification(s) to Recycle Bin`);
    exitSelectMode();
    await store.refreshNotifications().catch(() => {});
    loadData();
  });

  // Simulator Menu
  const simToggle = document.getElementById('btn-toggle-sim');
  const simMenu = document.getElementById('sim-menu-dropdown');
  let simMenuHandler = null;
  if (simToggle && simMenu) {
    simMenuHandler = setupPopupToggle(simToggle, simMenu, { placement: 'bottom-end' });
  }

  document.querySelectorAll('.sim-opt').forEach(opt => {
    opt.onclick = () => {
      simState = opt.getAttribute('data-state');
      simMenuHandler?.close();
      loadData();
      showToast(`Simulating ${simState} state`);
    };
  });
}
