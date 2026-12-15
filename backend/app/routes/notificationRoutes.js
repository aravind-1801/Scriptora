import * as authService from '../auth/authService.js';
import {
  db,
  persistNotificationsState,
  getUserSettings,
  updateUserSettings,
  getNotificationsForUser
} from '../models/db.js';
import { sendJson, sendError, readBody, getAuthUser } from '../utils/http.js';

export async function handleNotificationRoutes({ req, res, pathname, method }) {
  // 7. NOTIFICATIONS (Strictly per-user isolated + personal Recycle Bin)
  if (pathname === '/notifications' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const all = getNotificationsForUser(user);
    const active = all.filter(n => !n.deletedAt);
    const trashed = all.filter(n => Boolean(n.deletedAt));
    sendJson(res, 200, {
      notifications: active,
      unreadCount: active.filter(n => !n.read).length,
      trashCount: trashed.length
    });
    return true;
  }

  if (pathname === '/notifications/trash' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const all = getNotificationsForUser(user);
    const trashed = all
      .filter(n => Boolean(n.deletedAt))
      .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')));
    sendJson(res, 200, { notifications: trashed });
    return true;
  }

  if (pathname === '/notifications/trash' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
    const list = getNotificationsForUser(user);
    const nowIso = new Date().toISOString();
    let moved = 0;
    for (const n of list) {
      if (ids.includes(String(n.id)) && !n.deletedAt) {
        n.deletedAt = nowIso;
        moved++;
      }
    }
    await persistNotificationsState(user.id, { throwOnError: true });
    const active = list.filter(n => !n.deletedAt);
    sendJson(res, 200, { success: true, moved, unreadCount: active.filter(n => !n.read).length, trashCount: list.filter(n => Boolean(n.deletedAt)).length });
    return true;
  }

  if (pathname === '/notifications/trash/restore' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
    const list = getNotificationsForUser(user);
    let restored = 0;
    for (const n of list) {
      if (ids.includes(String(n.id)) && n.deletedAt) {
        delete n.deletedAt;
        restored++;
      }
    }
    await persistNotificationsState(user.id, { throwOnError: true });
    const active = list.filter(n => !n.deletedAt);
    sendJson(res, 200, { success: true, restored, unreadCount: active.filter(n => !n.read).length, trashCount: list.filter(n => Boolean(n.deletedAt)).length });
    return true;
  }

  if (pathname === '/notifications/trash/delete' && method === 'POST') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
    const list = getNotificationsForUser(user);
    const before = list.length;
    db.notificationsByUser[user.id] = list.filter(n => !(ids.includes(String(n.id)) && n.deletedAt));
    await persistNotificationsState(user.id, { throwOnError: true });
    sendJson(res, 200, { success: true, deleted: before - db.notificationsByUser[user.id].length });
    return true;
  }

  const notifSingleMatch = pathname.match(/^\/notifications\/([a-zA-Z0-9_-]+)$/);
  if (notifSingleMatch && method === 'DELETE') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const list = getNotificationsForUser(user);
    const notif = list.find(n => String(n.id) === notifSingleMatch[1]);
    if (notif && !notif.deletedAt) {
      notif.deletedAt = new Date().toISOString();
      await persistNotificationsState(user.id, { throwOnError: true });
    }
    const active = list.filter(n => !n.deletedAt);
    sendJson(res, 200, { success: true, unreadCount: active.filter(n => !n.read).length });
    return true;
  }

  if (pathname === '/notifications/unread-count' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const active = getNotificationsForUser(user).filter(n => !n.deletedAt);
    sendJson(res, 200, { count: active.filter(n => !n.read).length });
    return true;
  }

  const notifReadMatch = pathname.match(/^\/notifications\/([a-zA-Z0-9_-]+)\/read$/);
  if (notifReadMatch && (method === 'PUT' || method === 'POST')) {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const list = getNotificationsForUser(user);
    const notif = list.find(n => String(n.id) === notifReadMatch[1] && !n.deletedAt);
    if (notif) {
      notif.read = true;
      notif.readAt = new Date().toISOString();
      await persistNotificationsState(user.id, { throwOnError: true });
    }
    const active = list.filter(n => !n.deletedAt);
    sendJson(res, 200, { success: true, notif, unreadCount: active.filter(n => !n.read).length });
    return true;
  }

  if (pathname === '/notifications/read-all' && (method === 'PUT' || method === 'POST')) {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const list = getNotificationsForUser(user);
    const nowIso = new Date().toISOString();
    list.forEach(n => {
      if (!n.deletedAt && !n.read) {
        n.read = true;
        n.readAt = nowIso;
      }
    });
    await persistNotificationsState(user.id, { throwOnError: true });
    sendJson(res, 200, { success: true, unreadCount: 0 });
    return true;
  }

  // 8. PROFILE & SETTINGS (Strictly per-user isolated)
  if (pathname === '/profile' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    sendJson(res, 200, { profile: authService.getCurrentUser(user) });
    return true;
  }
  if (pathname === '/profile' && method === 'PUT') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    try {
      const updated = await authService.updateProfile(body, user);
      sendJson(res, 200, { profile: updated });
    } catch (err) {
      sendError(res, err, err.status || 400);
    }
    return true;
  }
  if (pathname === '/settings' && method === 'GET') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    sendJson(res, 200, { settings: getUserSettings(user) });
    return true;
  }
  if (pathname === '/settings' && method === 'PUT') {
    const user = await getAuthUser(req, true);
    if (!user) { sendJson(res, 401, { error: 'Authentication required' }); return true; }
    const body = await readBody(req);
    const updated = updateUserSettings(user, body);
    sendJson(res, 200, { settings: updated });
    return true;
  }

  return false;
}
