# SCRIPTORA System Overview

## High-Level Architecture

SCRIPTORA is a decoupled client-server web application with offline-first local persistence and zero-knowledge E2EE support for collaborative screenplays.

```text
+-----------------------------------+        HTTPS / JSON        +-----------------------------------+
|      Frontend (Vite + ES Modules) | <------------------------> |   Backend (Node.js node:http)      |
|  - IndexedDB Offline Store        |                            |  - Modular Route Handlers         |
|  - Web Crypto E2EE (AES-GCM/ECDH) |                            |  - Domain Services & Auth         |
|  - Deterministic Core Engine      |                            |  - Shard Persistence (PG/Supabase)|
+-----------------------------------+                            +-----------------------------------+
```

## Core Data Flows

1. **Authentication & Session Isolation:**
   - Supports email/password, Google OAuth, and Firebase Phone OTP.
   - Backend issues HS256 JWT tokens (`authService.js`). All script, screenplay, production, planning, storyboard, and notification queries are scoped by authenticated user ID (`owner_id` or active collaborator membership).

2. **Screenplay Persistence & Offline Sync:**
   - Edits write immediately to IndexedDB (`localDatabase.js` / `localRepository.js`) and enqueue durable owner-scoped sync operations (`planningSync.js`).
   - When online, the backend (`screenplayService.js` + `db.js`) persists script shards atomically to PostgreSQL/Supabase Storage before returning HTTP 200.
   - Concurrent Owner edits reconcile automatically via 3-way merge (`screenplayDiff.js`) or surface a block-level conflict modal on genuine overlaps.

3. **Collaboration, Proposals & Official History:**
   - **Owner:** Edits canonical screenplay directly (`PUT /screenplay/:id`), creates/coalesces official revisions (`recordOwnerOfficialRevision`), and notifies active collaborators.
   - **Editor:** Cannot overwrite canonical screenplay (`403 EDITOR_PROPOSAL_REQUIRED`). Edits auto-save into a pending proposal (`POST /scripts/:id/proposals/auto-save`) with immutable `snapshotVersions[]`.
   - **Review & Approval:** Owner inspects diff, resolves 3-way conflicts if needed, and accepts or rejects proposals. Accepted proposals publish a new official revision attributed to the Editor and approved by the Owner.
   - **History & Personal Recycle Bins:** Official revisions are shared across the project; rolling back appends a new revision (`restoredFromRevision`) without deleting history. Deleting history items or notifications moves them to user-private Recycle Bins (`revisionTrashByUser`, `deletedAt`).

4. **End-to-End Encryption (E2EE):**
   - Each E2EE screenplay generates a 256-bit AES-GCM master key wrapped per collaborator via ECDH P-256 (`crypto.js`).
   - Server stores ciphertext only (`assertE2EEPayloadCompliance`) and enforces Owner-only export (`403` for all non-Owner roles).

5. **Deterministic Intelligence & Pre-Production:**
   - Pure JS modules in `shared/screenplay-core` power Fountain/FDX parsing, P2 formatting diagnostics, structural telemetry, production breakdown extraction, and grounded screenplay Q&A.
