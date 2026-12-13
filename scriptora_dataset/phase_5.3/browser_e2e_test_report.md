# SCRIPTORA — Headless Chrome E2E & Responsive Test Report (Phase 5.3)

**Test Suite:** [test-phase5-3-browser-e2e.mjs](file:///C:/Users/DELL/Desktop/SCRIPTORA/tests/test-phase5-3-browser-e2e.mjs)  
**Browser & Protocol:** Google Chrome (`--headless=new`) via native Chrome DevTools Protocol (`WebSocket` + `Runtime` + `DOM` + `Network` + `Emulation`) against built `frontend/dist` + isolated ephemeral Node.js API server.  
**Result:** **`23 / 23` assertions PASSED (`0` failed, `0` uncaught DevTools Runtime exceptions)**

---

## 1. Executed Browser Workflows & Observed Results

| Area | Verified Scenario | Observed Result |
|---|---|---|
| **B1. Auth & Isolation** | Disposable User A & User B registration, authenticated workspace load, account switch (`signOut`/`sessionStorage` clear -> `/workspace` as User B). | User B sees `0` of User A's scripts (`HARBOR E2E` completely absent); backend cross-user API requests strictly denied (`403`). |
| **B2. Editor & Import** | Real `<input type="file">` `.fountain` upload (`harbor_e2e.fountain`) via CDP `DOM.setFileInputFiles`; cloud persistence verification; Editor scene heading rendering. | Auto-navigated to `/intelligence/context`; `harbor-e2e` saved to backend; Editor displayed `INT. DISPATCH TOWER - NIGHT`. |
| **B3. Intelligence UI** | Overview Dashboard (`#dash-script-meta`, `#dash-overall-value`), Factual Logline Brief button, Deterministic Query input, Pacing SVG vector, Emotion unsupported vector. | Rendered `"2 scenes · 41 words"`, overall index `91`, honest `Not Supported` / `N/A` badges, exact `2` dynamic SVG `<circle>` nodes, zero `"Scene 14–24"`, `"Scenes: 2 ... not subjective"`, `"Not Yet Supported"` on Emotion. |
| **B4. Production Breakdown** | Triggered `#btn-auto-extract-breakdown`, clicked `.btn-confirm-item`, re-ran `#btn-auto-extract-breakdown`. | Extracted `Flashlight` (`Needs Review`); manual confirmation stayed `confirmed=1` across subsequent extraction with zero duplication. |
| **B5. Responsive Viewports** | Emulated `360x800`, `390x844`, `768x1024`, and `1366x768` viewports on Intelligence Dashboard (`documentElement.scrollWidth <= window.innerWidth + 2`). | **PASS (`0` horizontal overflow)** across all 4 viewports. |
| **D. Offline Edit Recovery** | Blocked `/api/screenplay/*` via CDP, queued offline edit (`"bronze key"`) in `pending_sync`, restored network, reloaded Editor. | Newer pending offline edit (`"bronze key"`) preserved cleanly without stale cloud overwrite. |

---

## 2. Captured Screenshots
Saved under [screenshots](file:///C:/Users/DELL/Desktop/SCRIPTORA/scriptora_dataset/phase_5.3/screenshots):
- `dashboard_1366.png`
- `breakdown_1366.png`
- `dashboard_mobile_360.png`
