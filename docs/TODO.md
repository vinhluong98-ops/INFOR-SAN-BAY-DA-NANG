# TODO – Board (INFOR-SAN-BAY-DA-NANG)

Cách làm: người dùng gửi điểm cần sửa theo đợt; Claude ghi vào đây, chốt rồi mới làm, sửa xong đẩy lên GitHub Pages.

## Đã làm

- [x] **#1 (10/12/2026) 3 ô xem WBS: ô 2 bản vẽ DD, ô 3 SPEC.** Ô 2 ưu tiên layout thuộc bộ DD (nhận theo đường dẫn có `DD` / `TKKT`), khu không có DD thì layout SD. Gói chưa gắn trang DD nào: tự lấy cả bộ DD + SPEC của khu theo mã khu (vd `1F1.1`) để lướt ◀ ▶ chọn. Hạng mục thiếu trang ở ô nào thì lấy danh sách của gói. Đã thử trên máy (chế độ `?local=`): gói Gate 4 → ô 1 phối cảnh 1/4, ô 2 DD Gate 4 1/14, ô 3 SPEC Gate 4-5-6 1/117.
- [x] **#2 (10/12) Sau 📌 / ⊹ vẫn lướt được ◀ ▶**: hình đã lưu đứng đầu, các trang mặc định còn lại theo sau. Đã thử: 📌 trang 3 của DD → lưu đúng, ô vẫn 14 trang.
- [x] **#3 (10/12) Bố cục mặc định**: thêm cột **PHỐI CẢNH** (bộ concept / SD / 3D / scheme, và các file WBS đang dùng làm phối cảnh); cột **BẢN VẼ** rộng gấp đôi; các bộ DD xếp liền theo từng gói, theo mã khu (1F1.1, 1F1.2, 1F1.5), bộ chính trước "Dwg Schedule". Bỏ bản copy trùng (cùng tên + cùng dung lượng, hoặc trùng tên với file có sẵn) – ghi vào `dupes`. Người đã sửa độ rộng / vị trí cột trong "Bố cục của tôi" giữ nguyên cách của mình.
- [x] (10/12) Bộ nhớ đệm PDF giữ 6 file (trước 3): 3 ô xem mở 3 file khác nhau làm ô 1 bị đóng giữa chừng; ô tự tải lại 1 lần nếu bị huỷ.

- [x] **#7 (10/12) Bộ PDF trên bảng báo "Không đọc được file: Transport destroyed"** (sau khi xem 3 ô rồi về bố cục gốc): cột BẢN VẼ mới mở nhiều PDF cùng lúc, bộ nhớ đệm đóng file đang đọc dở và lỗi bị ghi nhớ. Nay đọc khổ trang bằng bản mở riêng, lần lượt; file bị đẩy khỏi bộ nhớ đệm chỉ đóng sau 60 s; lỗi đóng giữa chừng thì thử lại. Đã thử trên máy (xoá bộ nhớ khổ trang, mở 3 ô Gate 4 rồi về bố cục gốc): không bộ nào lỗi.
- [x] **#8 (10/12) Bảng thông tin cho gói (mục lớn) bằng nút <>** trên dòng gói, như hạng mục con: mã gói, bản vẽ minh họa (★ chọn lại), danh sách hạng mục (bấm để mở), SPEC + bản vẽ gộp từ các hạng mục, trang gắn thêm (“＋ vào hạng mục đang mở” khi gói đang mở), file CAD, rà soát gói, ghi chú + hình. Lưu theo id `g:<mã gói>`. Bấm <> lần nữa để đóng. Đã thử trên máy: mở / đóng, lưu mã + ghi chú, bấm hạng mục chuyển sang bảng hạng mục rồi quay lại gói.
- [x] **#9 (10/12) Lưu khung khi đã phóng ra bố cục gốc**: bấm ⤢ trên một ô → thanh xanh “↩ Về 3 ô xem” có thêm nút **📌 Lưu khung này vào ô N**: zoom / kéo tới vùng cần xem rồi bấm, khung trên màn hình lưu làm vùng crop của ô đó và quay về 3 ô. Đã thử trên máy: lưu đúng ô 2, ô mở đúng khung.
- [x] **#10 (10/12) Nút ★ ở thanh dưới khi đang phóng từ ô N**: trước đây ★ đặt “bản vẽ minh họa” (hiện ở ô 1). Nay khi đang ở bố cục gốc sau ⤢ của ô N, ★ thành **“★ Đưa trang này vào ô N”**: lưu trang đã chọn (đúng khung đang thấy; trang nằm ngoài màn hình thì lấy cả trang) vào ô N rồi quay về 3 ô. Ngoài chế độ này ★ vẫn là bản vẽ minh họa. Đã thử trên máy: lưu vào ô 2, bản vẽ minh họa không đổi.
- [x] **#11 (10/12) Bỏ thanh xanh “↩ Về 3 ô xem”**: **Esc** để về 3 ô (đang vẽ thì Esc lần đầu huỷ công cụ). Khi phóng từ ô N, thanh dưới luôn có **📌 Lưu khung này vào ô N** (chưa chọn trang: lưu trang đang mở; chọn 1 trang: lưu trang đó), thay cho nút ★ “Đưa trang này vào ô N”. Đã thử trên máy: Esc về 3 ô, 📌 lưu vào ô 2.
- [x] **#12 (10/12) Pan trong 3 ô thấy các bản vẽ bên cạnh**: mỗi ô vẽ thêm các trang xung quanh theo bố cục gốc (tối đa 40 trang, tải khi kéo tới; viền xanh = trang đang xem). 📌 lưu trang đang nằm **giữa ô** (trang chính hoặc trang lân cận) với đúng khung. Bấm lại hạng mục / bấm đúp ô thì về khung mặc định hoặc khung đã 📌. Trang thuộc bộ đang ẩn trên bảng thì không hiện. Đã thử trên máy: kéo ô 1, ô 2 thấy ảnh / bản vẽ bên cạnh; 📌 ô 2 khi giữa ô là trang khác → lưu đúng trang đó.

## Còn mở

- [ ] **#4 Nút ↶ ↷ trên thanh công cụ vẽ** (hiện chỉ có trên thanh "Sửa bố cục"; Ctrl+Z / Ctrl+Y vẫn dùng được).
- [ ] **#5 Dời khu / gói trong cột WBS** (kéo thả hoặc ↑/↓) – chi tiết trong `_BOARD/TODO.md` trên Drive (09/12).
- [ ] **#6 Gắn hạng mục Gate 4, Gate 5-6 vào đúng trang bộ DD 08/12** (`261208_HUNI_DD Lounge 1-2…`) như đã làm cho Gate 10 – hiện ô 2 / ô 3 đang liệt kê cả bộ để tự chọn.
- [ ] Đợt 26/11 chưa xác nhận trên app thật: Pan giật (rAF), 📌 lưu crop, tìm-thay ⇄, xem cả nhóm trên 1 layout.
- [ ] Tối ưu điện thoại (WBS dọc, nút luôn hiện, gọn thanh trên, thao tác chạm).
- [ ] Dữ liệu còn treo: dự toán `261202 … cap nhat KL Gate 10.xlsx` (sheet KL từ dòng 89); mã 1F1.MT2 trong BOQ; mã chưa có SPEC (SK1, P2, P3, P4, CB1a/b, SH1, CU1, CG1); đơn giá PL03; 7 mục lounge cũ mất liên kết hình crop.