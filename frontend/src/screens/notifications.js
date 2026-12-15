import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { showToast } from '../components/toast.js';
import { LOGO_URL } from '../utils/brand.js';
import { setupPopupToggle } from '../utils/popupPosition.js';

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
          <div class="flex items-center justify-between gap-3 pb-2 border-b border-slate-200/70">
            <div class="flex items-center gap-2.5 min-w-0">
              <button aria-label="Back" id="btn-back-notif" data-scriptora-back="true" data-back-fallback="/workspace" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 hover:text-slate-900 transition-colors flex items-center justify-center shrink-0 cursor-pointer" title="Back">
                <span class="material-symbols-outlined text-[18px]">arrow_back</span>
              </button>
              <div class="flex flex-col min-w-0">
                <h1 class="page-heading font-heading font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight truncate">Notifications</h1>
                <p class="text-xs text-slate-500 mt-0.5 truncate">Updates, collaboration and system alerts.</p>
              </div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <button id="btn-notif-recycle-bin" class="px-2.5 py-1.5 text-xs text-slate-600 font-semibold hover:bg-slate-100 rounded-lg active:scale-95 transition-all flex items-center gap-1 cursor-pointer" title="Notifications Recycle Bin">
                <span class="material-symbols-outlined text-[16px]">delete_outline</span>
                <span class="hidden sm:inline">Recycle Bin</span>
              </button>
              <button id="btn-mark-all-read" class="px-2.5 py-1.5 text-xs text-blue-600 font-semibold hover:bg-blue-50 rounded-lg active:scale-95 transition-all flex items-center gap-1 cursor-pointer">
                <span class="material-symbols-outlined text-[16px]">done_all</span>
                <span class="hidden sm:inline">Mark all read</span>
              </button>
            </div>
          </div>
          
          <!-- Top Meta Bar: Filter Tabs & State Simulator -->
          <div class="flex items-center justify-between">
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
          <div class="flex items-center justify-between px-3 py-1.5 rounded-lg bg-slate-100/80 border border-slate-200/70 text-slate-600 text-xs">
            <div class="flex items-center gap-1.5">
              <span class="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse"></span>
              <span class="text-[11px] font-medium">Local Workspace Activity Engine</span>
            </div>
            <span class="text-[10px] font-mono text-slate-400">v4.2.1</span>
          </div>

          <!-- Notification Selection Action Bar (shown only during long-press multi-select) -->
          <div id="notif-selection-bar" class="hidden items-center justify-between gap-2 px-3 py-2 rounded-xl bg-blue-50 border border-blue-200/80 text-xs">
            <div class="flex items-center gap-2">
              <span class="font-bold text-blue-700" id="notif-selection-count">0 selected</span>
              <button id="btn-notif-select-all" class="px-2 py-1 rounded-lg bg-white border border-blue-200 text-blue-700 font-semibold hover:bg-blue-100/50 cursor-pointer">Select All</button>
            </div>
            <div class="flex items-center gap-1.5">
              <button id="btn-notif-bulk-restore" class="hidden px-2.5 py-1 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 cursor-pointer">Restore</button>
              <button id="btn-notif-bulk-delete" class="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer">Move to Bin</button>
              <button id="btn-notif-cancel-select" class="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-600 font-semibold hover:bg-slate-50 cursor-pointer">Cancel</button>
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
  const swipeArmedIds = new Set();

  function updateSelectionBar() {
    const bar = document.getElementById('notif-selection-bar');
    const countEl = document.getElementById('notif-selection-count');
    const bulkRestore = document.getElementById('btn-notif-bulk-restore');
    const bulkDelete = document.getElementById('btn-notif-bulk-delete');
    if (!bar) return;
    if (!selectMode) {
      bar.classList.add('hidden');
      bar.classList.remove('flex');
      return;
    }
    bar.classList.remove('hidden');
    bar.classList.add('flex');
    if (countEl) countEl.textContent = `${selectedIds.size} selected`;
    if (bulkRestore) bulkRestore.classList.toggle('hidden', !showingRecycleBin);
    if (bulkDelete) bulkDelete.textContent = showingRecycleBin ? 'Delete Forever' : 'Move to Bin';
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

      if (trashedNotifications.length === 0) {
        feedContainer.innerHTML = `
          <div class="p-8 bg-white border border-slate-200/80 rounded-2xl flex flex-col items-center text-center gap-2">
            <div class="w-11 h-11 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center">
              <span class="material-symbols-outlined text-2xl">delete_outline</span>
            </div>
            <h3 class="font-bold text-sm text-slate-900">Recycle Bin is empty</h3>
            <p class="text-xs text-slate-500 max-w-xs">Notifications you delete are kept here privately until you restore or permanently remove them.</p>
          </div>
        `;
        updateSelectionBar();
        return;
      }

      feedContainer.innerHTML = `
        <div class="flex items-center justify-between px-1">
          <span class="text-xs font-bold text-slate-500 uppercase tracking-wider">Deleted Notifications (${trashedNotifications.length})</span>
          <span class="text-[11px] text-slate-400">Long-press to select multiple</span>
        </div>
        <div class="flex flex-col gap-2">
          ${trashedNotifications.map(n => {
            const isSel = selectedIds.has(n.id);
            return `
              <div class="notif-trash-row relative flex items-start gap-2.5 p-3 rounded-xl bg-white border ${isSel ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-slate-200/80'} transition-all cursor-pointer select-none" data-id="${escNotif(n.id)}">
                <div class="w-8 h-8 rounded-full ${isSel ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-500'} flex items-center justify-center shrink-0">
                  <span class="material-symbols-outlined text-[16px]">${isSel ? 'check' : 'delete'}</span>
                </div>
                <div class="flex flex-col flex-1 min-w-0">
                  <div class="flex items-baseline justify-between gap-2">
                    <h3 class="text-xs font-bold text-slate-900 truncate">${escNotif(n.title || 'Notification')}</h3>
                    <span class="text-[10px] text-slate-400 shrink-0" title="${escNotif(n.isoTime)}">${escNotif(n.timeLabel)}</span>
                  </div>
                  <p class="text-xs text-slate-600 mt-0.5 line-clamp-2">${escNotif(n.body)}</p>
                  <div class="mt-2 flex items-center gap-2 justify-end">
                    <button class="btn-notif-restore-one px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 text-[11px] font-semibold cursor-pointer" data-id="${escNotif(n.id)}">Restore</button>
                    <button class="btn-notif-perm-delete-one px-2.5 py-1 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100 text-[11px] font-semibold cursor-pointer" data-id="${escNotif(n.id)}">Delete Forever</button>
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
        row.addEventListener('pointerdown', (e) => {
          if (e.target.closest('button')) return;
          longPressed = false;
          pressTimer = setTimeout(() => {
            longPressed = true;
            selectMode = true;
            if (selectedIds.has(id)) selectedIds.delete(id);
            else selectedIds.add(id);
            updateSelectionBar();
            loadData();
          }, 420);
        });
        row.addEventListener('pointerup', () => { if (pressTimer) clearTimeout(pressTimer); });
        row.addEventListener('pointerleave', () => { if (pressTimer) clearTimeout(pressTimer); });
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
          if (res?.error) showToast(res.error, 'error');
          else showToast('Notification restored');
          await store.refreshNotifications().catch(() => {});
          loadData();
        };
      });

      document.querySelectorAll('.btn-notif-perm-delete-one').forEach(btn => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-id');
          const res = await api.permanentlyDeleteTrashedNotifications([id]);
          if (res?.error) showToast(res.error, 'error');
          else showToast('Notification permanently deleted');
          loadData();
        };
      });

      updateSelectionBar();
      return;
    }

    const data = await api.getNotifications();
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
              const isArmed = swipeArmedIds.has(n.id);
              return `
              <div class="notif-row group relative flex items-start gap-2.5 p-3 rounded-xl bg-white border ${isSel ? 'border-blue-500 ring-2 ring-blue-500/20' : isArmed ? 'border-rose-400 bg-rose-50/40' : n.unread ? 'border-l-4 border-l-blue-600 border-slate-200/80 shadow-xs' : 'border-slate-200/60 opacity-85'} hover:shadow-sm transition-all cursor-pointer select-none" data-id="${escNotif(n.id)}" data-route="${escNotif(n.actionRoute)}">
                <div class="w-8 h-8 rounded-full ${isSel ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700'} flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                  ${isSel
                    ? `<span class="material-symbols-outlined text-[16px]">check</span>`
                    : (n.sender.startsWith('icon:') ? `<span class="material-symbols-outlined text-[16px] text-blue-600">${escNotif(n.sender.replace('icon:', ''))}</span>` : escNotif(n.sender))}
                </div>
                <div class="flex flex-col flex-1 min-w-0">
                  <div class="flex items-baseline justify-between gap-2">
                    <h3 class="text-xs font-bold text-slate-900 truncate">${escNotif(n.title || 'Notification')}</h3>
                    <span class="text-[10px] text-slate-400 shrink-0" title="${escNotif(n.isoTime)}">${escNotif(n.time)}</span>
                  </div>
                  <p class="text-[11px] text-slate-600 mt-0.5 line-clamp-2 leading-snug">${escNotif(n.body)}</p>
                  <div class="mt-1.5 flex items-center gap-1.5 flex-wrap">
                    ${(n.tags || []).slice(0, 2).map(t => `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium">${escNotif(t)}</span>`).join('')}
                    ${isArmed
                      ? `<button class="btn-confirm-swipe-delete ml-auto px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-semibold cursor-pointer" data-id="${escNotif(n.id)}">Confirm Move to Bin</button>`
                      : `<span class="text-blue-600 text-[11px] font-semibold ml-auto">${escNotif(n.actionLabel || 'View →')}</span>`}
                  </div>
                </div>
                <div class="flex flex-col items-center gap-1 shrink-0">
                  ${n.unread ? `<div class="w-2 h-2 rounded-full bg-blue-600 mt-1"></div>` : ''}
                  <button class="btn-notif-delete-one opacity-60 group-hover:opacity-100 p-1 rounded-md hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer" data-id="${escNotif(n.id)}" title="Move to Recycle Bin" aria-label="Move to Recycle Bin">
                    <span class="material-symbols-outlined text-[14px]">delete</span>
                  </button>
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

    // Row interactions: click, long-press multi-select, and 2-stage swipe-up soft-delete
    document.querySelectorAll('.notif-row').forEach(row => {
      const id = row.getAttribute('data-id');
      const route = row.getAttribute('data-route');
      let pressTimer = null;
      let longPressed = false;
      let touchStartY = null;

      row.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        longPressed = false;
        touchStartY = e.clientY;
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
        if (touchStartY !== null && Math.abs(e.clientY - touchStartY) > 10 && pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      });

      row.addEventListener('pointerup', async (e) => {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
        if (touchStartY !== null && !longPressed && id) {
          const deltaY = touchStartY - e.clientY;
          if (deltaY > 38) {
            e.stopPropagation();
            if (!swipeArmedIds.has(id)) {
              // Stage 1: arm delete
              swipeArmedIds.add(id);
              showToast('Swipe up again or tap confirm to move to Recycle Bin');
              loadData();
            } else {
              // Stage 2: soft-delete
              swipeArmedIds.delete(id);
              const res = await api.softDeleteNotification(id);
              if (res?.error) showToast(res.error, 'error');
              else showToast('Moved to Recycle Bin');
              await store.refreshNotifications().catch(() => {});
              loadData();
            }
            touchStartY = null;
            return;
          }
        }
        touchStartY = null;
      });

      row.addEventListener('pointerleave', () => {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      });

      row.onclick = async (e) => {
        if (e.target.closest('button') || longPressed) return;
        if (selectMode && id) {
          if (selectedIds.has(id)) selectedIds.delete(id);
          else selectedIds.add(id);
          updateSelectionBar();
          loadData();
          return;
        }
        if (id && swipeArmedIds.has(id)) {
          swipeArmedIds.delete(id);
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

    document.querySelectorAll('.btn-confirm-swipe-delete, .btn-notif-delete-one').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-id');
        if (!id) return;
        swipeArmedIds.delete(id);
        const res = await api.softDeleteNotification(id);
        if (res?.error) showToast(res.error, 'error');
        else showToast('Moved to Recycle Bin');
        await store.refreshNotifications().catch(() => {});
        loadData();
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
      showingRecycleBin = !showingRecycleBin;
      exitSelectMode();
      recycleBtn.classList.toggle('bg-blue-50', showingRecycleBin);
      recycleBtn.classList.toggle('text-blue-700', showingRecycleBin);
      loadData();
    };
  }

  // Selection Bar Actions
  document.getElementById('btn-notif-cancel-select')?.addEventListener('click', () => {
    exitSelectMode();
    loadData();
  });

  document.getElementById('btn-notif-select-all')?.addEventListener('click', () => {
    const pool = showingRecycleBin ? trashedNotifications : notifications;
    pool.forEach(n => { if (n.id) selectedIds.add(n.id); });
    updateSelectionBar();
    loadData();
  });

  document.getElementById('btn-notif-bulk-restore')?.addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const res = await api.restoreTrashedNotifications(ids);
    if (res?.error) showToast(res.error, 'error');
    else showToast(`Restored ${ids.length} notification(s)`);
    exitSelectMode();
    await store.refreshNotifications().catch(() => {});
    loadData();
  });

  document.getElementById('btn-notif-bulk-delete')?.addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const res = showingRecycleBin
      ? await api.permanentlyDeleteTrashedNotifications(ids)
      : await api.trashNotifications(ids);
    if (res?.error) showToast(res.error, 'error');
    else showToast(showingRecycleBin ? `Permanently deleted ${ids.length} notification(s)` : `Moved ${ids.length} notification(s) to Recycle Bin`);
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
