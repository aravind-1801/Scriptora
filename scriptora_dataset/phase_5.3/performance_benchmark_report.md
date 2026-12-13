# SCRIPTORA — Performance & Stability Benchmark Report (Phase 5.3)

**Benchmark Suite:** [test-phase5-3-performance.mjs](file:///C:/Users/DELL/Desktop/SCRIPTORA/backend/tests/test-phase5-3-performance.mjs)  
**Environment:** Node.js `v26.13.1`, `win32`, Target Production Constraint: Render Free Tier (`512 MB` RAM budget)

---

## 1. Multi-Size Screenplay Latency & Memory Results (`10`–`500` Scenes)

| Scenes | Words | Iterations | Parse (Med / p95) | Analytics (Med / p95) | Lint (Med / p95) | Breakdown (Med / p95) | Full Pipeline (Med / p95) | RSS Delta |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `10` | `310` | `5` | `0.21` / `0.24 ms` | `0.77` / `1.39 ms` | `0.11` / `0.13 ms` | `0.60` / `4.93 ms` | `1.97` / `6.38 ms` | `+3.66 MB` |
| `50` | `1,550` | `5` | `0.55` / `0.66 ms` | `1.85` / `3.03 ms` | `0.16` / `0.20 ms` | `1.99` / `2.31 ms` | `5.68` / `7.42 ms` | `+2.04 MB` |
| `120` | `3,720` | `5` | `1.09` / `1.39 ms` | `3.42` / `5.01 ms` | `0.27` / `0.58 ms` | `4.42` / `4.87 ms` | `11.10` / `13.79 ms` | `+7.20 MB` |
| `200` | `6,200` | `5` | `1.84` / `2.34 ms` | `6.00` / `8.63 ms` | `0.45` / `0.69 ms` | `6.52` / `8.39 ms` | `19.54` / `20.31 ms` | `+3.74 MB` |
| `300` | `9,300` | `3` | `2.09` / `2.93 ms` | `7.85` / `13.93 ms` | `0.62` / `1.35 ms` | `10.12` / `10.97 ms` | `25.50` / `34.46 ms` | `+15.96 MB` |
| `500` | `15,500` | `3` | `4.04` / `5.02 ms` | `17.34` / `17.37 ms` | `1.20` / `1.23 ms` | `18.48` / `24.98 ms` | `45.92` / `60.81 ms` | `+8.09 MB` |

---

## 2. Concurrency & Memory Headroom
- **Concurrent HTTP Requests (`10` parallel `POST /api/intelligence/:id/analyze` with `force: true` on a `120`-scene screenplay):**
  - Status: **`10 / 10` HTTP `200`**
  - Total Wall-Clock Time: **`66.64 ms`**
- **Peak Process RSS Across All Benchmarks (`10`–`500` scenes):** **`98.55 MB`** (`19.2%` of Render Free Tier's `512 MB` RAM cap), leaving comfortable headroom for `pdfjs-dist` and HTTP handling.
- **Note / Limitations:** Local single-process benchmarks do not substitute for multi-tenant Render network/Postgres I/O load tests under real traffic; synchronous in-process execution remains well below `<100ms` per request up to `500` scenes.
