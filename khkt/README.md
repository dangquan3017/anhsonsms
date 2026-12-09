# Anh Sơn SafeMap v4.1 — Firebase Realtime Edition

Bản đồ số cảnh báo **ngập lụt & sạt lở đất** tại Anh Sơn, Nghệ An, kết hợp:
- **Firebase Authentication** (Email/Password + duy trì phiên đăng nhập)
- **Cloud Firestore** (thay thế hoàn toàn IndexedDB: CRUD hồ sơ người dùng, báo cáo cộng đồng & luồng tin thời gian thực `onSnapshot`)
- **Firebase App Check** (reCAPTCHA v3 qua biến môi trường)
- **Firestore Security Rules** (`firestore.rules` bảo vệ theo `request.auth.uid` và phân quyền `admin`)
- **Open-Meteo** (dự báo mưa 24h) + **Windy.com** (bản đồ thời tiết động) + **Leaflet** (bản đồ hiện trường)

---

## 1. Cấu trúc thư mục

```text
Du_An_KHKT/
├── index.html                  # Giao diện Vite entry: 10 trang (hash route #/...)
├── public/                     # icon.svg + manifest.webmanifest (thêm vào màn hình chính)
├── firebase.json               # Cấu hình Firebase CLI: rules, hosting, emulator
├── package.json                # Vite, Firebase SDK v11, TypeScript
├── tsconfig.json               # Cấu hình TypeScript
├── vite.config.ts              # Cấu hình build -> dist/
├── firestore.rules             # Quy tắc bảo mật Cloud Firestore (production-minded)
├── netlify.toml                # Cấu hình deploy Netlify
├── vercel.json                 # Cấu hình deploy Vercel
├── .env.example                # Mẫu biến môi trường với REPLACE_WITH_YOUR_...
├── .env.local                  # Biến môi trường cục bộ (không commit lên Git)
└── src/
    ├── main.ts                 # Logic ứng dụng chính, map, biểu đồ, UI & realtime sync
    ├── styles.css              # Giao diện hoàn chỉnh (responsive + in ấn)
    └── lib/
        ├── firebase.ts         # Khởi tạo Firebase App, Auth persistence, Firestore & App Check
        ├── auth.ts             # Đăng ký (tạo users/{uid}), đăng nhập, đăng xuất & xử lý lỗi
        └── firestore.ts        # CRUD + onSnapshot cho users, memberSafetyProfiles, reports, reportContacts, liveAnnouncements
```

### Bố cục trang (v4.1)

| Menu | Route | Nội dung |
|---|---|---|
| Tổng quan | `#/overview` | Thẻ cảnh báo + điểm R, 4 KPI, lối tắt, điểm nóng, tin mới nhất, số khẩn cấp |
| Dự báo | `#/forecast` | Thời tiết hiện tại, biểu đồ mưa 24h, chỉ số R chi tiết, mô phỏng kịch bản |
| Bản đồ | `#/map` | Leaflet + Windy, rủi ro hiện tại, điểm cần chú ý, **nơi an toàn gần nhất** |
| Bảng tin | `#/feed` | Tin hiện trường realtime, lọc theo mức độ, **thông báo khi có tin Nguy hiểm** |
| Báo cáo | `#/reports`, `#/report` | Danh sách (lọc, tìm, in, sao chép liên kết) · Gửi báo cáo mới |
| Tài liệu | `#/guide`, `#/method` | Hướng dẫn, **túi đồ sơ tán**, FAQ · Phương pháp & công thức |
| (header) | `#/account` | Đăng nhập/Đăng ký, hồ sơ an toàn |
| Quản trị | `#/admin` | Chỉ hiện với admin: duyệt, nhật ký, xuất dữ liệu, dữ liệu mẫu |

Liên kết trực tiếp tới một báo cáo: `#/reports?q=<mã báo cáo>`.

---

## 2. Cài đặt & chạy trên máy (Local Development)

1. Cài đặt thư viện:
   ```bash
   npm install
   ```
2. Sao chép `.env.example` thành `.env.local` và điền thông số Firebase Web App của bạn (thay mọi `REPLACE_WITH_YOUR_...`):
   ```bash
   cp .env.example .env.local
   ```
3. Chạy máy chủ phát triển Vite:
   ```bash
   npm run dev
   ```
4. Build kiểm tra trước khi deploy:
   ```bash
   npm run build
   ```
5. *(Khuyến nghị)* Thử nghiệm bằng **Firebase Emulator** để không ghi dữ liệu thử vào dự án thật (cần Java):
   ```bash
   npx firebase-tools emulators:start --only auth,firestore --project demo-safemap
   VITE_USE_EMULATORS=true npm run dev
   ```
   Đăng ký `admin@anhson.vn` trên emulator để có quyền quản trị.

---

## 3. Cấu hình Firebase Console

1. **Authentication:**
   - Vào **Firebase Console → Authentication → Sign-in method** → Bật **Email/Password**.
   - Vào **Settings → Authorized domains** → Thêm domain `.netlify.app` hoặc `.vercel.app` của bạn (giữ `localhost` để test trên máy).
2. **Cloud Firestore:**
   - Tạo database Firestore ở chế độ Production.
   - Mở tab **Rules**, dán toàn bộ nội dung từ tệp `firestore.rules` và bấm **Publish** (hoặc `npx firebase-tools deploy --only firestore:rules`).
   - **Bắt buộc publish lại rules của v4.1**: bản này thêm collection `reportContacts` (số điện thoại riêng tư) — nếu chưa publish, báo cáo vẫn lưu được nhưng số điện thoại sẽ không được lưu.
3. **Firebase App Check (khuyến nghị):**
   - Tạo khóa **reCAPTCHA v3** tại Google reCAPTCHA Admin Console.
   - Vào **Firebase Console → App Check → Apps**, đăng ký ứng dụng Web với reCAPTCHA v3 Site Key.
   - Dán Site Key đó vào `VITE_FIREBASE_RECAPTCHA_SITE_KEY` trong `.env.local` và trên Netlify/Vercel.
   - *(Mẹo test localhost)*: Nếu bật Enforce App Check, hãy thêm debug token khi phát triển cục bộ.
4. **Cấp quyền Quản trị (Admin) để duyệt báo cáo:**
   - Mặc định email quản trị là `admin@anhson.vn`. Đăng ký tài khoản bằng email này trên web → document `users/{uid}` tự động có `role: "admin"` → tab **Quản trị** xuất hiện và mở được.
   - Đổi email quản trị: cập nhật `VITE_ADMIN_EMAILS` trong `.env.local` (và biến môi trường tương tự trên Netlify/Vercel), đồng thời sửa email tương ứng trong `firestore.rules` (`request.auth.token.email == '...'`), rồi build/deploy lại.
   - Cách cũ vẫn dùng được: đăng ký tài khoản thường → vào **Firestore Database → `users/{uid}`** → sửa `role` thành `"admin"`.

---

## 4. Triển khai lên Netlify & Vercel

### Biến môi trường cần khai báo
Cấu hình các biến sau (thay `REPLACE_WITH_YOUR_...`):
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_MEASUREMENT_ID`
- `VITE_FIREBASE_RECAPTCHA_SITE_KEY`
- `VITE_ADMIN_EMAILS` (mặc định `admin@anhson.vn`; phải khớp email được phép trong `firestore.rules`)

> **Lưu ý bảo mật:** Các biến `VITE_FIREBASE_*` là định danh phía client (an toàn để bundle vào trình duyệt khi đi kèm Security Rules & App Check). **Tuyệt đối không** đưa Private Key / Admin SDK JSON (`FIREBASE_SERVICE_ACCOUNT`) hay reCAPTCHA Secret Key vào biến `VITE_*`.

### Trên Netlify
- Đã có sẵn `netlify.toml` (`npm run build`, thư mục `dist`).
- Vào **Site configuration → Environment variables**, thêm toàn bộ biến `VITE_FIREBASE_*` cho **Production** và **Deploy Previews**.
- **Quan trọng:** Vì Vite nhúng `import.meta.env.VITE_*` tại thời điểm build, sau khi thêm hoặc sửa biến môi trường, hãy bấm **Trigger deploy → Clear cache and deploy site**.

### Trên Vercel
- Đã có sẵn `vercel.json` (Framework: Vite, Output: `dist`).
- Vào **Project Settings → Environment Variables**, thêm toàn bộ biến `VITE_FIREBASE_*` và chọn đủ 3 môi trường: **Production**, **Preview**, **Development**.
- Sau khi sửa biến môi trường, vào **Deployments → Redeploy** để build lại với giá trị mới.

---

## 5. Kịch bản Demo Video (8 bước kiểm chứng)

1. **Đăng ký (Sign Up):** Mở tab **Tài khoản → Đăng ký mới**. Kiểm tra Firebase Console thấy tài khoản Auth mới và document `users/{uid}` trong Firestore.
2. **Đăng nhập & Duy trì phiên:** Đăng nhập rồi nhấn `F5` tải lại trang — vẫn giữ nguyên trạng thái đăng nhập.
3. **Lưu dữ liệu thành viên:** Trong **Hồ sơ an toàn & Phương án ứng phó**, nhập khu vực, gói theo dõi, ghi chú và bấm **Lưu hồ sơ lên Firestore**.
4. **Kiểm chứng bền vững:** Nhấn `F5` tải lại trang — hồ sơ `memberSafetyProfiles/{uid}` tự động tải lại đầy đủ từ Firestore.
5. **Mở 2 tab trình duyệt song song:** Đặt Tab 1 và Tab 2 cạnh nhau ở trang **Bảng tin**.
6. **Chứng minh Real-time (`onSnapshot`):** Ở Tab 1, phát một tin ở trang **Bảng tin** (hoặc gửi báo cáo). Tab 2 hiển thị ngay lập tức không cần refresh.
7. **Chứng minh bảo vệ truy cập:** Bấm **Đăng xuất** — Bảng điều khiển riêng tư bị khóa và form gửi báo cáo / phát tin trực tiếp chặn ghi nếu chưa đăng nhập.
8. **Giải thích bảo mật:** Mở `firestore.rules` và `src/lib/firebase.ts` để minh họa cơ chế `request.auth.uid`, App Check và biến môi trường.

---

## 6. Nhật ký thay đổi v4.1

**Sửa lỗi**
- Tab *Quản trị* hiện với khách và vẫn hiện sau khi đăng xuất → chỉ hiện với admin.
- Đăng ký xong, quyền admin/tên hiển thị không nhận ngay (đọc `users/{uid}` trước khi kịp ghi) → dùng listener realtime + tự tạo hồ sơ nếu thiếu.
- Nhật ký kiểm toán của admin có thể trống ngay sau khi đăng ký/đăng nhập → tự thử lại listener.
- Mở thẳng `#/admin` luôn bị đẩy về Tổng quan → chờ xác thực xong rồi mới quyết định.
- Khi chưa cấu hình Firebase, header kẹt mãi ở "Đang kiểm tra tài khoản…".
- Liên kết "Bỏ qua điều hướng" (`#main`) và nút "Về đầu trang" làm đổi trang.
- Nhập tọa độ bằng tay bị bỏ qua nếu trước đó đã chọn trên bản đồ; tóm tắt không cập nhật.
- Bấm "Điểm nóng gần đây" không bay tới điểm trên bản đồ.
- Xác thực hàng loạt / xóa dữ liệu mẫu không bắt lỗi (dừng giữa chừng không báo).
- Leaflet tải từ CDN (lỗi khi CDN bị chặn/mất mạng) → đóng gói qua npm; bỏ subdomain OSM đã ngừng hỗ trợ.
- Nội dung lỗi thời: FAQ vẫn nói dữ liệu lưu trong IndexedDB, phím tắt Alt+1…7, nút "Xóa toàn bộ" không tồn tại.

**Bảo mật (firestore.rules)**
- Trước đây *mọi* thành viên có thể tạo báo cáo `demo: true` ở trạng thái "đã xác thực", vượt qua kiểm duyệt → chỉ admin.
- Tác giả không sửa được các trường kiểm duyệt (`verifiedAt`, `verifiedBy`, `rejectReason`, `demo`).
- Số điện thoại người gửi không còn nằm trong `reports` (ai cũng đọc được) mà lưu ở `reportContacts/{id}`, chỉ tác giả và admin đọc.
- Giới hạn kích thước ảnh trong tài liệu báo cáo.

**Tính năng mới**: nơi an toàn gần nhất + chỉ đường; cảnh báo báo cáo trùng (cùng loại, < 200 m, 24h); thông báo trình duyệt khi có tin Nguy hiểm/R chuyển Nguy hiểm; lọc bảng tin; túi đồ sơ tán lưu vào hồ sơ; số khẩn cấp bấm-để-gọi; sao chép liên kết báo cáo; admin xem SĐT; CSV xuất đủ cột; `Ctrl+Enter` gửi báo cáo; phím mũi tên chuyển tab; manifest cài lên màn hình chính; chế độ Firebase Emulator.

Thư mục `assets/` và `backup-v2-*/` là mã cũ (v2), **không còn được dùng** — có thể xóa.
