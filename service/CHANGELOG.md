# Changelog — identity

Thay đổi của service này; mới nhất ở trên. `CHANGELOG.md` ở gốc repo là của phần nền (kéo từ repo
cha), không ghi vào đó để khỏi xung đột khi đồng bộ.

- **feat(identity): add GitHub and Google OAuth2/OIDC PKCE SSO** — `service/src/oauth.ts`: luồng Authorization Code + PKCE cho GitHub/Google qua `fetch`, `GET /auth/providers`, `GET /auth/oauth/:provider/{start,callback}`, `POST /auth/oauth/exchange`, `GET /auth/oauth/links`, `POST/DELETE /auth/oauth/link/:provider`; kiểm `state` hằng thời gian (10 phút, 1 lần), chống open redirect `returnTo`, liên kết `(provider, subject)` duy nhất, email đã xác minh trùng tài khoản ACTIVE tự liên kết, tài khoản mới nhận role thấp nhất `SUPPLIER` trong tổ chức riêng, chặn gỡ liên kết cuối khi chưa có mật khẩu, giới hạn tốc độ và ghi audit; test mock HTTP tại `service/test/oauth.test.mjs`, cập nhật `openapi.yaml`, `SERVICE.md`, `.env.example`
- **chore(identity): demo accounts of the operator use @scw.vn** — `sysadmin@scw.vn`, `auditor@scw.vn`, `contact@scw.vn`; chú thích seed không còn trỏ mã cũ. Dữ liệu dev đã có giữ email cũ: xoá `DATA_DIR` hoặc khôi phục dữ liệu demo để seed lại
- **feat(identity): complete sign-in: DTOs, refresh tokens, passwords, invitations, lockout** — DTO cho mọi body `/auth/*`; access token RS256 15 phút + refresh token xoay vòng (cookie `sc_refresh` HttpOnly hoặc body), dùng lại token đã dùng thì thu hồi cả họ; `POST /auth/password`, `forgot-password` (luôn 202), `reset-password` (mã 30 phút); lời mời `POST /auth/invitations`, xem và nhận lời mời; hộp thư đi `mail-outbox` (`GET /auth/outbox` khi demo); khoá tài khoản sau 5 lần sai trong 15 phút; giới hạn theo IP (`AUTH_RATE_LIMIT`, mặc định 10/phút); chính sách mật khẩu NIST; `openapi.yaml` viết lại đủ 18 endpoint; test `auth-flows`, `http`
- **feat(identity): move sign-in, sign-up and accounts into the identity service** — `service/src/auth.ts` (đăng nhập, đăng ký công ty + `ORG_ADMIN`, tài khoản demo, đổi mật khẩu, đăng xuất, `me`), danh bạ seed; token ký bằng `signActorToken` của chassis, `AuthGuard` kiểm thêm tài khoản và `tokenVersion`; cổng 3001; 19 test trong `service/test`; `service/SERVICE.md`, `service/openapi.yaml`

## Unreleased — permission matrix administration

- Own persisted runtime permission revisions through the shared chassis controller, with protected SYSTEM_ADMIN management, required reasons, ceilings, audit and outbox synchronization.
- Document effective/admin/history snapshots, per-cell updates and reset in OpenAPI; add service integration coverage proving that an existing session sees permission changes without restarting.
