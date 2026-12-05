import assert from 'assert';
import http from 'http';
import { server } from '../app/server.js';
import { db, resetInMemoryDb, hydrateScriptPayload } from '../app/models/db.js';
import * as productionService from '../app/services/productionService.js';

let baseUrl = '';

function request(urlPath, { method = 'GET', body = null, token = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function runTests() {
  resetInMemoryDb();
  const listener = server.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  const addr = listener.address();
  baseUrl = `http://127.0.0.1:${addr.port}/api`;

  let tokenA = null;
  let tokenB = null;
  try {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const regA = await request('/auth/register', {
      method: 'POST',
      body: { name: 'Prod Owner', email: `prodowner_${suffix}@scriptora.studio`, password: 'password123' }
    });
    assert.strictEqual(regA.status, 201);
    tokenA = regA.body.user.token;

    const regB = await request('/auth/register', {
      method: 'POST',
      body: { name: 'Other User', email: `otheruser_${suffix}@scriptora.studio`, password: 'password123' }
    });
    assert.strictEqual(regB.status, 201);
    tokenB = regB.body.user.token;

    const createRes = await request('/scripts', {
      method: 'POST',
      token: tokenA,
      body: { title: 'Preprod Test Project' }
    });
    const scriptId = createRes.body.script.id;

    console.log('1. Creating records across Breakdown, Schedule, Call Sheets...');
    const b1Res = await request(`/production/${scriptId}/breakdown`, {
      method: 'POST',
      token: tokenA,
      body: { sceneNumber: 1, category: 'Props', name: 'Silver Watch', description: 'Antique pocket watch' }
    });
    const b2Res = await request(`/production/${scriptId}/breakdown`, {
      method: 'POST',
      token: tokenA,
      body: { sceneNumber: 1, category: 'Vehicles', name: '1969 Mustang', description: 'Matte black' }
    });
    const b1Id = b1Res.body.item.id;
    const b2Id = b2Res.body.item.id;

    const dayRes = await request(`/production/${scriptId}/schedule/day`, {
      method: 'POST',
      token: tokenA,
      body: { dayNumber: 1, title: 'Harbor Night Shoot', location: 'Pier 9', sceneNumbers: [1, 2], estHours: 10 }
    });
    assert.strictEqual(dayRes.status, 201);

    const csRes = await request(`/production/${scriptId}/call-sheets`, {
      method: 'POST',
      token: tokenA,
      body: { shootDay: 'Day 1', locationName: 'Pier 9 Basecamp', generalCrewCall: '05:30 AM' }
    });
    const csId = csRes.body.callSheet.id;

    console.log('2. Soft-deleting Breakdown, Schedule Day, and Call Sheet into SEPARATE bins...');
    const delB1 = await request(`/production/${scriptId}/breakdown/${b1Id}`, { method: 'DELETE', token: tokenA });
    assert.strictEqual(delB1.body.softDeleted, true);

    const delDay = await request(`/production/${scriptId}/schedule/day/1`, { method: 'DELETE', token: tokenA });
    assert.strictEqual(delDay.body.softDeleted, true);

    const delCs = await request(`/production/${scriptId}/call-sheets/${csId}`, { method: 'DELETE', token: tokenA });
    assert.strictEqual(delCs.body.softDeleted, true);

    const rbBreakdown = await request(`/production/${scriptId}/recycle-bin?moduleType=breakdown`, { token: tokenA });
    const rbSchedule = await request(`/production/${scriptId}/recycle-bin?moduleType=schedule`, { token: tokenA });
    const rbCallSheets = await request(`/production/${scriptId}/recycle-bin?moduleType=call-sheets`, { token: tokenA });
    const rbStoryboard = await request(`/production/${scriptId}/storyboard/recycle-bin`, { token: tokenA });
    const rbWorkspace = await request('/scripts/recycle-bin', { token: tokenA });

    assert.strictEqual(rbBreakdown.body.items.length, 1);
    assert.strictEqual(rbBreakdown.body.items[0].snapshot.id, b1Id);
    assert.strictEqual(rbSchedule.body.items.length, 1);
    assert.strictEqual(rbSchedule.body.items[0].snapshot.location, 'Pier 9');
    assert.strictEqual(rbCallSheets.body.items.length, 1);
    assert.strictEqual(rbCallSheets.body.items[0].snapshot.id, csId);
    assert.strictEqual(rbStoryboard.body.items.length, 0, 'Storyboard Recycle Bin isolated');
    assert.strictEqual(rbWorkspace.body.items.length, 0, 'Workspace Recycle Bin isolated');

    console.log('3. Enforcing user isolation on Pre-production Recycle Bins...');
    assert.strictEqual((await request(`/production/${scriptId}/recycle-bin?moduleType=breakdown`, { token: tokenB })).status, 403);
    assert.strictEqual((await request(`/production/${scriptId}/recycle-bin/restore`, {
      method: 'POST',
      token: tokenB,
      body: { binId: rbBreakdown.body.items[0].id }
    })).status, 403);
    assert.strictEqual((await request(`/production/${scriptId}/recycle-bin/empty`, {
      method: 'POST',
      token: tokenB,
      body: { moduleType: 'schedule' }
    })).status, 403);

    console.log('4. Simulating shard persistence & reload across devices (preserving multiple Breakdown items + bins)...');
    const serializedShard = {
      script: JSON.parse(JSON.stringify(db.scripts.find(s => s.id === scriptId))),
      screenplay: JSON.parse(JSON.stringify(db.screenplays[scriptId])),
      production: {
        workspace: db.productionWorkspaces.find(w => w.scriptId === scriptId) || null,
        resources: db.productionResources.filter(r => r.scriptId === scriptId),
        documents: db.productionDocuments.filter(d => d.scriptId === scriptId),
        proposals: db.productionProposals.filter(p => p.scriptId === scriptId),
        audit: db.productionAudit.filter(a => a.scriptId === scriptId),
        scenes: db.productionScenes.filter(s => s.scriptId === scriptId),
        breakdown: db.productionBreakdown.filter(b => b.scriptId === scriptId),
        callSheets: db.productionCallSheets.filter(c => c.scriptId === scriptId),
        schedule: db.productionSchedule.filter(s => s.scriptId === scriptId),
        readiness: db.productionReadiness.filter(r => r.scriptId === scriptId),
        recycleBin: db.productionRecycleBin.filter(r => r.scriptId === scriptId)
      }
    };
    db.productionBreakdown = [];
    db.productionSchedule = [];
    db.productionCallSheets = [];
    db.productionRecycleBin = [];
    hydrateScriptPayload(serializedShard);
    assert.strictEqual(productionService.getProductionBreakdown(scriptId).length, 1, 'Remaining active breakdown item hydrated');
    assert.strictEqual(productionService.getProductionRecycleBin(scriptId, 'breakdown').length, 1);
    assert.strictEqual(productionService.getProductionRecycleBin(scriptId, 'schedule').length, 1);
    assert.strictEqual(productionService.getProductionRecycleBin(scriptId, 'call-sheets').length, 1);

    console.log('5. Restoring from each bin independently...');
    const restB = await request(`/production/${scriptId}/recycle-bin/restore`, {
      method: 'POST',
      token: tokenA,
      body: { binId: rbBreakdown.body.items[0].id }
    });
    assert.strictEqual(restB.status, 200);
    assert.strictEqual(productionService.getProductionBreakdown(scriptId).length, 2, 'Both Breakdown items active again');

    const restDay = await request(`/production/${scriptId}/recycle-bin/restore`, {
      method: 'POST',
      token: tokenA,
      body: { binId: rbSchedule.body.items[0].id }
    });
    assert.strictEqual(restDay.status, 200);
    assert.strictEqual(productionService.getProductionSchedule(scriptId)[0].location, 'Pier 9');

    const restCs = await request(`/production/${scriptId}/recycle-bin/restore`, {
      method: 'POST',
      token: tokenA,
      body: { binId: rbCallSheets.body.items[0].id }
    });
    assert.strictEqual(restCs.status, 200);
    assert.strictEqual(productionService.getProductionCallSheets(scriptId)[0].generalCrewCall, '05:30 AM');

    console.log('6. Verifying Empty Bin on Breakdown leaves Schedule & Call Sheets bins untouched...');
    await request(`/production/${scriptId}/breakdown/${b2Id}`, { method: 'DELETE', token: tokenA });
    await request(`/production/${scriptId}/schedule/day/1`, { method: 'DELETE', token: tokenA });
    const emptyBreakRes = await request(`/production/${scriptId}/recycle-bin/empty`, {
      method: 'POST',
      token: tokenA,
      body: { moduleType: 'breakdown' }
    });
    assert.strictEqual(emptyBreakRes.status, 200);
    assert.strictEqual((await request(`/production/${scriptId}/recycle-bin?moduleType=breakdown`, { token: tokenA })).body.items.length, 0);
    assert.strictEqual((await request(`/production/${scriptId}/recycle-bin?moduleType=schedule`, { token: tokenA })).body.items.length, 1, 'Schedule Recycle Bin untouched by Breakdown Empty');

    // Permanent delete individual item in Schedule bin
    const schedBinId = (await request(`/production/${scriptId}/recycle-bin?moduleType=schedule`, { token: tokenA })).body.items[0].id;
    const permSched = await request(`/production/${scriptId}/recycle-bin/${schedBinId}`, { method: 'DELETE', token: tokenA });
    assert.strictEqual(permSched.status, 200);
    assert.strictEqual((await request(`/production/${scriptId}/recycle-bin?moduleType=schedule`, { token: tokenA })).body.items.length, 0);

    console.log('ALL PHASE D INDEPENDENT PRE-PRODUCTION RECYCLE BIN TESTS PASSED!');
  } finally {
    if (tokenA) await request('/auth/account', { method: 'DELETE', token: tokenA, body: { confirmation: 'DELETE MY ACCOUNT' } }).catch(() => {});
    if (tokenB) await request('/auth/account', { method: 'DELETE', token: tokenB, body: { confirmation: 'DELETE MY ACCOUNT' } }).catch(() => {});
    listener.close();
  }
}

runTests().catch(err => {
  console.error('PRE-PRODUCTION RECYCLE BIN TEST FAILED:', err);
  process.exit(1);
});
