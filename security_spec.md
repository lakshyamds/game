# Lightair Space Tag — Security Specification

## 1. Data Invariants
- A `Room` document is keyed by a 4–6 char uppercase alphanumeric ID (`^[A-Z0-9]+$`), holds at most 8 `memberUids`, starts with `startingHp == 400`, `respawnSec == 5`, valid `durationMin` in `[1,2,3,5,10]`, valid `maxAmmo` in `[10,20,30,50,100]`, and `reloadSec` in `[1,2,3,4,5]`.
- A `RoomPlayer` document exists only inside an existing parent `/rooms/{roomId}` document, is keyed by the owning user's `request.auth.uid`, holds `playerNumber` in `1..8`, `slotIndex` in `0..3`, `team` in `['red','blue']`, `hp` in `0..400`, and `maxHp == 400`.
- `CombatEvent` documents are immutable append-only records created only by authenticated members of the parent room with `actorUid == request.auth.uid` and `createdAt == request.time`.
- No PII (`email`, `phone`, `address`) is stored in any room, player, or event document.
- Unauthenticated users cannot read or write any Firestore document.
- Host-only controls (changing match settings, transferring `hostUid`, starting/resetting the match) require `request.auth.uid == resource.data.hostUid`.

## 2. Dirty Dozen Adversarial Payloads
1. Unauthenticated room create (`auth == null`) → DENIED.
2. Spoofed `hostUid` on room create (`hostUid != request.auth.uid`) → DENIED.
3. Invalid room ID containing punctuation or >128 chars → DENIED.
4. Extra ghost field (`isAdmin: true`) injected on room create or update → DENIED.
5. Non-member attempting to read/write `/rooms/{roomId}/events` → DENIED.
6. Room exceeding 8 players (`memberUids.size() == 9`) → DENIED.
7. Invalid match settings (`durationMin: 99`, `maxAmmo: 999`, `reloadSec: 0`) → DENIED.
8. Non-host trying to transfer `hostUid` or modify `durationMin` → DENIED.
9. Client forging `createdAt` or `updatedAt` with a non-server timestamp → DENIED.
10. Player creating a `RoomPlayer` doc with `uid != request.auth.uid` or wrong doc ID → DENIED.
11. Player setting `hp: 9999` or negative `ammo: -5` → DENIED.
12. Modifying or deleting an immutable `CombatEvent` document → DENIED.

## 3. Rules Verification Plan
All payloads above are rejected by `isValidId()`, `isValidRoom()`, `isValidRoomPlayer()`, `isValidCombatEvent()`, `hasOnly()` affected-key gates, `request.time` timestamp validation, and strict `resource.data` membership checks in `firestore.rules`.
