# inBox2Whatsapp Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every document in `/users`, `/gmail_connections`, `/whatsapp_sessions`, and `/user_settings` is keyed by `userId` and strictly accessible only to `request.auth.uid == userId`.
2. Every document in `/emails` and `/notifications` carries an immutable `userId` matching `request.auth.uid`. Reads, list queries, updates, and deletes fail if `resource.data.userId != request.auth.uid`.
3. Raw Gmail OAuth access/refresh tokens and raw WhatsApp Web session keys are never stored in Firestore.
4. All writes require `request.auth != null` and `request.auth.token.email_verified == true`.
5. All document IDs match `^[a-zA-Z0-9_\-]+$` and are `<= 128` characters.
6. All string fields enforce explicit `.size()` bounds; all lists enforce `.size()` bounds.
7. Updates use explicit action-based `affectedKeys().hasOnly(...)` allowlists wrapped by `isValid[Entity](incoming())`.
8. `createdAt` and `userId` are immutable after creation; `createdAt` (on create) and `updatedAt` (on create/update) must equal `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. Cross-user profile read: User B requests `get /users/userA`.
2. Identity spoofing on email create: User A writes `/emails/msg1` with `userId: "userB"`.
3. Blanket inbox list: User A lists `/emails` without `where("userId", "==", userA.uid)`.
4. Shadow field injection on settings: User A adds `isAdmin: true` to `/user_settings/userA`.
5. Unverified email spoof: User with `email_verified: false` attempts write to `/users/uid`.
6. ID poisoning: User A writes `/emails/<200-char-junk-id>`.
7. Oversized body DoW: User A writes `/emails/msg1` with `bodyText` of 100 KB.
8. Invalid classification enum: User A writes `/emails/msg1` with `classification: "SUPER_URGENT"`.
9. Notification ownership hijack: User B updates `/notifications/userA_msg1` status to `"sent"`.
10. Immutable field tampering: User A updates `/emails/msg1` changing `gmailMessageId` or `createdAt`.
11. Client timestamp forgery: User A writes `/notifications/userA_msg1` with `createdAt: "1999-01-01"`.
12. Ghost secret storage: User A writes `encryptedAccessToken` into `/gmail_connections/userA`.
