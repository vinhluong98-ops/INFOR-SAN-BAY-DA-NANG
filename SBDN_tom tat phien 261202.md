# SÂN BAY ĐÀ NẴNG – TÓM TẮT PHIÊN (cập nhật 04/12/2026)

> File này dùng để mở chat mới, tiếp tục công việc mà không phải giải thích lại.

## 1. Bối cảnh dự án
- Dự án: hoàn thiện nội thất Boarding Lounge & Toilet, Sân bay Đà Nẵng. Bên mình là **NEM** (nhà thầu).
- Thư mục dự án: `E:\GDRIVE\OS GROUP\16-SAN BAY DA NANG` (Google Drive for desktop, tài khoản vinhluong98@ggdulieu.com).
  - Hồ sơ thầu: `02-INCOMING\01-TENDER\`
  - File chưa lọc: `02-INCOMING\00-CHUA LOC\`
  - File gửi đi: `03-OUTCOMING\`
  - Dữ liệu app: `_BOARD\` (wbs.json, notes\<email>.json, wbsimg\, tools\…)
  - Máy không xoá được file: chuyển vào `_to_delete\` rồi tự xoá tay.
- 7 khu: GF3 (Gate 1-2-3), GF4 (Gate 16-17-18), 1F1.1 (Gate 4), 1F1.2 (Gate 5-6), 1F1.3 (Gate 7), 1F1.4 (Gate 8-9), **1F1.5 = Gate 10** (khu làm lại, có BOQ riêng).
- Phạm vi NEM: chỉ các hạng mục có số note trên phối cảnh (1, 2, E2, E3, E4…; GF3/GF4 thêm sơn tường 18/19). Ký hiệu trên layout là của đơn vị thiết kế. Toilet làm WBS riêng sau.

## 2. App Project Board / INFOR
- Repo: https://github.com/vinhluong98-ops/INFOR-SAN-BAY-DA-NANG (bản cũ: `INFOR`). App chạy GitHub Pages, đọc dữ liệu từ `_BOARD` trên Drive, đăng nhập Google.
- Có tab WBS: khu → gói → nhóm → hạng mục; 3 ô crop (phối cảnh | layout | SPEC), lớp mark, sửa inline, tìm-thay ⇄, 📌 lưu crop, kéo thả cấu trúc; người xem chỉ được ghi chú + vẽ cloud.
- Cách làm việc: chỉnh nhỏ tự làm trên app, ghi lại các điểm cần sửa rồi gửi Claude sửa theo **đợt**; thao tác hàng loạt nhờ Claude.
- Đã xuất `03-OUTCOMING\SBDN_Items checklist_cong truong.pdf` (A3, checklist hạng mục từng khu trừ Gate 10).

## 3. Việc đã làm trong phiên gần nhất (02/12/2026)

### 3.1 Cập nhật khối lượng Gate 10 trong bảng dự toán
- Gốc: `01-TENDER\261201 - Bang du toan goi thau Hoan thien noi that ... - Send - fix.xlsx` (giữ nguyên).
- **Kết quả:** `01-TENDER\261202 - Bang du toan goi thau Hoan thien noi that Boarding Lounge SBDN - cap nhat KL Gate 10.xlsx`
- Sheet **KL**: giữ sàn/tường (mục 1–22); bỏ 2 dòng trần lỗi `#REF!` (trần hiện hữu, không làm); thay 20 dòng đồ rời cũ bằng **42 hạng mục mới** (BE1 → KO2) theo PL03, kèm hình; bỏ phần Toilet Gate 10 (PL01 ghi không bao gồm WC RR10); ghi chú "Thiết bị – NT không bao gồm" cho máy game, bán hàng tự động, ghế massage, EQ/KO.
- Sheet **PL03**: cột Khối lượng giờ link từ KL; đánh lại STT 1–64 (bản cũ trùng 40, 45, 54); sửa tổng phụ I16 thành `I17:I83` (cũ sót BE5, WT1, CG1); sửa tiêu đề thành "PHỤ LỤC 03".
- **Còn chờ:** mở bằng Excel kiểm tra sheet KL từ dòng 89 (vị trí hình); đồ rời mới chỉ có số lượng, chưa có kích thước diễn giải; đơn giá PL03 cột H vẫn trống.

### 3.2 Cập nhật WBS Gate 10 trên app
- **Lounge Gate 10 (1F1.5):** 64 hạng mục (thay 33 mục cũ), diện tích 679,81 m² (cũ 765 m²); chia nhóm Hoàn thiện sàn / tường / Nội thất liền tường / Đồ rời; mỗi mục gắn mã SPEC, bản vẽ DD, file DWG, ghi chú khác gì so với BOQ Rev.00. Sàn là đá ST1/ST2/ST3, NEM làm (theo PL02).
- **Toilet Gate 10 (RR10):** giữ 17 hạng mục theo BOQ Rev.00, thành **hạng mục riêng**, ghi chú chờ thông tin toilet (sẽ cập nhật sau). Ghi chú/chỉnh tay cũ vẫn còn.
- Cảnh báo còn lại:
  - Mã chưa có trong SPEC: SK1, P2, P3, P4, CB1a/b, SH1, CU1, CG1.
  - Chưa có 3D/SPEC, NEM tạm tính giá: Quầy thanh toán, Ghế CH3, mặt bàn CT2.
  - Thiết bị NEM không làm: CB2–CB4, SE1/SE2, RX1, ghế massage, WT1, EQ1–EQ6, KO1/KO2.
  - **1F1.MT2** (inox xước tường chỗ cây nước) có trong SPEC nhưng chưa có dòng BOQ → cần kiểm tra có sót không.
- 7 mục lounge cũ đã gắn hình (tường laminate, sơn hiệu ứng, cột trang trí, gỗ ghép cột, vách lam khu Kid, ghế bench, quầy cổng) không còn trong BOQ mới → hình vẫn lưu trong dữ liệu, có thể gắn lại cho mục mới.
- Backup: `_BOARD\tools\wbs_v2_before_g10_boq_261202.json`. Script: `_BOARD\tools\update_g10_boq.py` (có BOQ Gate 10 mới thì chạy lại). Lần này chỉ đổi dữ liệu trên Drive, không đổi code GitHub.

## 4. Việc tiếp theo
1. Kiểm tra file 261202 bằng Excel; xác nhận 1F1.MT2.
2. Gửi đợt chỉnh sửa app tiếp theo (nếu có).
3. Cập nhật Toilet RR10 khi có thông tin.
4. Khi WBS đủ thông tin: lập **báo giá toàn dự án** vào form Excel báo giá riêng (có tiến độ + đơn giá).

## 5. Ghi chú kỹ thuật cho Claude
- Kết nối thư mục trên app Claude desktop (+ → Add folder) để dùng device_bash (`$HOME/mnt/16-SAN BAY DA NANG`).
- Ghi file về Drive: stage trước, commit với `expectedMtimeMs`; Drive hay đồng bộ chậm/ghi đè → đọc lại kiểm tra sau khi ghi.
- LibreOffice trên máy không mở nổi file dự toán (24 MB) → kiểm tra bằng đối chiếu giá trị, đặt `fullCalcOnLoad`.
- Push GitHub: `git -c push.negotiate=true push origin HEAD:main`.
