# Security Specification — Bridge Inventory Proof Firestore Rules

## 1. Data Invariants
1. **Strict Ownership**: Every `/auditRuns/{runId}`, `/auditRuns/{runId}/chainResults/{chainKey}`, and `/forensicChecks/{checkId}` document belongs to a single verified Firebase Auth user (`ownerId == request.auth.uid && request.auth.token.email_verified == true`).
2. **Master Gate Relational Sync**: Access to `/auditRuns/{runId}/chainResults/{chainKey}` requires verifying the parent `/auditRuns/{runId}` document via `get()` (or `getAfter()` during atomic batch creation) so `parent.ownerId == request.auth.uid` and `incoming().runId == runId`.
3. **Immutable Audit Integrity**: `ownerId`, `l1Block`, `subjectAddress`, `createdAt`, and chain evidence snapshots are immutable after creation. Only `label` on `/auditRuns/{runId}` may be updated by the owner (validated via `isValidAuditRun` + `affectedKeys().hasOnly(['label'])`).
4. **Strict Key & Size Bounds**: Every document enforces exact `hasAll` + `hasOnly` key sets, string `.size()` bounds, regex `isValidId` on path variables, bounded `matrixRows` list (`size() >= 1 && size() <= 32`, `matrixRows[0] is map`), and server timestamp equality (`createdAt == request.time`).
5. **No Blanket List / Read**: Every `allow get` and `allow list` explicitly evaluates `resource.data.ownerId == request.auth.uid` (or parent `ownerId` for subcollections).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return `PERMISSION_DENIED`)
1. **Unauthenticated Read/Write**: Create `/auditRuns/run_1` without `request.auth`.
2. **Unverified Email Write**: Create `/auditRuns/run_1` with `request.auth.token.email_verified == false`.
3. **Identity Spoofing**: User A creates `/auditRuns/run_1` with `ownerId: "user_B"`.
4. **Shadow Ghost Field**: Create `/auditRuns/run_1` containing all required fields plus `isAdmin: true`.
5. **ID Poisoning**: Create `/auditRuns/../../../evil$id` or a 200-char document ID failing `isValidId()`.
6. **Client Timestamp Forgery**: Create `/auditRuns/run_1` with backdated `createdAt` (`!= request.time`).
7. **Orphaned Subcollection Write**: Create `/auditRuns/nonexistent_run/chainResults/op-mainnet` without an existing parent run owned by the caller.
8. **Cross-Tenant Subcollection Hijack**: User B attempts to read or create `/auditRuns/userA_run/chainResults/op-mainnet`.
9. **Immutable Field Tampering**: Owner updates `/auditRuns/run_1` attempting to alter `l1Block` or `ownerId` or `rpcErrorRows`.
10. **Value Poisoning on Allowed Update Key**: Owner updates `/auditRuns/run_1` with `label: 12345` or a 500-character string (`> 160`).
11. **Unbounded Array / Resource Exhaustion**: Create `/auditRuns/run_1/chainResults/op-mainnet` with `matrixRows` containing 100 items (`> 32`) or non-map element `matrixRows: ["bad"]`.
12. **Blanket List Scraping**: User B queries `/auditRuns` or `/forensicChecks` without scoping to their own `ownerId`.

## 3. `/fuzzRuns/{runId}` Checkpoint & Survivor Store Invariants
6. **FuzzRun Ownership & Terminal Locking**: Every `/fuzzRuns/{runId}` belongs to a single verified Firebase Auth user (`ownerId == request.auth.uid`). `ownerId`, `chainId`, `seed`, and `createdAt` are immutable after creation; once `status` reaches a terminal state (`completed` or `hit_survivor`), subsequent client updates are strictly denied.
7. **Monotonic Checkpoint & Bounded Lists**: Non-terminal updates must preserve `trialsExecuted >= existing().trialsExecuted`, set `updatedAt == request.time`, restrict mutations via `affectedKeys().hasOnly(...)`, and enforce array bounds (`uniqueCriticalKeys <= 100`, `highSignalSurvivors <= 100`, `panicSurvivors <= 30`, `topRevertReasons <= 12`). No RPC URLs or API keys are permitted in `FuzzRun` schema keys.

