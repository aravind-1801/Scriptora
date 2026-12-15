import * as authService from '../auth/authService.js';
import { sendJson, sendError, readBody, getAuthUser } from '../utils/http.js';

export async function handleAuthRoutes({ req, res, pathname, method }) {
  if (pathname === '/auth/me' && method === 'GET') {
    const user = await getAuthUser(req, true);
    sendJson(res, 200, { user: user ? authService.getCurrentUser(user) : null });
    return true;
  }
  if (pathname === '/auth/login' && method === 'POST') {
    const body = await readBody(req);
    try {
      const user = await authService.login(body);
      sendJson(res, 200, { user });
    } catch (err) {
      sendError(res, err, 401);
    }
    return true;
  }
  if (pathname === '/auth/google' && method === 'POST') {
    const body = await readBody(req);
    try {
      const user = await authService.loginWithGoogle(body);
      sendJson(res, 200, { user });
    } catch (err) {
      sendError(res, err, 401);
    }
    return true;
  }
  if (pathname === '/auth/register' && method === 'POST') {
    const body = await readBody(req);
    try {
      const user = await authService.register(body);
      sendJson(res, 201, { user });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/otp' && method === 'POST') {
    const body = await readBody(req);
    try {
      const user = await authService.verifyOtp(body);
      sendJson(res, 200, { user });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/refresh' && method === 'POST') {
    const body = await readBody(req);
    try {
      const user = await authService.refreshSession(body.refreshToken);
      sendJson(res, 200, { user });
    } catch (err) {
      sendError(res, err, 401);
    }
    return true;
  }
  if (pathname === '/auth/link/complete' && method === 'POST') {
    const body = await readBody(req);
    try {
      const user = await authService.completePendingGoogleLink(body);
      sendJson(res, 200, { user });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/connections' && method === 'GET') {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    sendJson(res, 200, {
      connections: authService.getUserConnectedIdentities(currentUser.id),
      user: authService.getCurrentUser(currentUser)
    });
    return true;
  }
  if (pathname === '/auth/link/google' && method === 'POST') {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const body = await readBody(req);
    try {
      const user = await authService.linkGoogleToUser(currentUser, body);
      sendJson(res, 200, { user, connections: authService.getUserConnectedIdentities(user.id) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/link/phone' && method === 'POST') {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const body = await readBody(req);
    try {
      const user = await authService.linkPhoneToUser(currentUser, body);
      sendJson(res, 200, { user, connections: authService.getUserConnectedIdentities(user.id) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/link/password' && method === 'POST') {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const body = await readBody(req);
    try {
      const user = await authService.linkPasswordToUser(currentUser, body);
      sendJson(res, 200, { user, connections: authService.getUserConnectedIdentities(user.id) });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/password' && method === 'POST') {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const body = await readBody(req);
    try {
      const user = await authService.changePassword(currentUser, body);
      sendJson(res, 200, { user });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/password-reset/verified' && method === 'POST') {
    const body = await readBody(req);
    try {
      const user = await authService.resetPasswordViaVerifiedIdentity(body);
      sendJson(res, 200, { user });
    } catch (err) {
      sendError(res, err, 400);
    }
    return true;
  }
  if (pathname === '/auth/verify/google' && method === 'POST') {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const body = await readBody(req);
    try {
      const result = await authService.verifyLinkedGoogleIdentity(currentUser, body);
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, err, err.status || 400);
    }
    return true;
  }
  if (pathname === '/auth/logout' && method === 'POST') {
    const body = await readBody(req);
    const result = await authService.signOut(req.headers['authorization'], body?.refreshToken);
    sendJson(res, 200, result);
    return true;
  }
  if (pathname === '/auth/logout-all' && method === 'POST') {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const result = await authService.signOutAll(currentUser);
    sendJson(res, 200, result);
    return true;
  }
  if ((pathname === '/auth/delete-account' && method === 'POST') || (pathname === '/auth/account' && method === 'DELETE')) {
    const currentUser = await getAuthUser(req, true);
    if (!currentUser) {
      sendJson(res, 401, { error: 'Authentication required to delete account.' });
      return true;
    }
    const body = await readBody(req);
    try {
      const result = await authService.deleteAccount(
        body.confirmation || body.confirmPhrase,
        currentUser,
        req.headers['authorization']
      );
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, err, err.status || 400);
    }
    return true;
  }
  return false;
}
