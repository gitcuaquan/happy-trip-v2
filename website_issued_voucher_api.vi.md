# Website: thêm "Voucher riêng" và "Ưu đãi khách mới"

Dành cho team website happytrip.vn. Tài liệu này mô tả từng API: **hiện tại** đang trả gì, **cập nhật** thêm gì, và
**website cần làm** gì.

- Đơn vị tiền: VNĐ. Mỗi chuyến chỉ dùng **một** ưu đãi.
- Thời gian trong API là UTC, website hiển thị theo giờ Việt Nam (GMT+7).
- **Trường không có giá trị sẽ không xuất hiện trong JSON** (không phải `null`).

## 1. Có gì mới

| Loại (`type`) | Tên hiển thị (`label`) | Ai nhận được | Trạng thái |
|---|---|---|---|
| `Voucher` | Voucher khách cũ | Khách có chuyến hoàn thành trước ngày chốt của chiến dịch | Đã có |
| `ReferralCredit` | Số dư giới thiệu | Khách đã giới thiệu người khác | Đã có |
| `ReferralWelcome` | Khách mới được giới thiệu | Khách chưa có chuyến hoàn thành, có SĐT người giới thiệu hợp lệ | Đã có |
| `IssuedVoucher` | **Voucher riêng** | Đúng khách được nhân viên HappyTrip tặng (đền bù, hỗ trợ, mời đi lại), khách mới hay cũ | **Mới** |
| `NewCustomer` | **Ưu đãi khách mới** | Khách chưa có chuyến hoàn thành, khi có chiến dịch khách mới | **Mới** |

Khách **không nhập mã** cho voucher riêng: voucher tự hiện khi đặt xe. `voucher_code` (VD `HT-7KQ9X2`) chỉ để khách
đọc khi gọi tổng đài.

### Tóm tắt theo API

| API | Thay đổi | Website |
|---|---|---|
| `POST api/customer_app/send-login-otp` | Không | Không cần sửa |
| `POST api/customer_app/verify-login-otp` | Không | Không cần sửa |
| `POST api/order/discount-options` | Thêm 2 loại ưu đãi, 3 trường | **Cần sửa** (mục 3) |
| `POST api/order/by-ajax` | `discount` nhận thêm `voucher_id` | **Cần sửa** (mục 4) |
| `GET api/customer_app/vouchers` | Thêm `type` và 3 trường | **Cần sửa** (mục 5) |
| `GET api/customer_app/referral-credits` | Không | Không cần sửa (mục 6) |
| `POST api/order/hook` → `confirm-otp/{secret}` | Không, vẫn không áp dụng ưu đãi | Không cần sửa |

Không có API mới, không đổi URL, không bỏ trường cũ.

> **Nếu website chưa sửa:** các ưu đãi cũ vẫn chạy bình thường. Nhưng `discount-options` có thể trả về voucher riêng;
> nếu khách chọn mà website không gửi `voucher_id`, đặt xe sẽ lỗi `Khách hàng không có ưu đãi này`.

## 2. Luồng gọi API

Luồng giữ nguyên như hiện tại:

```
A. Khách chưa đăng nhập
   Form + giá (preview-v2) → [Đặt xe]
     → send-login-otp → verify-login-otp → lưu token
     → discount-options → có ưu đãi: popup cho khách chọn / danh sách rỗng: đặt luôn
     → by-ajax (+ discount)

B. Khách đã có token
   Form + giá (preview-v2)
     → discount-options → khối "Ưu đãi" trong form
   [Đặt xe] → by-ajax (+ discount)

C. Trang "Ưu đãi của tôi"
     → vouchers + referral-credits
```

`preview-v2` là API tính giá website đang dùng. Các API ở mục 3 đến 6 cần header `Authorization: Bearer <customer token>`.

**Đăng nhập (không đổi)**

| API | Body | Kết quả |
|---|---|---|
| `send-login-otp` | `{ "phone": "0912345678" }` | `{ "status": true, "message": "success" }` |
| `verify-login-otp` | `{ "phone": "0912345678", "otp": "123456" }` | `{ "token": "…", "customer": { … } }` |

## 3. `POST api/order/discount-options`: ưu đãi dùng được cho chuyến này

### Hiện tại

```json
{ "price_guest_after": 1000000, "referrer_phone": "0987654321" }
```

- `price_guest_after` (bắt buộc): giá từ `preview-v2`.
- `referrer_phone` (không bắt buộc): gửi khi khách bấm "Áp dụng" ở ô SĐT người giới thiệu.
- Số điện thoại khách luôn lấy từ token.

```json
[
  {
    "type": "Voucher",
    "label": "Voucher khách cũ",
    "campaign_id": "66a…",
    "campaign_name": "Khách cũ quay lại T1",
    "amount": 100000,
    "eligible": true,
    "expires_at": "2027-01-15T17:00:00Z"
  },
  {
    "type": "ReferralCredit",
    "label": "Số dư giới thiệu",
    "amount": 300000,
    "eligible": true,
    "expires_at": "2027-03-01T03:00:00Z",
    "available_balance": 450000,
    "credit_count": 5
  }
]
```

### Cập nhật

Request không đổi. Kết quả có thể có thêm hai loại:

```json
[
  {
    "type": "IssuedVoucher",
    "label": "Voucher riêng",
    "voucher_id": "676a1f…",
    "voucher_code": "HT-7KQ9X2",
    "voucher_note": "Xin lỗi vì chuyến đón trễ",
    "amount": 100000,
    "eligible": true,
    "expires_at": "2027-01-19T17:00:00Z"
  },
  {
    "type": "NewCustomer",
    "label": "Ưu đãi khách mới",
    "campaign_id": "677b…",
    "campaign_name": "Khách mới T1/2027",
    "amount": 80000,
    "eligible": true,
    "expires_at": "2027-01-31T17:00:00Z"
  },
  {
    "type": "ReferralWelcome",
    "label": "Khách mới được giới thiệu",
    "amount": 0,
    "eligible": false,
    "reason": "Nhập SĐT người giới thiệu",
    "requires_referrer": true
  }
]
```

| Trường mới | Chỉ có ở | Dùng để |
|---|---|---|
| `voucher_id` | `IssuedVoucher` | Gửi lại khi đặt xe |
| `voucher_code` | `IssuedVoucher` | Hiển thị |
| `voucher_note` | `IssuedVoucher` | Hiển thị, là nội dung nhân viên viết cho khách |

- Danh sách sắp xếp: dùng được trước, giảm nhiều trước.
- Chỉ trả về ưu đãi dùng được với giá chuyến này, cộng `ReferralWelcome` khi đang chờ SĐT người giới thiệu. Voucher
  chưa đạt giá tối thiểu hoặc đang giữ cho chuyến khác không có trong danh sách này.
- Mỗi khách chỉ có **một** ưu đãi chuyến đầu: khi một chuyến đang giữ `NewCustomer` hoặc `ReferralWelcome`, cả hai
  không còn trong danh sách. Chuyến bị hủy thì có lại.

### Website cần làm

1. Hiển thị hai loại mới, mỗi ưu đãi một lựa chọn, kèm "Không dùng ưu đãi" (mặc định). Không tự chọn sẵn.
   ```
   (•) Không dùng ưu đãi
   ( ) Voucher riêng                         −100.000đ
       Xin lỗi vì chuyến đón trễ · HT-7KQ9X2 · HSD 19/01/2027
   ( ) Ưu đãi khách mới                       −80.000đ
       Khách mới T1/2027 · HSD 31/01/2027
   ( ) Khách mới được giới thiệu
       [SĐT người giới thiệu      ] [Áp dụng]
   ```
2. Phân biệt các lựa chọn bằng `type` + `voucher_id` hoặc `campaign_id`. Một khách có thể có **nhiều** voucher riêng,
   nên không dùng riêng `type` làm khóa.
3. HSD của voucher = `expires_at` **trừ 1 giây**, theo GMT+7 (mục 7).

Các quy tắc cũ giữ nguyên:

- Gọi lại API khi giá đổi (dịch vụ, lộ trình, ngày đi).
- Danh sách rỗng: ẩn khối ưu đãi.
- Ô SĐT người giới thiệu chỉ hiện khi có `requires_referrer: true`. Khi `eligible: false`, hiển thị `reason`.
- SĐT trên form khác SĐT đăng nhập (đặt hộ): ẩn khối ưu đãi, không gửi `discount`.

Lỗi: `401` khi không có customer token; `400` `Thiếu giá chuyến để tính ưu đãi`.

## 4. `POST api/order/by-ajax`: đặt xe

### Hiện tại

Body là payload đặt xe website đang gửi, thêm `discount` (không bắt buộc):

| Khách chọn | `discount` |
|---|---|
| Voucher khách cũ | `{ "type": "Voucher", "campaign_id": "66a…" }` |
| Số dư giới thiệu | `{ "type": "ReferralCredit" }` |
| Khách mới được giới thiệu | `{ "type": "ReferralWelcome", "referrer_phone": "0987654321" }` |
| Không dùng ưu đãi | Không gửi `discount` |

### Cập nhật

| Khách chọn | `discount` |
|---|---|
| **Voucher riêng** | `{ "type": "IssuedVoucher", "voucher_id": "676a1f…" }` |
| **Ưu đãi khách mới** | `{ "type": "NewCustomer", "campaign_id": "677b…" }` |

Kết quả `200` (các trường liên quan):

```json
{
  "id": "…",
  "short_id": "12345678",
  "price_guest_after": 1000000,
  "price_customer_pay": 900000,
  "discount": {
    "type": "IssuedVoucher",
    "label": "Voucher riêng",
    "voucher_id": "676a1f…",
    "voucher_code": "HT-7KQ9X2",
    "amount": 100000,
    "state": "Reserved",
    "state_label": "Đang giữ"
  }
}
```

### Website cần làm

1. Gửi `voucher_id` cho `IssuedVoucher`, `campaign_id` cho `NewCustomer`. Không gửi `voucher_code` thay cho `voucher_id`.
2. Không gửi số tiền giảm: server tính lại theo giá chuyến.
3. Màn hình kết quả: **Giá chuyến** `price_guest_after`, **Ưu đãi** `−discount.amount`, **Thanh toán cho tài xế**
   `price_customer_pay`.

### Lỗi `400` (dạng text, hiển thị nguyên văn)

| Thông báo | Khi nào |
|---|---|
| `Khách hàng không có ưu đãi này` | Ưu đãi hết hạn, đã thu hồi, không phải của khách, hoặc thiếu `voucher_id` / `campaign_id` |
| `Đang giữ cho chuyến 12345678` | Ưu đãi đang giữ cho chuyến khác |
| `Đã sử dụng ở chuyến 12345678` | Voucher đã dùng |
| `Chỉ áp dụng chuyến từ 750,000đ` | Giá server tính thấp hơn mức tối thiểu |
| `Ưu đãi đang được dùng cho chuyến khác` | Hai chuyến đặt cùng lúc với một ưu đãi |
| `Không có quyền áp dụng ưu đãi cho số điện thoại này` | SĐT trên form khác SĐT đăng nhập |
| `Số đơn tạo đã đạt giới hạn. Liên hệ admin để đặt thêm chuyến.` | Khách có quá nhiều đơn đang mở |

Khi gặp lỗi ưu đãi, đơn **chưa** được tạo: gọi lại `discount-options`, cho khách chọn lại rồi gửi lại `by-ajax`.

## 5. `GET api/customer_app/vouchers`: trang "Ưu đãi của tôi"

### Hiện tại

Không có body. Chỉ trả voucher khách cũ, và **không có** trường `type`:

```json
[
  {
    "campaign_id": "66a…",
    "campaign_name": "Khách cũ quay lại T1",
    "issued_at": "2026-12-31T17:00:00Z",
    "expires_at": "2027-01-15T17:00:00Z",
    "tiers": [
      { "min_price": 750000, "amount": 50000 },
      { "min_price": 1000000, "amount": 100000 }
    ],
    "state": "Available",
    "status": "Khả dụng"
  }
]
```

### Cập nhật

Mỗi phần tử có thêm `type`. Danh sách có thêm voucher riêng và ưu đãi khách mới; voucher chiến dịch đứng trước:

```json
[
  {
    "type": "NewCustomer",
    "campaign_id": "677b…",
    "campaign_name": "Khách mới T1/2027",
    "issued_at": "2026-12-31T17:00:00Z",
    "expires_at": "2027-01-31T17:00:00Z",
    "tiers": [ { "min_price": 0, "amount": 50000 }, { "min_price": 1000000, "amount": 80000 } ],
    "state": "Available",
    "status": "Khả dụng"
  },
  {
    "type": "IssuedVoucher",
    "voucher_id": "676a1f…",
    "voucher_code": "HT-7KQ9X2",
    "voucher_note": "Xin lỗi vì chuyến đón trễ",
    "issued_at": "2026-12-20T07:32:00Z",
    "expires_at": "2027-01-19T17:00:00Z",
    "tiers": [ { "min_price": 0, "amount": 100000 } ],
    "state": "Reserved",
    "status": "Đang giữ cho chuyến",
    "order_id": "66b…",
    "order_short_id": "12345678"
  }
]
```

| Trường | Ý nghĩa |
|---|---|
| `type` | **Mới.** `Voucher`, `NewCustomer` hoặc `IssuedVoucher` |
| `campaign_id`, `campaign_name` | Chỉ có ở `Voucher`, `NewCustomer` |
| `voucher_id`, `voucher_code`, `voucher_note` | **Mới.** Chỉ có ở `IssuedVoucher` |
| `tiers` | Giảm `amount` cho chuyến có giá từ `min_price`; áp dụng mức cao nhất đạt được. `min_price` = 0 là mọi chuyến |
| `state` | `Available` (dùng được) hoặc `Reserved` (đang giữ cho một chuyến) |
| `order_id`, `order_short_id` | Chuyến đang giữ voucher, chỉ có khi `Reserved` |

Voucher đã dùng, hết hạn hoặc bị thu hồi không được trả về.

### Website cần làm

1. Tiêu đề thẻ: `IssuedVoucher` dùng `voucher_note` và hiện thêm `voucher_code`; loại khác dùng `campaign_name`.
2. `min_price` = 0: hiển thị "Giảm 100.000đ mọi chuyến" thay vì "từ 0đ". Mức khác: "Giảm 50.000đ cho chuyến từ 750.000đ".
3. `Reserved`: hiển thị "Đang dùng cho chuyến `order_short_id`".

```
┌──────────────────────────────────────────────┐
│ Xin lỗi vì chuyến đón trễ          Khả dụng  │
│ Voucher riêng · HT-7KQ9X2                    │
│ Giảm 100.000đ mọi chuyến                     │
│ HSD 19/01/2027                               │
└──────────────────────────────────────────────┘
```

Voucher có ở trang này nhưng không có khi đặt xe là bình thường: giá chuyến chưa đạt mức tối thiểu, hoặc voucher đang
giữ cho chuyến khác.

## 6. `GET api/customer_app/referral-credits`: số dư giới thiệu

**Không thay đổi, website không cần sửa.** Ghi lại để tham khảo:

```json
{
  "summary": {
    "balance": 120000,
    "reserved_amount": 30000,
    "max_rate": 0.3,
    "next_expiring_amount": 20000,
    "next_expires_at": "2027-03-20T08:40:00Z"
  },
  "details": [
    {
      "id": "66f…",
      "amount": 100000,
      "remaining": 20000,
      "reserved_amount": 30000,
      "issued_at": "2026-09-20T08:40:00Z",
      "expires_at": "2027-03-20T08:40:00Z",
      "referee_phone": "0987***321"
    },
    {
      "id": "670…",
      "amount": 100000,
      "remaining": 100000,
      "reserved_amount": 0,
      "issued_at": "2026-10-05T03:12:00Z",
      "expires_at": "2027-04-05T03:12:00Z",
      "referee_phone": "0912***678"
    }
  ]
}
```

| Trường | Ý nghĩa |
|---|---|
| `summary.balance` | Tổng số dư còn dùng được, không gồm phần đang giữ |
| `summary.reserved_amount` | Tổng đang giữ cho các chuyến chưa kết thúc |
| `summary.max_rate` | Mỗi chuyến trừ tối đa `max_rate` × giá chuyến |
| `summary.next_expiring_amount`, `next_expires_at` | Phần sắp hết hạn sớm nhất; không có khi `balance` = 0 |
| `details[]` | Từng lần nhận, sắp hết hạn trước: `amount` ban đầu, `remaining` còn lại, `reserved_amount` đang giữ |

Hiển thị thành **một thẻ số dư**, không tách từng lần nhận thành voucher riêng lẻ: khách không chọn được từng phần, hệ
thống tự trừ phần sắp hết hạn trước.

## 7. Cách hiển thị hạn sử dụng

`expires_at` của voucher là 00:00 giờ Việt Nam của ngày **sau** ngày cuối cùng dùng được. Phải trừ 1 giây trước khi
hiển thị, nếu không sẽ dư một ngày:

| `expires_at` | Hiển thị đúng | Nếu không trừ |
|---|---|---|
| `2027-01-19T17:00:00Z` | HSD 19/01/2027 | ~~20/01/2027~~ |

Áp dụng cho `Voucher`, `NewCustomer`, `IssuedVoucher`. Số dư giới thiệu là thời điểm chính xác nên hiển thị thẳng.

## 8. Checklist cho website

- [ ] Khối ưu đãi hiển thị `IssuedVoucher` và `NewCustomer`
- [ ] Khách có 2 voucher riêng: chọn được đúng từng cái
- [ ] `by-ajax` gửi `voucher_id` cho voucher riêng, `campaign_id` cho ưu đãi khách mới
- [ ] Màn hình kết quả hiện đúng `price_customer_pay`
- [ ] Trang "Ưu đãi của tôi" hiện thẻ voucher riêng, không bị trống tiêu đề
- [ ] HSD trừ 1 giây; `min_price` = 0 hiện "mọi chuyến"
- [ ] Lỗi ưu đãi khi đặt xe: hiện thông báo, tải lại danh sách, cho chọn lại
- [ ] Hủy chuyến: voucher dùng lại được
