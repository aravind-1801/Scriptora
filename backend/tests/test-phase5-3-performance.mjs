/**
 * SCRIPTORA Phase 5.3 — Workstream G: Multi-Size Latency, Memory & Concurrency Benchmark
 * Measures median & p95 across 10, 50, 120, 200, 300, and 500 scenes + concurrent HTTP requests.
 */

import http from 'http';
import { server } from '../app/server.js';
import { resetInMemoryDb } from '../app/models/db.js';
import { parseScreenplay, lintScreenplay, parsedToScriptoraScreenplay } from '../app/services/deterministic/screenplayParser.js';
import { analyzeScreenplayDeterministic } from '../app/services/deterministic/screenplayAnalytics.js';
import { extractProductionBreakdownDeterministic } from '../app/services/deterministic/productionExtractor.js';

process.env.NODE_ENV = 'test';
const PORT = 8112;

function buildSyntheticFountain(numScenes) {
  return Array.from({ length: numScenes }, (_, i) => {
    const n = i + 1;
    const ie = n % 2 === 0 ? 'EXT.' : 'INT.';
    const tod = n % 3 === 0 ? 'NIGHT' : 'DAY';
    return `${ie} SECTOR ${n} - ${tod}\n\nMAYA checks a brass flashlight beside the parked sedan as mist drifts past.\n\nMAYA\nSignal confirmed on channel ${n}.\n\nJONAS (V.O.)\nKeep moving toward pier ${n}.\n`;
  }).join('\n');
}

function stats(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const median = s[Math.floor(s.length / 2)];
  const p95 = s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
  return { medianMs: Number(median.toFixed(2)), p95Ms: Number(p95.toFixed(2)) };
}

function httpReq(urlPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`http://localhost:${PORT}${urlPath}`, { method, headers }, res => {
      let d = '';
      res.on('data', c => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, len: d.length }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function run() {
  const sizes = [10, 50, 120, 200, 300, 500];
  const results = [];
  let peakRssMb = 0;

  // Warmup
  const warm = parsedToScriptoraScreenplay(buildSyntheticFountain(10), { format: 'fountain' }).screenplay;
  analyzeScreenplayDeterministic(warm);

  for (const nScenes of sizes) {
    const raw = buildSyntheticFountain(nScenes);
    const iters = nScenes >= 300 ? 3 : 5;
    const parseTimes = [], analyticsTimes = [], lintTimes = [], prodTimes = [], totalTimes = [];
    const rssStart = process.memoryUsage().rss;
    let wordCount = 0;

    for (let k = 0; k < iters; k++) {
      const t0 = performance.now();
      const parsed = parseScreenplay(raw, 'fountain');
      const t1 = performance.now();
      const sp = parsedToScriptoraScreenplay(raw, { format: 'fountain' }).screenplay;
      const t2 = performance.now();
      const ana = analyzeScreenplayDeterministic(sp);
      const t3 = performance.now();
      lintScreenplay(raw, parsed, 'fountain');
      const t4 = performance.now();
      extractProductionBreakdownDeterministic(sp, `bench-${nScenes}`);
      const t5 = performance.now();

      wordCount = ana.metrics.totalWords;
      parseTimes.push(t1 - t0);
      analyticsTimes.push(t3 - t2);
      lintTimes.push(t4 - t3);
      prodTimes.push(t5 - t4);
      totalTimes.push(t5 - t0);
      const curRss = process.memoryUsage().rss / (1024 * 1024);
      if (curRss > peakRssMb) peakRssMb = curRss;
    }

    const rssEnd = process.memoryUsage().rss;
    results.push({
      scenes: nScenes,
      words: wordCount,
      iterations: iters,
      parse: stats(parseTimes),
      analytics: stats(analyticsTimes),
      lint: stats(lintTimes),
      productionExtract: stats(prodTimes),
      fullPipeline: stats(totalTimes),
      rssDeltaMb: Number(((rssEnd - rssStart) / (1024 * 1024)).toFixed(2))
    });
  }

  // Concurrent API benchmark (10 parallel /analyze requests on 120-scene script)
  resetInMemoryDb();
  await new Promise(resolve => server.listen(PORT, resolve));
  let concurrentSummary;
  try {
    const token = 'mock-user:perf-u1:perf@scriptora.test:Perf User';
    const cRes = await new Promise((resolve, reject) => {
      const req = http.request(`http://localhost:${PORT}/api/scripts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
      }, r => {
        let b = ''; r.on('data', x => b += x); r.on('end', () => resolve(JSON.parse(b)));
      });
      req.on('error', reject);
      req.write(JSON.stringify({ title: 'Perf 120', genre: 'Drama' }));
      req.end();
    });
    const sid = cRes.script.id;
    const sp120 = parsedToScriptoraScreenplay(buildSyntheticFountain(120), { format: 'fountain' }).screenplay;
    await httpReq(`/api/screenplay/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ screenplay: sp120 })
    });

    const tStart = performance.now();
    const conReqs = await Promise.all(
      Array.from({ length: 10 }, () =>
        httpReq(`/api/intelligence/${sid}/analyze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ force: true })
        })
      )
    );
    const totalConcurrentMs = Number((performance.now() - tStart).toFixed(2));
    concurrentSummary = {
      requests: 10,
      all200: conReqs.every(r => r.status === 200),
      totalWallMs: totalConcurrentMs
    };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  console.log('=== PHASE 5.3 PERFORMANCE BENCHMARK RESULTS ===');
  console.log(JSON.stringify({
    nodeVersion: process.version,
    platform: process.platform,
    peakRssMb: Number(peakRssMb.toFixed(2)),
    renderBudgetMb: 512,
    sizeBenchmarks: results,
    concurrentApi10x120Scenes: concurrentSummary
  }, null, 2));

  if (!concurrentSummary.all200 || peakRssMb >= 400) {
    process.exit(1);
  }
}

run().catch(err => {
  console.error('Perf benchmark failed:', err);
  process.exit(1);
});
