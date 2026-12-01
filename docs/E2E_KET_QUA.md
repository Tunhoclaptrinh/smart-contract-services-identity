# Kết quả kiểm tích hợp đầu–cuối (E2E — Việc 10)

Ngày kiểm: `2026-12-01`  
Môi trường: Docker Compose cục bộ (`RABBITMQ_UI_PORT=25680`, gateway `http://127.0.0.1:3000/api/v1`), build trực tiếp từ HEAD hiện tại của các repo `btl-backend-*`.  
Script kiểm: `node scripts/e2e.mjs` và bộ Postman `folder E2E` trong `postman/smart-contract.postman_collection.json`.

---

## 1. Bảng kết quả từng bước

*(Dẫn số liệu từ lần chạy `node scripts/e2e.mjs` trên mã hợp đồng vừa tạo `B010-2026-0010` và `B010-2026-0011`.)*

| Bước | Tên bước | Service chính | Trạng thái | HTTP | `requestId` | Ghi chú / kết quả |
| --- | --- | --- | --- | ---: | --- | --- |
| 1 | Đăng nhập `owner@novaan.vn`, `controller@novaan.vn`, `supplier@phuminh.vn`, `auditor@scw.vn` | `identity` | **PASS** | `200` | `fb807d29-33ee-4b69-92c2-cdc99c2de05d` | JWT RS256 hợp lệ qua gateway |
| 2 | Lấy template (`GET /templates`) & tạo hợp đồng nháp (`POST /contracts`) | `contract` | **PASS** | `201` | `17937d18-9813-4559-92cb-73ad7c33c8a7` | Tạo `B010-2026-0010` (`DRAFT`, 4 mốc) |
| 3 | Sửa mốc (`PUT /contracts/:id/milestones`) | `contract` | **PASS** | `200` | `bb18b8dd-d8ff-4ba3-81dd-3a2722dbc67d` | `version=2`, `state=DRAFT` |
| 4 | Cập nhật thành viên & phân công (`PUT /contracts/:id/members`) | `contract` | **PASS** | `200` | `38313f8e-9266-4c99-88a2-d08b64b82594` | `version=3`, `members=3` |
| 5 | Gửi rà soát (`SUBMIT_REVIEW`) → NCC `CONFIRM` → Mua `CONFIRM` | `contract` | **PASS** | `200` | `196f9db9-5f4d-4a43-8921-dce3d90bc73c` | Chuyển đủ vòng đời tới `AGREED` |
| 6 | Sinh PDF hợp đồng trong signing (`POST /signing-sessions/contracts/:id/document`) | `signing` ↔ `contract` | **FAIL** | `404` | `c14db0bf-c8a5-42d0-abce-256c6d4de696` | `Cannot GET /api/v1/contracts/B010-2026-0010/signing-setup` |
| 7 | Khởi tạo phiên ký (`POST /signing-sessions`) | `signing` ↔ `contract` | **FAIL** | `400` | `874c403c-0401-4c9d-a7f5-298ed6838860` | `UNKNOWN_FIELD:sagaId`, `action: INVALID_OPTION`, `version: INVALID_NUMBER` |
| 8 | Hai bên ký bước 1 & 2 → `ACTIVE` | `signing` | **SKIP** | — | — | Bị chặn do bước 7 chưa tạo được phiên ký |
| 9 | `execution` nhận gói `SCW_CONTRACT_PACKAGE_V1` (`GET /executions/:id`) | `execution` | **SKIP** | — | — | Bị chặn do hợp đồng chưa chuyển `ACTIVE` từ `signing` |
| 10 | Nhật ký kiểm toán có mục mới & `GET /audit/verify` xác nhận chuỗi băm | `audit` | **PASS** | `200` | `d6f56496-b124-4b7e-a597-45495073c21a` | `7/7` chuỗi `ok: true` sau khi chờ outbox xả về RabbitMQ |

---

## 2. Chi tiết các lỗi gãy & chênh lệch hợp đồng liên service (để TV1 giao TV2/TV3/TV4)

### 2.1. Bước 6 — Thiếu endpoint `/contracts/:id/signing-setup` giữa `signing` và `contract`
- **Service liên quan**: `btl-backend-signing` (TV3) gọi sang `btl-backend-contract` (TV2).
- **`requestId`**: `c14db0bf-c8a5-42d0-abce-256c6d4de696` (`HTTP 404 Not Found`).
- **Thông báo lỗi trả về**:
  `Cannot GET /api/v1/contracts/B010-2026-0010/signing-setup`
- **Nguyên nhân**:
  - `btl-backend-signing/service/src/signing.service.ts:266-271` (`fetchSetup`) gọi `GET /contracts/:contractId/signing-setup` sang `CONTRACT_URL`.
  - `btl-backend-contract/service/openapi.yaml` và `ContractsController` chỉ cung cấp `GET /contracts/:id` và `GET /contracts/:id/package` (không có `/contracts/:id/signing-setup`).
- **Đề xuất sửa**:
  - **Phương án 1 (sửa ở `contract` — TV2)**: bổ sung `GET /contracts/:id/signing-setup` trả `{ title, status, documentId, signers, snapshot }` ghép với `package` của hợp đồng (đối chiếu đúng `ContractSigningSetup` mà `signing` mong đợi).
  - **Phương án 2 (sửa ở `signing` — TV3)**: đọc trực tiếp `GET /contracts/:id` + `GET /contracts/:id/package` để lấy trạng thái, `signers`, và `snapshot`.

### 2.2. Bước 7 — Lệch payload/action chuyển trạng thái khi `signing` khóa hợp đồng trên `contract`
- **Service liên quan**: `btl-backend-signing` (TV3) gọi `POST /contracts/:id/transitions` sang `btl-backend-contract` (TV2).
- **`requestId`**: `874c403c-0401-4c9d-a7f5-298ed6838860` (`HTTP 400 Bad Request`).
- **Chi tiết RFC 9457 (`errors[]`) từ `contract`**:
  - `code`: `"UNKNOWN_FIELD:sagaId"`
  - `errors`: `[{ field: "sagaId", code: "UNKNOWN_FIELD" }, { field: "action", code: "INVALID_OPTION" }, { field: "version", code: "INVALID_NUMBER" }]`
- **Nguyên nhân**:
  - `btl-backend-signing/service/src/signing.service.ts:246-264, 348-353` (`transitionContract`) gửi `{ action: "START_SIGNING" | "COMPENSATE_SIGNING" | "ACTIVATE", sagaId }` tới `POST /contracts/:id/transitions` và đọc lại `locked.snapshot` / `locked.signing` từ response.
  - `btl-backend-contract/service/src/contracts/dto.ts:204-209` (`TransitionDto`, `forbidNonWhitelisted: true`) yêu cầu `action` thuộc `["SUBMIT_REVIEW", "REQUEST_CHANGES", "CONFIRM", "CANCEL", "LOCK", "UNLOCK", "ACTIVATE"]` và bắt buộc `version: number`, từ chối `sagaId` (`UNKNOWN_FIELD`). Ngoài ra response của `POST /contracts/:id/transitions` trả `Contract` view chứ không trả `{ snapshot, signing }`.
- **Đề xuất sửa (ở `signing` — TV3)**:
  1. Đọc hợp đồng (`GET /contracts/:id`) để lấy `version` hiện tại và gọi `GET /contracts/:id/package` để lấy `snapshot` (`ContractPackageV1` terms).
  2. Khi gọi `POST /contracts/:id/transitions`: ánh xạ action đúng hợp đồng của `contract` (`LOCK`, `UNLOCK`, `ACTIVATE`), truyền `version` hiện tại thay cho `sagaId` trong body (giữ `sagaId` ở header `Idempotency-Key` hoặc metadata nội bộ).

### 2.3. Rà soát trước cho Bước 9 & Bước 10 (sau khi mở thông ký)
1. **Bước 9 (`signing` phát `contract.activated` → `execution` `ContractPackageDto`)**:
   - `btl-backend-execution/service/src/executions/contract-imports.service.ts:29` chạy `validateSync(pkg, { whitelist: true, forbidNonWhitelisted: true })` trên `ContractPackageDto` (`contract-package.dto.ts`).
   - Theo `btl-backend-contract/service/openapi.yaml:701-755`, `GET /contracts/:id/package` trả thêm các trường `paymentTermDays`, `latePaymentRatePct` trong `contract` và `name` trong từng `milestone`, đồng thời `parties.{buyer,supplier}` mới chỉ có `{ id }` (thiếu `name`) và chưa có `ruleSet`. Khi `signing` đóng gói `SCW_CONTRACT_PACKAGE_V1`, cần lọc đúng schema `contract-package.v1.json` và điền đủ `parties.{buyer,supplier}.name` + `ruleSet` để consumer `execution` không ném `PACKAGE_INVALID` vào DLQ.
2. **Bước 10 (`audit` xác minh chuỗi băm ngay sau loạt request nhanh)**:
   - Khi chạy Postman tốc độ nhanh (<1.5s ngay sau 4 lần `POST /auth/login` liên tiếp), `GET /audit/verify` ghi nhận thoáng qua `identity: ok=false` do `OutboxRelay` chưa xả hết `audit.entry` lên `audit.all`; sau ~3s toàn bộ `7/7` chuỗi băm (`identity`, `contract`, `signing`, `execution`, `decision`, `payment`, `audit`) đều hợp lệ (`ok: true`, `unsealed: 0`).
