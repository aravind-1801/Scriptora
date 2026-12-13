# SCRIPTORA — Offline Compatibility & Cache Integrity Report (Phase 5.2)

**Local Mode Layer:** [localRepository.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/frontend/src/services/localRepository.js) & [api.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/frontend/src/services/api.js)  
**Shared Client Helper:** [intelligenceClient.js](file:///C:/Users/DELL/Desktop/SCRIPTORA/frontend/src/utils/intelligenceClient.js)  
**Browser Engine Mirror:** `frontend/src/engine/*.js` (`5` files verified SHA-256 byte-identical to `backend/app/services/deterministic/*.js`)

---

## 1. Offline-First Capabilities & Privacy Guarantees

1. **Zero Network Dependency in Local Workspace Mode (`isLocalMode()`):**
   - `getIntelligenceAnalysis(scriptId)`, `analyzeIntelligence(scriptId)`, `lintScreenplay(scriptId)`, `generateIntelligenceBrief(scriptId, type)`, `queryIntelligence(query, scriptId)`, and `autoExtractProductionBreakdown(scriptId, opts)` execute locally in the browser using `frontend/src/engine/*.js` without making network calls or requiring backend keys.
   - E2EE scripts stay completely inside client memory—no plaintext leaves the user's device during Phase 5.2 deterministic analysis.
2. **Stale Cloud Protection & Local Change Safety (`api.js`):**
   - When reading `/api/intelligence/:id/analysis` in cloud mode, the client computes `localHash = computeScreenplayHashSync(cachedSp)` from the user-scoped local draft (`getUserStorageKey('screenplay_' + scriptId)`). If `localHash !== data.contentSha256`, the client evaluates live deterministic analysis against the **newer local screenplay** instead of displaying stale server metrics.
   - If the cloud API is offline or unreachable transiently, `computeClientFallbackAnalysis(scriptId)` runs deterministic analysis directly on cached script data instead of falling back to hardcoded scores (`score: 0` or canned praise).
3. **Cache Invalidation (`contentSha256`):**
   - Both `backend/app/services/screenplayService.js` (`saveScreenplay` -> `invalidateIntelligenceCache`) and `localRepository.js` (`getOrComputeLocalAnalysis` comparing `rec.analysis.contentSha256 === currentHash`) guarantee automatic cache invalidation whenever screenplay scenes or blocks are modified.
   - Verified experimentally: initial GET returned `cached: false`, second GET returned `cached: true`, and saving an edited scene automatically flipped `contentSha256` and returned `cached: false` on next GET.
4. **Cross-User Isolation in Browser Storage:**
   - All `localStorage` fallback keys (`screenplay_${scriptId}`, `intel_analysis_${scriptId}`, `prod_breakdown_${scriptId}`) remain scoped behind `getUserStorageKey(...)`.
