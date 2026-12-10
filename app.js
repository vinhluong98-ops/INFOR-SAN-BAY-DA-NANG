/* Project Board v1 — xem tài liệu dự án từ Google Drive (_BOARD/board.json) */
(() => {
"use strict";
const CFG = window.BOARD_CONFIG || {};
const $ = (s) => document.querySelector(s);
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
const SCOPES = "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email";
const params = new URLSearchParams(location.search);

/* ---------------- trạng thái ---------------- */
let token = null, tokenExp = 0, tokenClient = null, me = null;
let src = null;            // nguồn dữ liệu: Drive hoặc local (?local=URL để thử)
let origReady = null;
let board = null, index = null, notes = {}, myNotesFileId = null;
let view = { x: 40, y: 40, s: 0.1 };
const world = $("#world"), vp = $("#viewport");
const pageEls = [];        // {it, el, img, level}
let cropTarget = null, cropFromPopup = false, regionMode = null;
let tool = "select";
let baseBoard = null, L = null, layoutOwner = "base", editMode = false;
const sel = new Set(), nodeEls = new Map();

/* ---------------- tiện ích ---------------- */
function fail(msg) {
  console.error(msg);
  $("#empty").classList.remove("hidden");
  $("#emptyMsg").textContent = "⚠ " + msg;
  $("#emptyMsg").style.color = "#b91c1c";
  status(msg, 8000);
}
let stTimer;
function status(msg, ms = 2500) { const s = $("#status"); s.textContent = msg; s.classList.add("show"); clearTimeout(stTimer); if (ms) stTimer = setTimeout(() => s.classList.remove("show"), ms); }
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
// chuẩn hoá từng ký tự, giữ nguyên độ dài để tô sáng đúng vị trí
function normC(s) { let o = ""; for (const c of s) { const n = norm(c); o += n.length === 1 ? n : (n ? n[0] : c); } return o; }
function folderIdFrom(s) { if (!s) return ""; const m = s.match(/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || s.match(/^([\w-]{10,})$/); return m ? m[1] : ""; }

/* ---------------- Google đăng nhập ---------------- */
function initAuth() {
  if (!CFG.clientId) { $("#emptyMsg").textContent = "Chưa cấu hình clientId trong config.js."; return; }
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CFG.clientId, scope: SCOPES,
    error_callback: (e) => {
      const t = e && e.type;
      fail(t === "popup_failed_to_open" ? "Trình duyệt chặn cửa sổ đăng nhập Google. Hãy cho phép popup cho trang này rồi bấm lại."
        : t === "popup_closed" ? "Cửa sổ đăng nhập Google đã bị đóng. Bấm lại để đăng nhập."
        : "Đăng nhập lỗi: " + (t || "không rõ"));
      if (pendingReject) { const f = pendingReject; pendingReject = null; pendingAuth = null; f(new Error("đăng nhập chưa xong")); }
    },
    callback: async (r) => {
      if (r.error) { fail("Đăng nhập lỗi: " + r.error + (r.error_description ? " – " + r.error_description : "")); return; }
      token = r.access_token; tokenExp = Date.now() + (r.expires_in - 60) * 1000;
      $("#btnLogin").classList.add("hidden");
      if (!me) { try { me = await (await gfetch("https://www.googleapis.com/oauth2/v3/userinfo")).json(); $("#user").textContent = me.email; } catch (e) {} }
      if (pendingAuth) { const f = pendingAuth; pendingAuth = null; pendingReject = null; f(); }
    }
  });
  $("#btnLogin").onclick = () => tokenClient.requestAccessToken({ prompt: "" });
}
let pendingAuth = null, pendingReject = null;
function ensureToken() {
  if (token && Date.now() < tokenExp) return Promise.resolve();
  if (!tokenClient) return Promise.reject(new Error("Chưa nạp được đăng nhập Google. Tải lại trang (Ctrl+F5) rồi thử lại."));
  $("#emptyMsg").style.color = ""; $("#emptyMsg").textContent = "Đang chờ đăng nhập Google… (nếu không thấy cửa sổ, hãy cho phép popup)";
  return new Promise((res, rej) => { pendingAuth = res; pendingReject = rej; tokenClient.requestAccessToken({ prompt: token ? "" : undefined }); });
}
async function gfetch(url, opt = {}) {
  await ensureToken();
  opt.headers = Object.assign({}, opt.headers, { Authorization: "Bearer " + token });
  let r = await fetch(url, opt);
  if (r.status === 401) { token = null; await ensureToken(); opt.headers.Authorization = "Bearer " + token; r = await fetch(url, opt); }
  if (!r.ok) throw new Error(r.status + " " + (await r.text()).slice(0, 200));
  return r;
}

/* ---------------- nguồn Drive ---------------- */
function DriveSource(rootId) {
  const paths = {};  // đường dẫn tương đối -> id
  const fmeta = {};
  let lastErr = "";
  const API = "https://www.googleapis.com/drive/v3/files";
  const q = (s) => encodeURIComponent(s);
  async function list(folderId) {
    let out = [], pt = "";
    do {
      const r = await (await gfetch(`${API}?q=${q(`'${folderId}' in parents and trashed=false`)}&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pt ? "&pageToken=" + pt : ""}`)).json();
      out = out.concat(r.files); pt = r.nextPageToken;
    } while (pt);
    return out;
  }
  async function walk(prefix, folderId, onlyBoard) {
    const queue = [[prefix, folderId]];
    let running = 0;
    await new Promise((done) => {
      const next = () => {
        if (!queue.length && !running) return done();
        while (queue.length && running < 6) {
          const [pre, id] = queue.shift(); running++;
          list(id).then((fs) => {
            for (const f of fs) {
              const p = pre ? pre + "/" + f.name : f.name;
              if (f.mimeType === "application/vnd.google-apps.folder") {
                if (onlyBoard && !pre && f.name !== "_BOARD") continue;
                if (!onlyBoard && !pre && f.name === "_BOARD") continue;
                if (/^(pages|text)$/.test(f.name) && pre === "_BOARD") { paths[p + "/"] = f.id; if (f.name === "pages") queue.push([p, f.id]); continue; }
                paths[p + "/"] = f.id; queue.push([p, f.id]);
              } else { paths[p] = f.id; fmeta[p] = { size: +f.size || 0, mt: f.modifiedTime || "" }; }
            }
          }).catch((e) => { lastErr = e.message; status("Lỗi đọc Drive: " + e.message, 6000); }).finally(() => { running--; next(); });
        }
      };
      next();
    });
  }
  let wbsFolderP = null;
  const textCache = {};
  return {
    kind: "drive", lastError: () => lastErr,
    async init() { await walk("", rootId, true); },
    async indexOriginals() { await walk("", rootId, false); },
    has: (p) => !!paths[p],
    id: (p) => paths[p],
    async json(p) { if (!paths[p]) throw new Error("Không thấy " + p); return (await gfetch(`${API}/${paths[p]}?alt=media&supportsAllDrives=true`)).json(); },
    async blobUrl(p) { if (!paths[p]) throw new Error("Không thấy " + p); return URL.createObjectURL(await (await gfetch(`${API}/${paths[p]}?alt=media&supportsAllDrives=true`)).blob()); },
    async text(docId) {
      if (textCache[docId]) return textCache[docId];
      const tf = paths["_BOARD/text/"];
      const r = await (await gfetch(`${API}?q=${q(`'${tf}' in parents and name='${docId}.json' and trashed=false`)}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json();
      if (!r.files.length) return null;
      return (textCache[docId] = await (await gfetch(`${API}/${r.files[0].id}?alt=media&supportsAllDrives=true`)).json());
    },
    async pdfData(p, onProg) {
      await (origReady || Promise.resolve());
      if (!paths[p]) throw new Error("Chưa thấy file gốc trên Drive: " + p);
      const r = await gfetch(`${API}/${paths[p]}?alt=media&supportsAllDrives=true`);
      const total = +r.headers.get("content-length") || 0;
      if (!r.body || !total) return r.arrayBuffer();
      const rd = r.body.getReader(), chunks = []; let got = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; onProg && onProg(got, total); }
      const out = new Uint8Array(got); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
      return out.buffer;
    },
    openUrl(p) { const id = paths[p]; return id ? `https://drive.google.com/file/d/${id}/view` : null; },
    async saveImage(blob) {
      let f = paths["_BOARD/wbsimg/"];
      if (!f) {
        wbsFolderP = wbsFolderP || (async () => {
          const r = await (await gfetch(API + "?supportsAllDrives=true", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "wbsimg", mimeType: "application/vnd.google-apps.folder", parents: [paths["_BOARD/"]] }) })).json();
          if (!r.id) throw new Error("không tạo được thư mục hình"); return (paths["_BOARD/wbsimg/"] = r.id);
        })();
        try { f = await wbsFolderP; } catch (e) { wbsFolderP = null; throw e; }
      }
      const fd = new FormData();
      fd.append("metadata", new Blob([JSON.stringify({ name: "wbs_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + ".jpg", parents: [f], mimeType: "image/jpeg" })], { type: "application/json" }));
      fd.append("file", blob);
      const r = await (await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true", { method: "POST", body: fd })).json();
      if (!r.id) throw new Error("Drive không nhận hình"); return r.id;
    },
    async imageUrl(id) { return URL.createObjectURL(await (await gfetch(`${API}/${id}?alt=media&supportsAllDrives=true`)).blob()); },
    async ensureFolder(dir) { // tạo dần các thư mục con nếu chưa có
      let cur = "", parent = rootId;
      for (const part of dir.split("/")) {
        cur = cur ? cur + "/" + part : part;
        if (paths[cur + "/"]) { parent = paths[cur + "/"]; continue; }
        const r = await (await gfetch(API + "?supportsAllDrives=true", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: part, mimeType: "application/vnd.google-apps.folder", parents: [parent] }) })).json();
        if (!r.id) throw new Error("không tạo được thư mục " + cur);
        parent = paths[cur + "/"] = r.id;
      }
      return parent;
    },
    async upload(file, dir, onProg) {
      await (origReady || Promise.resolve());
      const fid = await this.ensureFolder(dir);
      const nm = file.name.normalize("NFC"), m = nm.match(/^(.*?)(\.[^.]*)?$/);
      let name = nm, p = dir + "/" + name, k = 2;
      while (paths[p]) { name = m[1] + " (" + k++ + ")" + (m[2] || ""); p = dir + "/" + name; }
      const type = file.type || "application/octet-stream", UP = "https://www.googleapis.com/upload/drive/v3/files?supportsAllDrives=true&fields=id,size,modifiedTime&uploadType=";
      let res;
      const init = await gfetch(UP + "resumable", { method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type }, body: JSON.stringify({ name, parents: [fid] }) });
      const loc = init.headers.get("Location");
      if (loc) {
        res = await new Promise((ok, bad) => {
          const x = new XMLHttpRequest(); x.open("PUT", loc); x.setRequestHeader("Content-Type", type);
          x.upload.onprogress = (e) => onProg && e.total && onProg(e.loaded, e.total);
          x.onload = () => (x.status < 300 ? ok(JSON.parse(x.responseText || "{}")) : bad(new Error(x.status + " " + x.responseText.slice(0, 150))));
          x.onerror = () => bad(new Error("mất kết nối khi tải lên")); x.send(file);
        });
      } else if (file.size < 5e6) { // dự phòng khi trình duyệt không đọc được địa chỉ tải lên
        const fd = new FormData();
        fd.append("metadata", new Blob([JSON.stringify({ name, parents: [fid] })], { type: "application/json" })); fd.append("file", file);
        res = await (await gfetch(UP + "multipart", { method: "POST", body: fd })).json();
      } else throw new Error("Drive không trả địa chỉ tải lên cho file lớn");
      if (!res.id) throw new Error("Drive không nhận file");
      paths[p] = res.id; fmeta[p] = { size: +res.size || file.size, mt: res.modifiedTime || new Date().toISOString() };
      return { path: p, size: fmeta[p].size, mt: fmeta[p].mt };
    },
    async files() { await (origReady || Promise.resolve()); return Object.keys(fmeta).filter((p) => !p.startsWith("_BOARD/")).map((p) => ({ path: p, size: fmeta[p].size, mt: fmeta[p].mt })); },
    async canWrite() { // quyền ghi vào thư mục _BOARD (link chỉ xem → false)
      try { const r = await (await gfetch(`${API}/${paths["_BOARD/"] || rootId}?fields=capabilities(canAddChildren,canEdit)&supportsAllDrives=true`)).json(); return !(r.capabilities && r.capabilities.canAddChildren === false); } catch (e) { return true; }
    },
    key: rootId,
    async loadNotes() {
      const nf = paths["_BOARD/notes/"]; if (!nf) return {};
      const fs = await list(nf), out = {};
      await Promise.all(fs.filter((f) => f.name.endsWith(".json")).map(async (f) => {
        try { const d = await (await gfetch(`${API}/${f.id}?alt=media`)).json(); out[f.name.replace(/\.json$/, "")] = d; if (me && f.name === me.email + ".json") myNotesFileId = f.id; } catch (e) {}
      }));
      return out;
    },
    async saveNotes(data) {
      const body = JSON.stringify(data);
      if (myNotesFileId) {
        await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${myNotesFileId}?uploadType=media`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body });
        return;
      }
      let nf = paths["_BOARD/notes/"];
      if (!nf) {
        const r = await (await gfetch(API + "?supportsAllDrives=true", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "notes", mimeType: "application/vnd.google-apps.folder", parents: [paths["_BOARD/"]] }) })).json();
        nf = paths["_BOARD/notes/"] = r.id;
      }
      const meta = { name: me.email + ".json", parents: [nf], mimeType: "application/json" };
      const fd = new FormData();
      fd.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
      fd.append("file", new Blob([body], { type: "application/json" }));
      const r = await (await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true", { method: "POST", body: fd })).json();
      myNotesFileId = r.id;
    }
  };
}

/* ---------------- nguồn local (thử nghiệm: ?local=<url thư mục dự án>) ---------------- */
const localImgs = new Map();
function LocalSource(base) {
  base = base.replace(/\/$/, "") + "/";
  const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
  const textCache = {};
  return {
    kind: "local", async init() {}, async indexOriginals() {}, has: () => true,
    async json(p) { return (await fetch(base + enc(p))).json(); },
    async blobUrl(p) { return base + enc(p); },
    async pdfData(p) { return (await fetch(base + enc(p))).arrayBuffer(); },
    async text(id) { return textCache[id] || (textCache[id] = await (await fetch(base + "_BOARD/text/" + id + ".json")).json()); },
    openUrl(p) { return base + enc(p); },
    async saveImage(blob) { const id = "L" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); localImgs.set(id, blob); return id; },
    async imageUrl(id) { const b = localImgs.get(id); return b ? URL.createObjectURL(b) : ""; },
    async files() { try { return await (await fetch(base + "_BOARD/filelist.json")).json(); } catch (e) { return []; } },
    async loadNotes() { try { return JSON.parse(localStorage.getItem("pb_notes") || "{}"); } catch (e) { return {}; } },
    async saveNotes(d) { const all = JSON.parse(localStorage.getItem("pb_notes") || "{}"); all[me.email] = d; localStorage.setItem("pb_notes", JSON.stringify(all)); }
  };
}

/* ---------------- mở bảng ---------------- */
async function openBoard() {
  $("#empty").classList.add("hidden");
  status("Đang đọc danh sách file…", 0);
  await src.init();
  if (src.kind === "drive" && !src.has("_BOARD/board.json")) throw new Error((src.lastError() ? "Drive báo lỗi: " + src.lastError() + " — " : "") + "Không thấy _BOARD/board.json trong thư mục. Hãy dán link đúng thư mục dự án (thư mục chứa _BOARD) và đảm bảo tài khoản đang đăng nhập có quyền xem.");
  status("Đang tải bố cục…", 0);
  baseBoard = await src.json("_BOARD/board.json"); L = null; layoutOwner = "base";
  try { coll = JSON.parse(localStorage.getItem("pb_coll") || "{}"); } catch (e) { coll = {}; }
  $("#projName").textContent = baseBoard.project;
  document.title = baseBoard.project + " – Project Board";
  rebuildBoard();
  fitAll();
  status(`Đã mở: ${Object.keys(board.docs).length} tài liệu, ${board.items.filter((i) => i.type === "page").length} trang`);
  src.json("_BOARD/index.json").then((d) => { index = d.pages; index.forEach((p) => { p.text = p.text.normalize("NFC"); p.n = normC(p.text); }); index.push(...pendingIdx); pendingIdx = []; $("#q").placeholder = `Tìm trong ${index.length} trang… (Ctrl+F)`; }).catch(() => status("Chưa có index.json – không tìm kiếm được", 5000));
  src.json("_BOARD/wbs.json").then((w) => { if (w && w.zones) { wbsBase = w; applyWbsEdits(); $("#btnWbs").classList.remove("hidden"); document.querySelector("[data-tab=wbs]").classList.remove("hidden"); renderWbs(); scheduleRebuild(); } }).catch(() => {});
  origReady = src.indexOriginals();
  origReady.then(async () => { origDone = true; try { files = await src.files(); } catch (e) { files = []; } filesDone = true; scheduleRebuild(); });
  const cw = src.canWrite ? src.canWrite() : Promise.resolve(true);
  Promise.all([src.loadNotes(), cw]).then(([n, ok]) => {
    canWrite = ok; notes = n;
    if (!ok && me) { try { const loc = JSON.parse(localStorage.getItem(roKey()) || "null"); if (loc) notes[me.email] = loc; } catch (e) {} status("Bạn đang xem ở chế độ chỉ xem: ghi chú, khoanh mây được lưu trên máy này", 6000); }
    initLayoutAfterNotes(); if (wbs) renderWbs();
  }).catch((e) => console.warn(e));
}
const roKey = () => "pb_ro_notes:" + ((src && src.key) || "local");

/* ---------------- vẽ / tải ảnh theo màn hình ---------------- */
let rafPending = false;
function apply() {
  world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.s})`;
  world.style.setProperty("--inv", (1 / view.s).toFixed(4));
  $("#zoomInfo").textContent = Math.round(view.s * 1000) / 10 + "%";
  if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; updateImages(); }); }
}
const cache = new Map(); // path -> url
let inflight = 0; const queue = [];
function loadImg(path, cb) {
  if (cache.has(path)) { const u = cache.get(path); cache.delete(path); cache.set(path, u); return cb(u); }
  queue.push([path, cb]); pump();
}
function pump() {
  while (inflight < 6 && queue.length) {
    const [path, cb] = queue.pop(); // ưu tiên yêu cầu mới nhất
    inflight++;
    src.blobUrl(path).then((u) => { cache.set(path, u); trim(); cb(u); }).catch(() => {}).finally(() => { inflight--; pump(); });
  }
}
function trim() {
  let full = [...cache.keys()].filter((k) => !k.endsWith("_t.webp"));
  while (full.length > 60) { const k = full.shift(); const u = cache.get(k); cache.delete(k); if (u.startsWith("blob:")) URL.revokeObjectURL(u); }
}
function updateImages() {
  if (!board) return;
  scheduleHi();
  const W = vp.clientWidth, H = vp.clientHeight, m = 300;
  queue.length = 0;
  for (const p of pageEls) {
    const it = p.it;
    const sx = it.x * view.s + view.x, sy = it.y * view.s + view.y, sw = it.w * view.s, sh = it.h * view.s;
    const vis = sx + sw > -m && sx < W + m && sy + sh > -m && sy < H + m;
    if (!vis) continue;
    if (it.kind === "sheet") { if (!p.built) buildSheetEl(p); continue; }
    if (it.kind === "pdf") { if (p.level < 1 && !p.failed) queueRender(p); continue; }
    const want = sw > 480 ? 2 : 1;
    if (p.level >= want) continue;
    const path = want === 2 ? it.src : it.thumb;
    loadImg(path, (u) => { if (p.level < want) { p.img.src = u; p.level = want; } });
  }
}

/* ---------------- PDF gốc: vẽ lại nét khi phóng to ---------------- */
const pdfDocs = new Map(), pdfFail = new Set();
if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = "lib/pdf.worker.min.js?v=3";
/* lưu file gốc PDF vào bộ nhớ trình duyệt (Cache API): lần sau mở không phải tải lại từ Drive */
async function cachedBytes(path, onProg) {
  const f = files.find((x) => x.path === path), ver = f ? (f.size || "") + "-" + (f.mt || "") : "";
  const key = "https://pb.cache/f/" + encodeURIComponent(path) + "?v=" + encodeURIComponent(ver);
  let C = null; try { C = ver && window.caches ? await caches.open("pb-files-v1") : null; } catch (e) {}
  if (C) { try { const r = await C.match(key); if (r) return await r.arrayBuffer(); } catch (e) {} }
  const buf = await src.pdfData(path, onProg);
  if (C) try {
    for (const k of await C.keys()) if (k.url.startsWith("https://pb.cache/f/" + encodeURIComponent(path) + "?")) await C.delete(k); // bỏ bản cũ của cùng file
    await C.put(key, new Response(buf.slice(0)));
  } catch (e) {}
  return buf;
}
function getPdf(docId) {
  if (pdfDocs.has(docId)) { const e = pdfDocs.get(docId); pdfDocs.delete(docId); pdfDocs.set(docId, e); return e.promise; }
  const d = board.docs[docId];
  // file chưa có trong danh sách (danh sách file trên Drive chưa tải xong): báo rõ, không ghi lỗi vĩnh viễn
  if (!d) { const e = new Error("NODOC"); e.noDoc = docId; return Promise.reject(e); }
  const promise = (async () => {
    status(`Đang tải file gốc: ${d.name} …`, 0);
    try {
      const buf = await cachedBytes(d.path, (g, t) => status(`Đang tải file gốc: ${d.name} – ${Math.round(g / 1048576)}/${Math.round(t / 1048576)} MB`, 0));
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
      status("Đã tải xong: " + d.name, 1500);
      return pdf;
    } catch (e) { pdfFail.add(docId); pdfDocs.delete(docId); status("Không mở được file gốc " + d.name + ": " + e.message, 6000); throw e; }
  })();
  pdfDocs.set(docId, { promise });
  // giữ tối đa 6 file: 3 ô xem có thể mở 3 file khác nhau cùng lúc, cộng các file trên bảng
  // file bị đẩy ra chỉ đóng sau 60 s: chỗ khác có thể đang đọc dở (đóng ngay -> "Transport destroyed")
  while (pdfDocs.size > 6) { const k = pdfDocs.keys().next().value; const e = pdfDocs.get(k); pdfDocs.delete(k); e.promise.then((p) => setTimeout(() => p.destroy(), 60000)).catch(() => {}); }
  return promise;
}
function dropHi(p) { if (p.canvas) { p.canvas.remove(); p.canvas = null; } p.hiW = 0; p.job = 0; }
let hiTimer, jobSeq = 0, hiBusy = false;
function scheduleHi() { clearTimeout(hiTimer); hiTimer = setTimeout(doHi, 300); }
async function doHi() {
  if (!board || !window.pdfjsLib) return;
  if (hiBusy) { scheduleHi(); return; }
  const W = vp.clientWidth, H = vp.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cands = [];
  for (const p of pageEls) {
    const it = p.it, d = board.docs[it.doc];
    if (!d || d.kind !== "pdf" || it.kind === "sheet" || pdfFail.has(it.doc)) continue;
    const sx = it.x * view.s + view.x, sy = it.y * view.s + view.y, sw = it.w * view.s, sh = it.h * view.s;
    const vw = Math.min(sx + sw, W) - Math.max(sx, 0), vh = Math.min(sy + sh, H) - Math.max(sy, 0);
    if (vw <= 0 || vh <= 0 || sw < 650) { if (p.canvas) dropHi(p); continue; }
    cands.push({ p, sw, area: vw * vh });
  }
  cands.sort((a, b) => b.area - a.area);
  hiBusy = true;
  try {
    for (const { p, sw } of cands.slice(0, 3)) {
      const it = p.it, need = Math.min(sw * dpr, 7000);
      if (p.hiW && p.hiW >= need * 0.85) continue;
      const job = (p.job = ++jobSeq);
      let pdf, page;
      try { pdf = await getPdf(it.doc); page = await pdf.getPage(it.page); } catch (e) { continue; }
      const v0 = page.getViewport({ scale: 1 });
      const scale = Math.min(need / v0.width, 7000 / Math.max(v0.width, v0.height));
      let v = page.getViewport({ scale });
      const maxPx = 36e6; if (v.width * v.height > maxPx) v = page.getViewport({ scale: scale * Math.sqrt(maxPx / (v.width * v.height)) });
      const cv = document.createElement("canvas"); cv.width = Math.floor(v.width); cv.height = Math.floor(v.height);
      const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: ctx, viewport: v }).promise;
      if (p.job !== job) continue; // đã có yêu cầu mới hơn
      cv.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;display:block";
      if (p.canvas) p.canvas.remove();
      p.el.insertBefore(cv, p.img.nextSibling); p.canvas = cv; p.hiW = cv.width;
    }
  } catch (e) { console.warn("hi-res:", e); }
  hiBusy = false;
}

/* ---------------- điều hướng ---------------- */
function zoomAt(f, cx, cy) {
  const ns = Math.min(8, Math.max(0.005, view.s * f));
  view.x = cx - (cx - view.x) * (ns / view.s); view.y = cy - (cy - view.y) * (ns / view.s); view.s = ns; apply();
}
function focusRect(r, pad = 0.05, anim = true) {
  const W = vp.clientWidth, H = vp.clientHeight;
  // chừa chỗ cho thanh danh mục / kết quả tìm kiếm đang mở
  const L = $("#side").classList.contains("hidden") ? 0 : $("#side").offsetWidth;
  const R = $("#results").classList.contains("hidden") ? 0 : $("#results").offsetWidth;
  const AW = Math.max(200, W - L - R), CX = L + AW / 2;
  const s = Math.min(AW / (r.w * (1 + 2 * pad)), H / (r.h * (1 + 2 * pad)));
  const tgt = { s, x: CX - (r.x + r.w / 2) * s, y: H / 2 - (r.y + r.h / 2) * s };
  if (!anim) { view = tgt; return apply(); }
  const a = { ...view }, t0 = performance.now();
  const step = (t) => { const k = Math.min(1, (t - t0) / 350), e = 1 - Math.pow(1 - k, 3);
    const ls = Math.exp(Math.log(a.s) + (Math.log(tgt.s) - Math.log(a.s)) * e);
    // nội suy theo tâm màn hình để không bị lệch
    const ca = { x: (W / 2 - a.x) / a.s, y: (H / 2 - a.y) / a.s }, ct = { x: (W / 2 - tgt.x) / tgt.s, y: (H / 2 - tgt.y) / tgt.s };
    const cx = ca.x + (ct.x - ca.x) * e, cy = ca.y + (ct.y - ca.y) * e;
    view = { s: ls, x: W / 2 - cx * ls, y: H / 2 - cy * ls }; apply(); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function fitAll() {
  if (!board || !board.groups.length) return;
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const g of board.groups) { x0 = Math.min(x0, g.x); y0 = Math.min(y0, g.y); x1 = Math.max(x1, g.x + g.w); y1 = Math.max(y1, g.y + g.h); }
  y0 -= 260; // chừa chỗ cho nút điều khiển phía trên vùng
  focusRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, 0.02);
}

/* chuột & cảm ứng */
let drag = null, spaceDown = false;
const pointers = new Map();
vp.addEventListener("wheel", (e) => {
  e.preventDefault();
  const r = vp.getBoundingClientRect();
  if (e.ctrlKey || !e.deltaX && Math.abs(e.deltaY) >= 50 && e.deltaMode === 0 && Number.isInteger(e.deltaY)) zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
  else if (e.deltaMode === 1) zoomAt(Math.exp(-e.deltaY * 0.05), e.clientX - r.left, e.clientY - r.top);
  else { view.x -= e.deltaX; view.y -= e.deltaY; apply(); }
}, { passive: false });
/* zoom vùng (🔍 / Z): kéo 1 khung trên bảng → phóng tới khung đó, dùng 1 lần rồi tự tắt */
var zoomBox = false;
function setZoomBox(on) {
  zoomBox = !!on; vp.classList.toggle("zbox", zoomBox); $("#btnZoomBox").classList.toggle("on", zoomBox);
  if (zoomBox) status("Kéo khung quanh chỗ cần xem (Esc để huỷ)", 4000);
}
$("#btnZoomBox").onclick = () => setZoomBox(!zoomBox);
vp.addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".pin")) world.querySelectorAll(".pin.open").forEach((x) => x.classList.remove("open"));
  if (e.button === 0 && !spaceDown) {
    if (e.target.closest("#world button")) return;
    if (e.target.closest(".note,.pin")) return;
    if (e.target.closest(".tx") && !e.target.closest(".txh")) return;
    if (!editMode && e.target.closest(".lnk")) return;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (e.button === 0 && !spaceDown && pointers.size === 1) {
    if (zoomBox) { e.preventDefault(); eDrag = { type: "zbox", pid: e.pointerId, sx: e.clientX, sy: e.clientY, moved: false }; vp.setPointerCapture(e.pointerId); return; }
    if (tool === "note") { e.preventDefault(); pointers.delete(e.pointerId); addNoteAt(e); return; }
    if (tool === "pin") { e.preventDefault(); pointers.delete(e.pointerId); addPinAt(e); return; }
    if (DRAW[tool]) { e.preventDefault(); if (!startDraw(e)) pointers.delete(e.pointerId); return; }
    if (shapePointerDown(e)) return;
    if (editMode && me && editPointerDown(e)) return;
  }
  vp.setPointerCapture(e.pointerId);
  if (pointers.size === 1) { drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }; vp.classList.add("panning"); }
  else drag = null;
});
vp.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (eDrag) { if (e.pointerId === eDrag.pid) eDragMove(e); return; }
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]; const pa = e.pointerId === [...pointers.keys()][0] ? prev : a, pb = e.pointerId === [...pointers.keys()][1] ? prev : b;
    const d0 = Math.hypot(pa.x - pb.x, pa.y - pb.y), d1 = Math.hypot(a.x - b.x, a.y - b.y);
    const r = vp.getBoundingClientRect(), cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
    view.x += ((a.x + b.x) - (pa.x + pb.x)) / 2; view.y += ((a.y + b.y) - (pa.y + pb.y)) / 2;
    if (d0 > 0) zoomAt(d1 / d0, cx, cy); else apply();
  } else if (drag) { view.x = drag.vx + e.clientX - drag.x; view.y = drag.vy + e.clientY - drag.y; drag.moved = true; apply(); }
});
const up = (e) => {
  if (eDrag && e.pointerId === eDrag.pid) eDragEnd(e, e.type === "pointercancel");
  else if (drag && e.type === "pointerup" && e.button === 0 && !spaceDown && pointers.size === 1 && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) boardClick(e);
  pointers.delete(e.pointerId); if (!pointers.size) { drag = null; vp.classList.remove("panning"); }
};
vp.addEventListener("pointerup", up); vp.addEventListener("pointercancel", up);
window.addEventListener("keydown", (e) => {
  const typing = e.target.closest("input,textarea,[contenteditable=true]");
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") { e.preventDefault(); $("#q").focus(); $("#q").select(); return; }
  if (typing) { if (e.key === "Escape") e.target.blur(); return; }
  if (!$("#modal").classList.contains("hidden")) { if (e.key === "Escape") closeModal(); return; }
  if (me && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (me && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
  if (selShape && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); deleteShape(); return; }
  if (editMode && sel.size && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); deleteSelection(); return; }
  if (editMode && sel.size && e.key.startsWith("Arrow")) { e.preventDefault(); nudgeSel(e.key, e.shiftKey ? 100 : 10); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "b") { $("#dbToggle").click(); return; }
  if (e.key === " ") spaceDown = true;
  if (e.shiftKey && (e.key === "!" || e.code === "Digit1")) { e.preventDefault(); fitAll(); }
  else if (e.key === "v" || e.key === "V") setTool("select");
  else if (e.key === "n" || e.key === "N") setTool("note");
  else if (e.key === "p" || e.key === "P") setTool("pin");
  else if (e.key === "c" || e.key === "C") setTool("cloud");
  else if (e.key === "r" || e.key === "R") setTool("rect");
  else if (e.key === "a" || e.key === "A") setTool("arrow");
  else if (e.key === "t" || e.key === "T") setTool("text");
  else if (e.key === "h" || e.key === "H") setTool("hl");
  else if (e.key === "x" || e.key === "X") setTool("crop");
  else if ((e.key === "z" || e.key === "Z") && !($("#wv") && !$("#wv").classList.contains("hidden"))) setZoomBox(!zoomBox);
  else if (e.key === "e" || e.key === "E") setEditMode(!editMode);
  else if (e.key === "\\") $("#side").classList.toggle("hidden");
  else if (e.key === "Escape" && zoomBox) setZoomBox(false); // Esc đầu tiên chỉ huỷ zoom vùng
  else if (e.key === "Escape") {
    const back = wvAway && wvCtx && tool === "select" && !regionMode; // đang ở bố cục gốc từ 3 ô xem: Esc để quay về
    setTool("select"); clearHl(); if (sel.size) { sel.clear(); applySelection(); } if (selShape) { selShape = null; placeShapes(); }
    if (back) wvShow();
  }
  else if (e.key === "Enter" || e.key === "F3") stepResult(e.shiftKey ? -1 : 1);
  else if (e.key === "+" || e.key === "=") zoomAt(1.25, vp.clientWidth / 2, vp.clientHeight / 2);
  else if (e.key === "-") zoomAt(0.8, vp.clientWidth / 2, vp.clientHeight / 2);
});
window.addEventListener("keyup", (e) => { if (e.key === " ") spaceDown = false; });
window.addEventListener("resize", apply);
function setTool(t) { tool = t; if (t !== "crop") { cropTarget = null; cropFromPopup = false; if (regionMode) { regionMode = null; if (wvCtx) wvShow(); } } document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t)); vp.classList.toggle("tool-note", t !== "select"); }
document.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
$("#btnFit").onclick = fitAll;
$("#btnSide").onclick = () => $("#side").classList.toggle("hidden");
$("#btnNotes").onclick = () => { world.classList.toggle("hide-notes"); status(world.classList.contains("hide-notes") ? "Đã ẩn ghi chú, ghim, hình vẽ" : "Hiện ghi chú, ghim, hình vẽ"); };

/* ---------------- tìm kiếm ---------------- */
let results = [], cur = -1, hlEls = [];
let qTimer;
$("#q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(search, 200); });
$("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); stepResult(e.shiftKey ? -1 : 1); } if (e.key === "Escape") { $("#q").value = ""; search(); } });
$("#rClose").onclick = () => { $("#results").classList.add("hidden"); clearHl(); };
function terms(q) { return norm(q).split(/\s+/).filter((t) => t.length > 0); }
function search() {
  const q = $("#q").value.trim(); clearHl();
  if (!q || !index) { results = []; $("#results").classList.add("hidden"); $("#qInfo").textContent = ""; return; }
  const nq = norm(q), ts = terms(q), phrase = ts.length > 1;
  results = [];
  for (const p of index) {
    let score = 0;
    if (phrase && p.n.includes(nq)) score += 100;
    let all = true;
    for (const t of ts) { const c = p.n.split(t).length - 1; if (!c) { all = false; break; } score += Math.min(c, 10); }
    if (all) results.push({ p, score });
  }
  results.sort((a, b) => b.score - a.score);
  $("#qInfo").textContent = results.length ? `${results.length} trang` : "Không thấy";
  const list = $("#rList"); list.innerHTML = "";
  $("#rCount").textContent = `${results.length} trang có “${q}”`;
  results.slice(0, 300).forEach((r, i) => {
    const d = board.docs[r.p.doc];
    const row = el("div", "res");
    row.appendChild(el("div", "rt", `${d.name} — tr. ${r.p.page}`));
    const sn = el("div", "rs"); sn.innerHTML = snippet(r.p.text, ts); row.appendChild(sn);
    row.onclick = () => goResult(i);
    list.appendChild(row);
  });
  $("#results").classList.toggle("hidden", !results.length); if (results.length) $("#wbsd").classList.add("hidden");
  cur = -1;
}
function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
function snippet(text, ts) {
  const n = normC(text); let i = n.indexOf(ts[0]); if (i < 0) i = 0;
  const a = Math.max(0, i - 60), b = Math.min(text.length, i + 140);
  let s = text.slice(a, b), ns = n.slice(a, b), out = "", k = 0;
  // tô sáng theo vị trí trên chuỗi đã chuẩn hoá (cùng độ dài với chuỗi gốc sau NFC)
  const marks = [];
  for (const t of ts) { let j = ns.indexOf(t); while (j >= 0) { marks.push([j, j + t.length]); j = ns.indexOf(t, j + t.length); } }
  marks.sort((x, y) => x[0] - y[0]);
  for (const [x, y] of marks) { if (x < k) continue; out += esc(s.slice(k, x)) + "<mark>" + esc(s.slice(x, y)) + "</mark>"; k = y; }
  return (a ? "…" : "") + out + esc(s.slice(k)) + (b < text.length ? "…" : "");
}
function stepResult(dir) { if (!results.length) return; goResult((cur + dir + results.length) % results.length); }
async function goResult(i) {
  cur = i; const r = results[i];
  document.querySelectorAll(".res").forEach((e, j) => e.classList.toggle("cur", j === i));
  const row = document.querySelectorAll(".res")[i]; if (row) row.scrollIntoView({ block: "nearest" });
  const pe = await revealPage(r.p.doc, r.p.page); if (!pe) return;
  clearHl(); pe.el.classList.add("focus");
  const t = await src.text(r.p.doc).catch(() => null);
  const ts = terms($("#q").value);
  let boxes = [];
  if (t && t.pages[r.p.page - 1]) {
    for (const w of t.pages[r.p.page - 1]) { const nw = norm(w[4]); if (ts.some((x) => nw.includes(x) || (x.includes(nw) && nw.length > 2))) boxes.push(w); }
  }
  for (const w of boxes) {
    const h = el("div", "hl"); Object.assign(h.style, { left: w[0] * 100 + "%", top: w[1] * 100 + "%", width: (w[2] - w[0]) * 100 + "%", height: (w[3] - w[1]) * 100 + "%" });
    pe.el.appendChild(h); hlEls.push(h);
  }
  hlEls.push(pe.el);
  const it = pe.it;
  if (boxes.length) {
    // phóng tới vùng có từ khoá (rộng ít nhất 1/3 trang)
    let x0 = Math.min(...boxes.map((b) => b[0])), y0 = Math.min(...boxes.map((b) => b[1])), x1 = Math.max(...boxes.map((b) => b[2])), y1 = Math.max(...boxes.map((b) => b[3]));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, ww = Math.max(x1 - x0 + 0.1, 0.5), hh = Math.max(y1 - y0 + 0.1, 0.5);
    focusRect({ x: it.x + (cx - ww / 2) * it.w, y: it.y + (cy - hh / 2) * it.h, w: ww * it.w, h: hh * it.h }, 0.05);
  } else focusRect(it, 0.04);
}
function clearHl() { for (const h of hlEls) { if (h.classList.contains("pg")) h.classList.remove("focus"); else h.remove(); } hlEls = []; }

/* ---------------- ghi chú ---------------- */
let saveTimer;
function myNotes() { const k = me ? me.email : "local"; if (!notes[k]) notes[k] = { author: me ? (me.name || me.email) : "local", notes: [], wbs: {} }; return notes[k]; }
/* ----- kéo thả file từ máy vào một vùng: tải lên Drive (DROP_DIR) và đặt bộ vào vùng đó ----- */
function colAt(e) { const p = toWorld(e); return (board && board.groups.find((g) => p.x >= g.x && p.x <= g.x + g.w)) || null; }
function markDrop(id) { world.querySelectorAll(".grp.drop").forEach((x) => x.classList.remove("drop")); if (id) { const d = world.querySelector(`.grp[data-gid="${CSS.escape(id)}"]`); if (d) d.classList.add("drop"); } }
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
vp.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; const g = colAt(e); markDrop(g && g.id); });
vp.addEventListener("dragleave", (e) => { if (!vp.contains(e.relatedTarget)) markDrop(null); });
vp.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return; e.preventDefault(); markDrop(null);
  const g = colAt(e); if (!g) return status("Thả file vào bên trong một vùng trên bảng", 3000);
  dropFiles([...e.dataTransfer.files], g.id);
});
let dropBusy = false;
async function dropFiles(fl, colId) {
  if (!src || src.kind !== "drive" || !src.upload) return status("Chỉ thêm file được khi mở bảng từ Google Drive", 4000);
  if (!edOK()) return;
  if (dropBusy) return status("Đang tải lên đợt trước, chờ xong rồi thả tiếp", 3000);
  fl = fl.filter((f) => f.size > 0 || f.type);
  if (!fl.length) return status("Chưa hỗ trợ kéo thả cả thư mục – hãy chọn các file bên trong", 4000);
  dropBusy = true;
  try {
    if (!origDone) status("Đang đọc danh sách file trên Drive…", 0);
    await (origReady || Promise.resolve());
    if (layoutOwner !== me.email) { myNotes().layout = L = normL(L ? clone(L) : null); layoutOwner = me.email; renderLayoutSel(); }
    const cols = colList(); let ordN = Math.max(-1, ...[...SETS.values()].filter((s) => setColOf(s, cols) === colId).map(ordOf)) + 1;
    let ok = 0;
    for (let i = 0; i < fl.length; i++) {
      const f = fl[i];
      try {
        const r = await src.upload(f, DROP_DIR, (g, t) => status(`Đang tải lên Drive ${i + 1}/${fl.length}: ${f.name} – ${Math.round((g / t) * 100)}%`, 0));
        files.push(r); L.sets["x" + hashStr(r.path)] = { col: colId, ord: ordN++ }; ok++;
      } catch (err) { status("Không tải lên được " + f.name + ": " + err.message, 8000); await new Promise((res) => setTimeout(res, 2500)); }
    }
    if (ok) { commit(); rebuildBoard(); status(`Đã thêm ${ok} file vào vùng · lưu trên Drive: ${DROP_DIR}`, 5000); }
  } finally { dropBusy = false; }
}
function toWorld(e) { const r = vp.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.s, y: (e.clientY - r.top - view.y) / view.s }; }
function addNoteAt(e) {
  if (!me) { status("Cần đăng nhập để ghi chú", 3000); return; }
  const p = toWorld(e);
  const n = { id: Date.now().toString(36), x: Math.round(p.x), y: Math.round(p.y), s: Math.round(1 / view.s * 100) / 100, text: "", t: new Date().toISOString() };
  myNotes().notes.push(n); renderNotes(); setTool("select");
  setTimeout(() => { const t = world.querySelector(`.note[data-id="${n.id}"] .txt`); if (t) t.focus(); }, 0);
}
function renderNotes() {
  world.querySelectorAll(".note").forEach((e) => e.remove());
  for (const [owner, d] of Object.entries(notes)) {
    const mine = me && owner === me.email;
    for (const n of d.notes || []) {
      const box = el("div", "note" + (mine ? " mine" : "")); box.dataset.id = n.id;
      Object.assign(box.style, { left: n.x + "px", top: n.y + "px", transform: `scale(${n.s || 1})` });
      const t = el("div", "txt"); t.textContent = n.text; t.contentEditable = mine ? "true" : "false";
      t.addEventListener("input", () => { n.text = t.innerText; n.t = new Date().toISOString(); queueSave(); });
      box.appendChild(t);
      box.appendChild(el("div", "au", (d.author || owner) + " · " + (n.t || "").slice(0, 10)));
      if (mine) {
        const del = el("button", "del", "✕"); del.title = "Xoá ghi chú";
        del.onclick = () => { if (!confirm("Xoá ghi chú này?")) return; d.notes = d.notes.filter((x) => x !== n); renderNotes(); queueSave(); };
        box.appendChild(del);
        // kéo ghi chú bằng phần chân
        box.addEventListener("pointerdown", (e) => {
          if (e.target === t || e.target === del) return;
          e.stopPropagation(); box.setPointerCapture(e.pointerId);
          const sx = e.clientX, sy = e.clientY, ox = n.x, oy = n.y;
          const mv = (ev) => { n.x = Math.round(ox + (ev.clientX - sx) / view.s); n.y = Math.round(oy + (ev.clientY - sy) / view.s); box.style.left = n.x + "px"; box.style.top = n.y + "px"; };
          const upf = () => { box.removeEventListener("pointermove", mv); box.removeEventListener("pointerup", upf); queueSave(); };
          box.addEventListener("pointermove", mv); box.addEventListener("pointerup", upf);
        });
      }
      world.appendChild(box);
    }
  }
}
function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!canWrite) { try { localStorage.setItem(roKey(), JSON.stringify(myNotes())); status("Đã lưu ghi chú trên máy này (chế độ chỉ xem)", 1500); } catch (e) {} return; }
    try { await src.saveNotes(myNotes()); status("Đã lưu ghi chú", 1200); } catch (e) { status("Lưu ghi chú lỗi: " + e.message, 6000); }
  }, 1200);
}


/* ---------------- WBS Dictionary ---------------- */
let canWrite = true; // false khi tài khoản chỉ có quyền xem thư mục dự án
function edOK() { if (!me) { status("Đăng nhập để chỉnh sửa", 3000); return false; } if (!canWrite) { status("Bạn đang ở chế độ chỉ xem – chỉ ghi chú, khoanh mây được", 3500); return false; } return true; }
let wbs = null, wbsBase = null, wbsCur = null, wbsOnlyWarn = false, wbsQ = "";
/* ----- thêm / xoá hạng mục thủ công (lưu trong ghi chú trên Drive, cả nhóm thấy; xoá là ẩn, khôi phục được) ----- */
const addCache = new Map();
function wbsDelOf(id) { let best = null; for (const d of Object.values(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.del && (!best || r.del.ts > best.ts)) best = r.del; } return !!(best && best.on); }
function wbsAdded() { const m = new Map(); for (const d of Object.values(notes)) if (d.wbsAdd) for (const [id, a] of Object.entries(d.wbsAdd)) if (!m.has(id) || a.ts > m.get(id).ts) m.set(id, a); return m; }
function addedItem(a) {
  const k = a.id + "|" + a.ts; if (addCache.has(k)) return addCache.get(k);
  const it = { id: a.id, stt: a.stt || "—", cat: a.cat || "Khác", name: a.name, desc: "Hạng mục thêm tay bởi " + (a.by || "") + " · " + (a.ts || "").slice(0, 10), unit: a.unit || "", qty: a.qty != null ? a.qty : null, boq_group: "(thêm tay)", matrix: "NEM", owner_boq: "NEM", specs: [], drawings: [], files: [], warnings: [], manual: true };
  addCache.set(k, it); return it;
}
/* cấu trúc tự sắp xếp: notes[user].wbsEd = { "z:<id>"|"p:<id>"|"c:<pkg>|<nhóm>": {title, del, ord, zone, new, ts} } – bản sửa mới nhất của nhóm được dùng */
function wbsEd() { const m = {}; for (const d of Object.values(notes)) if (d.wbsEd) for (const [k, v] of Object.entries(d.wbsEd)) if (!m[k] || v.ts > m[k].ts) m[k] = v; return m; }
function setEd(key, patch) {
  if (!edOK()) return false;
  const n = myNotes(); n.wbsEd = n.wbsEd || {}; const cur = wbsEd()[key] || {};
  n.wbsEd[key] = Object.assign({}, cur, patch, { ts: new Date().toISOString(), by: me.name || me.email }); queueSave(); return true;
}
const itemOrd = new Map();
function applyWbsEdits() {
  if (!wbsBase) return; const add = wbsAdded(), ed = wbsEd(), now = (k) => ed[k] || {};
  // khu
  const zs = wbsBase.zones.map((z, i) => ({ base: z, id: z.id, ord: i }));
  for (const [k, v] of Object.entries(ed)) if (k.startsWith("z:") && v.new && !zs.some((z) => z.id === k.slice(2))) zs.push({ base: { id: k.slice(2), title: v.title || "Khu mới", packages: [] }, id: k.slice(2), ord: 1000 });
  const zones = [], dz = [];
  for (const z of zs) { const e = now("z:" + z.id); const o = Object.assign({}, z.base, { title: e.title || z.base.title, packages: [], _ord: e.ord != null ? e.ord : z.ord }); (e.del ? dz : zones).push(o); }
  zones.sort((a, b) => a._ord - b._ord); const zById = new Map([...zones, ...dz].map((z) => [z.id, z]));
  // gói
  const ps = []; wbsBase.zones.forEach((z) => z.packages.forEach((p, i) => ps.push({ base: p, zone: z.id, ord: i })));
  for (const [k, v] of Object.entries(ed)) if (k.startsWith("p:") && v.new && !ps.some((p) => p.base.id === k.slice(2))) ps.push({ base: { id: k.slice(2), title: v.title || "Gói mới", items: [] }, zone: v.zone, ord: 1000 });
  const pById = new Map(), dp = [];
  for (const p of ps) {
    const e = now("p:" + p.base.id), o = Object.assign({}, p.base, { title: e.title || p.base.title, items: [], deleted: [], _ord: e.ord != null ? e.ord : p.ord, _zone: e.zone || p.zone, cats: [] });
    pById.set(o.id, o); if (e.del) { dp.push(o); continue; }
    const z = zById.get(o._zone) || zById.get(p.zone); if (z) z.packages.push(o);
  }
  for (const z of [...zones, ...dz]) z.packages.sort((a, b) => a._ord - b._ord);
  // hạng mục
  const its = []; wbsBase.zones.forEach((z) => z.packages.forEach((p) => p.items.forEach((it, i) => its.push({ it, pkg: p.id, ord: i }))));
  for (const a of add.values()) its.push({ it: addedItem(a), pkg: a.pkg, ord: 500 + (Date.parse(a.ts) % 100000) / 1e5 });
  for (const x of its) {
    const o = ovOf(x.it), pk = pById.get((o && o.pkg) || x.pkg) || pById.get(x.pkg); if (!pk) continue;
    const ord = o && o.ord != null ? o.ord : x.ord; itemOrd.set(x.it.id, ord);
    (wbsDelOf(x.it.id) ? pk.deleted : pk.items).push(x.it);
  }
  for (const p of pById.values()) {
    p.items.sort((a, b) => itemOrd.get(a.id) - itemOrd.get(b.id));
    // nhóm: thứ tự theo ord riêng (nếu đã kéo) hoặc theo hạng mục đầu tiên; thêm nhóm trống mới tạo
    const cm = new Map();
    for (const it of p.items) { const c = dv(it).cat; if (!cm.has(c)) cm.set(c, { name: c, items: [], ord: itemOrd.get(it.id) }); cm.get(c).items.push(it); }
    for (const [k, v] of Object.entries(ed)) if (k.startsWith("c:" + p.id + "|") && v.new && !v.del) { const c = k.slice(3 + p.id.length); if (!cm.has(c)) cm.set(c, { name: c, items: [], ord: 1e6 }); }
    for (const c of cm.values()) { const e = now("c:" + p.id + "|" + c.name); if (e.ord != null) c.ord = e.ord; if (e.del && !c.items.length) cm.delete(c.name); }
    p.cats = [...cm.values()].sort((a, b) => a.ord - b.ord);
  }
  wbs = Object.assign({}, wbsBase, { zones, delZones: dz, delPkgs: dp });
}
function setDel(it, on) {
  if (!edOK()) return;
  const st = wbsState(it.id); st.del = { on, ts: new Date().toISOString(), by: me.name || me.email }; touchSt(st); queueSave();
  if (on && wbsCur === it.id) closeWbsd();
  renderWbs(); renderWbsMarks(); status(on ? "Đã xoá “" + dName(it) + "” – khôi phục ở dòng “mục đã xoá” cuối gói" : "Đã khôi phục “" + dName(it) + "”", 4000);
}
function addWbsItem(p, f) {
  if (!edOK()) return;
  const n = myNotes(); n.wbsAdd = n.wbsAdd || {};
  const id = p.id + "-U-" + Date.now().toString(36);
  n.wbsAdd[id] = { id, pkg: p.id, stt: f.stt, cat: f.cat, name: f.name, qty: f.qty, unit: f.unit, ts: new Date().toISOString(), by: me.name || me.email };
  queueSave(); renderWbs(); renderWbsMarks(); status("Đã thêm hạng mục “" + f.name + "”. Chọn nó rồi bấm “＋ Khoanh” để đặt vị trí trên layout / phối cảnh.", 6000);
  return id;
}
function addForm(p, holder) {
  const cats = [...new Set([...wbsBase.zones.flatMap((z) => z.packages.flatMap((q) => q.items.map((i) => i.cat)))])];
  const f = el("div", "waf"), dl = el("datalist"); dl.id = "wcats"; for (const c of cats) { const o = document.createElement("option"); o.value = c; dl.appendChild(o); }
  const I = (ph, cls, w) => { const i = el("input", cls); i.placeholder = ph; if (w) i.style.width = w; i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") ok.click(); if (e.key === "Escape") f.remove(); }; return i; };
  const st = I("Ký hiệu", "", "58px"), nm = I("Tên hạng mục *", ""), ct = I("Nhóm (vd: Thiết bị)", ""), qt = I("SL + đơn vị (vd: 2 bộ)", "", "120px"); ct.setAttribute("list", "wcats");
  const ok = el("button", "pri", "Thêm"), cc = el("button", null, "Huỷ");
  ok.onclick = () => { if (!nm.value.trim()) { nm.focus(); return status("Nhập tên hạng mục", 2500); } const q = parseQ(qt.value); addWbsItem(p, { stt: st.value.trim(), name: nm.value.trim(), cat: ct.value.trim() || "Khác", qty: q.qty, unit: q.unit }); };
  cc.onclick = () => f.remove();
  const r1 = el("div", "wafr"), r2 = el("div", "wafr"); r1.append(st, nm); r2.append(ct, qt, ok, cc); f.append(dl, r1, r2);
  holder.after(f); st.focus();
}
const CHK = [["spec", "Đã đối chiếu BOQ ↔ SPEC"], ["dwg", "Đã đối chiếu BOQ ↔ bản vẽ"], ["ok", "Đã duyệt hạng mục (đủ thông tin)"]];
function wbsState(id) { const w = (myNotes().wbs = myNotes().wbs || {}); return (w[id] = w[id] || { chk: {}, links: {}, note: "" }); }
function wbsPeers(id) { // ai đã duyệt hạng mục này
  const out = [];
  for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.chk && r.chk.ok) out.push((d.author || owner)); }
  return out;
}
function allWbsItems() { const o = []; for (const z of wbs.zones) for (const p of z.packages) for (const it of p.items) o.push({ z, p, it }); return o; }
function setSideTab(t) {
  document.querySelectorAll("#sideTabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  $("#toc").classList.toggle("hidden", t !== "toc"); $("#wbsList").classList.toggle("hidden", t !== "wbs");
  $("#side").classList.toggle("wide", t === "wbs");
  if (t !== "wbs") closeWbsd();
}
document.querySelectorAll("#sideTabs button").forEach((b) => (b.onclick = () => setSideTab(b.dataset.tab)));
$("#btnClaude").onclick = () => {
  // gọi script ClaudeDock trên máy (giao thức claudedock://, cài bằng Cai_dat.bat). Lần đầu Chrome hỏi → tick "luôn cho phép".
  const a = document.createElement("a"); a.href = "claudedock://toggle"; document.body.appendChild(a); a.click(); a.remove();
  if (!localStorage.getItem("pb_dock_hint")) { localStorage.setItem("pb_dock_hint", "1"); status("Nếu Chrome hỏi mở ứng dụng: tick 'luôn cho phép'. Chưa có gì xảy ra → chạy Cai_dat.bat của ClaudeDock.", 9000); }
};
$("#btnWbs").onclick = () => {
  const open = !$("#side").classList.contains("hidden") && !$("#wbsList").classList.contains("hidden");
  if (open) { $("#side").classList.add("hidden"); closeWbsd(); } else { $("#side").classList.remove("hidden"); setSideTab("wbs"); }
  wvPlace();
};
$("#wbsdClose").onclick = () => setWbsInfo(false);
function closeWbsd() { $("#wbsd").classList.add("hidden"); wvCtx = null; if (typeof wvHide === "function") wvHide(false); wbsCur = null; if (typeof renderSelBar === "function") renderSelBar(); document.querySelectorAll(".wi.cur").forEach((e) => e.classList.remove("cur")); clearHl(); }
function renderWbs() {
  applyWbsEdits();
  const box = $("#wbsList"); box.innerHTML = "";
  const f = el("div"); f.id = "wbsFilter";
  const q = el("input"); q.type = "search"; q.placeholder = "Lọc hạng mục…"; q.value = wbsQ; q.oninput = () => { wbsQ = q.value; renderWbs(); const i2 = box.querySelector("input"); i2.focus(); i2.setSelectionRange(wbsQ.length, wbsQ.length); };
  const lb = el("label"); const cb = el("input"); cb.type = "checkbox"; cb.checked = wbsOnlyWarn; cb.onchange = () => { wbsOnlyWarn = cb.checked; renderWbs(); };
  lb.append(cb, document.createTextNode(" Cảnh báo"));
  const ib = el("button", "wbsInfoBtn" + (wbsInfoOn ? " on" : ""), "<>"); ib.title = "Bật / tắt ô thông tin hạng mục (nổi góc phải)"; ib.onclick = () => setWbsInfo(!wbsInfoOn);
  f.append(q, lb);
  if (canWrite) { const rb = el("button", "wbsInfoBtn", "⇄"); rb.title = "Tìm và thay thế tên hạng mục / nhóm hàng loạt"; rb.onclick = () => frBox(box); f.appendChild(rb); }
  if (canWrite) { const eb = el("button", "wbsInfoBtn" + (mkEdit ? " on" : ""), "✎"); eb.title = "Sửa ký hiệu trong 3 ô xem"; eb.onclick = () => setMk(true, !mkEdit); f.appendChild(eb); }
  f.appendChild(ib); box.appendChild(f);
  if (!canWrite) box.appendChild(el("div", "wro", "Chế độ chỉ xem – bạn vẫn ghi chú, khoanh mây được (lưu trên máy này)."));
  const nq = norm(wbsQ).trim(), isCode = /^[a-z]{0,2}\d{1,3}[a-z]?$/.test(nq);
  const hit = (it) => (!wbsOnlyWarn || it.warnings.length) && (!nq || (isCode ? norm(String(dStt(it))) === nq || norm(codeOf(it.id)) === nq : norm(dStt(it) + " " + codeOf(it.id) + " " + dName(it) + " " + it.name + " " + dv(it).cat + " " + it.specs.map((s) => s.code).join(" ")).includes(nq)));
  const filtering = !!nq || wbsOnlyWarn; let nHit = 0;
  const W = canWrite && !filtering;
  // kéo thả: dữ liệu đang kéo
  let dragging = null;
  const dz = (elm, accept, onDrop) => {
    if (!W) return;
    elm.addEventListener("dragover", (e) => { if (!dragging || !accept(dragging)) return; e.preventDefault(); const R = elm.getBoundingClientRect(); elm.classList.toggle("dropb", e.clientY > R.top + R.height / 2); elm.classList.toggle("dropt", e.clientY <= R.top + R.height / 2); });
    elm.addEventListener("dragleave", () => elm.classList.remove("dropt", "dropb"));
    elm.addEventListener("drop", (e) => { if (!dragging || !accept(dragging)) return; e.preventDefault(); const after = elm.classList.contains("dropb"); elm.classList.remove("dropt", "dropb"); const d = dragging; dragging = null; onDrop(d, after); });
  };
  const dg = (elm, data) => { if (!W) return; elm.draggable = true; elm.addEventListener("dragstart", (e) => { dragging = data; e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", "wbs"); } catch (x) {} elm.classList.add("drag"); }); elm.addEventListener("dragend", () => { elm.classList.remove("drag"); dragging = null; }); };
  const between = (a, b) => (a == null && b == null ? 0 : a == null ? b - 1 : b == null ? a + 1 : (a + b) / 2);
  const moveItem = (it, p, cat, ord) => { saveOv(it, { pkg: p.id, cat, ord, _quiet: true }); renderWbs(); afterMarkEdit(); };
  const tools = (host, btns) => { if (!W) return; const s = el("span", "wtools"); for (const [t, tip, fn] of btns) { const b = el("button", null, t); b.title = tip; b.onclick = (e) => { e.stopPropagation(); fn(); }; s.appendChild(b); } host.appendChild(s); };
  const rename = (span, val, onSave) => { span.title = W ? "Bấm đúp để đổi tên" : ""; if (W) span.ondblclick = (e) => { e.stopPropagation(); inlineEdit(span, val, val, (v) => { if (v.trim() && v.trim() !== val) onSave(v.trim()); else renderWbs(); }, () => renderWbs()); }; };
  const zones = wbs.zones;
  zones.forEach((z, zi) => {
    if (filtering && !z.packages.some((p) => p.items.some(hit))) return;
    const zh = el("div", "wz"); const zt = el("span", "tt", z.title); zh.appendChild(zt); zh.title = z.note || ""; box.appendChild(zh);
    rename(zt, z.title, (v) => { setEd("z:" + z.id, { title: v }); renderWbs(); });
    zh.style.cursor = "pointer"; zh.onclick = () => openWbsAll(z.title.split(" — ")[0], "g:" + z.id, z.packages.flatMap((p) => p.items));
    tools(zh, [["＋ Gói", "Thêm gói vào khu", () => { const id = z.id + "-P" + Date.now().toString(36); setEd("p:" + id, { new: true, title: "Gói mới", zone: z.id, ord: (z.packages.length ? Math.max(...z.packages.map((p) => p._ord)) : 0) + 1 }); renderWbs(); }],
      ["🗑", "Xoá khu (khôi phục được ở cuối danh sách)", () => { setEd("z:" + z.id, { del: true }); renderWbs(); status("Đã xoá khu “" + z.title + "” – khôi phục ở cuối danh sách", 4000); }]]);
    dg(zh, { t: "z", z });
    dz(zh, (d) => d.t === "z" || d.t === "p", (d, after) => {
      if (d.t === "z") { const o = zones.filter((x) => x !== d.z); const i = o.indexOf(z) + (after ? 1 : 0); setEd("z:" + d.z.id, { ord: between(o[i - 1] && o[i - 1]._ord, o[i] && o[i]._ord) }); }
      else setEd("p:" + d.p.id, { zone: z.id, ord: (z.packages.length ? Math.max(...z.packages.map((p) => p._ord)) : 0) + 1 });
      renderWbs();
    });
    for (const p of z.packages) {
      const n = p.items.filter(hit).length; if (filtering && !n) continue; nHit += n;
      const ph = el("div", "wp"); const pt = el("span", "tt", p.title); ph.appendChild(pt);
      ph.appendChild(el("small", null, (p.area_m2 ? p.area_m2 + " m² · " : "") + (p.items.length ? (filtering ? n + "/" : "") + p.items.length + " hạng mục" : "chưa có hạng mục")));
      rename(pt, p.title, (v) => { setEd("p:" + p.id, { title: v }); renderWbs(); });
      // bấm gói: 3 ô xem cả gói + bảng thông tin của gói (nếu đang bật <>)
      const pid = "g:" + p.id; ph.dataset.pid = pid; if (wbsCur === pid) ph.classList.add("cur");
      ph.style.cursor = "pointer"; ph.onclick = () => { openWbsAll(z.title.split(" — ")[0] + " · " + p.title, pid, p.items.slice()); openWbsPkg(pid, true); };
      { // nút <> riêng của gói: mở / đóng bảng thông tin gói bên phải
        const ib2 = el("button", "wpinfo" + (wbsInfoOn && wbsCur === pid ? " on" : ""), "<>"); ib2.title = "Mở / đóng bảng thông tin của gói này (bên phải)";
        ib2.onclick = (e) => { e.stopPropagation(); if (wbsInfoOn && wbsCur === pid) { setWbsInfo(false); return; } if (p.items.length) openWbsAll(z.title.split(" — ")[0] + " · " + p.title, pid, p.items.slice()); wbsCur = pid; setWbsInfo(true); };
        ph.appendChild(ib2);
      }
      tools(ph, [["＋ Hạng mục", "Thêm hạng mục", () => { const old = box.querySelector(".waf"); if (old) old.remove(); addForm(p, ph); }],
        ["＋ Nhóm", "Thêm nhóm", () => { const nm = "Nhóm mới " + (p.cats.length + 1); setEd("c:" + p.id + "|" + nm, { new: true, ord: (p.cats.length ? Math.max(...p.cats.map((c) => c.ord)) : 0) + 1 }); renderWbs(); }],
        ["🗑", "Xoá gói (khôi phục được)", () => { setEd("p:" + p.id, { del: true }); renderWbs(); status("Đã xoá gói “" + p.title + "”", 4000); }]]);
      box.appendChild(ph);
      dg(ph, { t: "p", p });
      dz(ph, (d) => d.t === "p" || d.t === "i" || d.t === "c", (d, after) => {
        if (d.t === "p") { const o = z.packages.filter((x) => x !== d.p); const i = o.indexOf(p) + (after ? 1 : 0); setEd("p:" + d.p.id, { zone: z.id, ord: between(o[i - 1] && o[i - 1]._ord, o[i] && o[i]._ord) }); renderWbs(); }
        else if (d.t === "i") { const last = p.items[p.items.length - 1]; moveItem(d.it, p, dv(d.it).cat, last ? itemOrd.get(last.id) + 1 : 0); }
        else { const base = p.items.length ? itemOrd.get(p.items[p.items.length - 1].id) + 1 : 0; d.c.items.forEach((it, j) => saveOv(it, { pkg: p.id, ord: base + j, _quiet: true })); renderWbs(); afterMarkEdit(); }
      });
      p.cats.forEach((c, ci) => {
        const rows = c.items.filter(hit); if (filtering && !rows.length) return;
        const ch = el("div", "wc"); const ct = el("span", "tt", c.name); ch.appendChild(ct); box.appendChild(ch);
        ch.title = "Bấm để xem cả nhóm trên 3 ô · bấm đúp tên để đổi tên";
        ch.onclick = () => openWbsGroup(z, p, c);
        rename(ct, c.name, (v) => { c.items.forEach((it) => saveOv(it, { cat: v, _quiet: true })); setEd("c:" + p.id + "|" + v, { new: !c.items.length, ord: c.ord }); if (!c.items.length) setEd("c:" + p.id + "|" + c.name, { del: true }); renderWbs(); });
        tools(ch, [["🗑", c.items.length ? "Xoá nhóm và " + c.items.length + " hạng mục trong nhóm (khôi phục được)" : "Xoá nhóm trống", () => { c.items.forEach((it) => { const st = wbsState(it.id); st.del = { on: true, ts: new Date().toISOString(), by: me.name || me.email }; touchSt(st); }); setEd("c:" + p.id + "|" + c.name, { del: true }); queueSave(); renderWbs(); afterMarkEdit(); }]]);
        dg(ch, { t: "c", c, p });
        dz(ch, (d) => d.t === "i" || (d.t === "c" && d.c !== c), (d, after) => {
          if (d.t === "i") { const last = c.items[c.items.length - 1]; moveItem(d.it, p, c.name, after || !c.items.length ? (last ? itemOrd.get(last.id) + 0.5 : c.ord) : itemOrd.get(c.items[0].id) - 0.5); return; }
          if (d.p === p) { const o = p.cats.filter((x) => x !== d.c); const i = o.indexOf(c) + (after ? 1 : 0); const ord = between(o[i - 1] && o[i - 1].ord, o[i] && o[i].ord); setEd("c:" + p.id + "|" + d.c.name, { ord }); d.c.items.forEach((it, j) => saveOv(it, { ord: ord + j * 1e-4, _quiet: true })); }
          else d.c.items.forEach((it, j) => saveOv(it, { pkg: p.id, cat: c.name, ord: (c.items.length ? itemOrd.get(c.items[c.items.length - 1].id) : c.ord) + 1 + j, _quiet: true }));
          renderWbs(); afterMarkEdit();
        });
        rows.forEach((it, ii) => {
          const r = el("div", "wi"); r.dataset.id = it.id; if (wbsCur === it.id) r.classList.add("cur");
          const ns = el("span", "n", dStt(it)); r.appendChild(ns);
          if (W) { ns.title = "Bấm đúp để sửa ký hiệu"; ns.ondblclick = (e) => { e.stopPropagation(); inlineEdit(ns, dStt(it), String(it.stt), (v) => saveOv(it, { stt: v.trim() || it.stt }), () => saveOv(it, { stt: it.stt })); }; }
          const ci2 = el("input", "cdin sm"); ci2.placeholder = "mã"; ci2.value = codeOf(it.id); ci2.disabled = !canWrite || !me; ci2.title = canWrite ? "Nhập mã code của hạng mục" : "Chỉ xem";
          ci2.onclick = (e) => e.stopPropagation(); ci2.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") ci2.blur(); };
          ci2.oninput = () => { const s2 = wbsState(it.id); s2.code = ci2.value.trim(); touchSt(s2); queueSave(); };
          r.appendChild(ci2);
          const D = dv(it), t = el("span", "t", D.name);
          if (W) { t.title = "Bấm đúp để sửa tên · kéo để chuyển chỗ"; t.ondblclick = (e) => { e.stopPropagation(); inlineEdit(t, D.name, it.name, (v) => saveOv(it, { name: v.trim() || it.name }), () => saveOv(it, { name: it.name })); }; }
          if (D.ov && (D.ov.name != null || "qty" in D.ov || D.ov.unit != null || D.ov.stt != null)) { const b = el("span", "bdg ed", "✎"); b.title = "Đã sửa tay bởi " + D.ov.by + " · " + D.ov.ts.slice(0, 10) + "\nGốc: " + it.stt + ". " + it.name + (it.qty != null || it.unit ? " · " + fmtQ(it.qty, it.unit) : ""); t.appendChild(b); }
          if (it.manual) t.appendChild(el("span", "bdg ed", "＋tay"));
          if (it.warnings.length) t.appendChild(el("span", "bdg " + (it.matrix === "Central" ? "r" : "w"), "⚠" + it.warnings.length));
          if (wbsPeers(it.id).length) t.appendChild(el("span", "bdg ok", "✓"));
          const qs = el("span", "q" + (fmtQ(D.qty, D.unit) ? "" : " empty"), fmtQ(D.qty, D.unit) || (W ? "＋ SL" : ""));
          if (W) { qs.title = "Bấm đúp để sửa số lượng và đơn vị (ví dụ: 12 chỗ)"; qs.ondblclick = (e) => { e.stopPropagation(); inlineEdit(qs, fmtQ(D.qty, D.unit), fmtQ(it.qty, it.unit) || "(trống)", (v) => saveOv(it, parseQ(v)), () => saveOv(it, { qty: it.qty, unit: it.unit })); }; }
          r.append(t, qs);
          if (W) { const db = el("button", "wdel", "🗑"); db.title = "Xoá hạng mục (khôi phục được)"; db.onclick = (e) => { e.stopPropagation(); setDel(it, true); }; r.appendChild(db); }
          r.onclick = () => openWbsItem(it.id); box.appendChild(r);
          dg(r, { t: "i", it });
          dz(r, (d) => d.t === "i" && d.it !== it, (d, after) => {
            const o = c.items.filter((x) => x !== d.it), i = o.indexOf(it) + (after ? 1 : 0);
            moveItem(d.it, p, c.name, between(o[i - 1] && itemOrd.get(o[i - 1].id), o[i] && itemOrd.get(o[i].id)));
          });
        });
        if (W && !c.items.length) box.appendChild(el("div", "wempty", "Kéo hạng mục vào nhóm này"));
      });
      if (W && p.deleted && p.deleted.length) {
        const dh = el("div", "wdh", "↺ " + p.deleted.length + " hạng mục đã xoá"); box.appendChild(dh);
        const lst = el("div", "hidden"); box.appendChild(lst); dh.onclick = () => lst.classList.toggle("hidden");
        for (const it of p.deleted) { const r = el("div", "wi del"); r.append(el("span", "n", dStt(it)), el("span", "t", dName(it))); const rb = el("button", "wdel on", "↺"); rb.title = "Khôi phục"; rb.onclick = (e) => { e.stopPropagation(); setDel(it, false); }; r.appendChild(rb); lst.appendChild(r); }
      }
    }
    if (!filtering && z.spec_unlinked && z.spec_unlinked.length) {
      box.appendChild(el("div", "wc", "Có trong SPEC nhưng chưa thấy dòng BOQ"));
      for (const u of z.spec_unlinked) { const r = el("div", "wi"); r.appendChild(el("span", "n", "·")); r.appendChild(el("span", "t", u.code + " – " + u.desc + " (" + u.loc + ")")); r.appendChild(el("span", "q", "tr." + u.page)); r.onclick = () => goPage(u.doc, u.page); box.appendChild(r); }
    }
  });
  if (W) {
    const zb = el("button", "wadd2", "＋ Khu"); zb.onclick = () => { const id = "Z" + Date.now().toString(36); setEd("z:" + id, { new: true, title: "Khu mới", ord: (zones.length ? Math.max(...zones.map((z) => z._ord)) : 0) + 1 }); setEd("p:" + id + "-L", { new: true, title: "Gói mới", zone: id, ord: 0 }); renderWbs(); }; box.appendChild(zb);
    const dzs = wbs.delZones || [], dps = wbs.delPkgs || [];
    if (dzs.length || dps.length) {
      const dh = el("div", "wdh", "↺ " + (dzs.length + dps.length) + " khu / gói đã xoá"); box.appendChild(dh);
      const lst = el("div", "hidden"); box.appendChild(lst); dh.onclick = () => lst.classList.toggle("hidden");
      for (const z of dzs) { const r = el("div", "wi del"); r.append(el("span", "n", "Khu"), el("span", "t", z.title)); const rb = el("button", "wdel on", "↺"); rb.onclick = () => { setEd("z:" + z.id, { del: false }); renderWbs(); }; r.appendChild(rb); lst.appendChild(r); }
      for (const p of dps) { const r = el("div", "wi del"); r.append(el("span", "n", "Gói"), el("span", "t", p.title)); const rb = el("button", "wdel on", "↺"); rb.onclick = () => { setEd("p:" + p.id, { del: false }); renderWbs(); }; r.appendChild(rb); lst.appendChild(r); }
    }
  }
  if (filtering && !nHit) box.appendChild(el("div", "pwload wrap", "Không có hạng mục nào khớp “" + wbsQ + "”."));
}
/* tìm & thay thế hàng loạt trong tên hạng mục (và tuỳ chọn tên nhóm) */
function frBox(box) {
  const old = box.querySelector(".wfr"); if (old) { old.remove(); return; }
  const f = el("div", "waf wfr"), r1 = el("div", "wafr"), r2 = el("div", "wafr"), r3 = el("div", "wafr");
  const a = el("input"), b = el("input"); a.placeholder = "Tìm (vd: Hanging screen)"; b.placeholder = "Thay bằng";
  const oc = el("label"), cc = el("input"); cc.type = "checkbox"; oc.append(cc, document.createTextNode(" cả tên nhóm"));
  const ol = el("label"), lc = el("input"); lc.type = "checkbox"; ol.append(lc, document.createTextNode(" chỉ mục đang lọc"));
  const info = el("small", "frn", ""), go = el("button", "pri", "Thay tất cả"), x = el("button", null, "Đóng");
  r1.append(a); r2.append(b); r3.append(oc, ol, info, go, x); f.append(r1, r2, r3);
  box.querySelector("#wbsFilter").after(f); a.focus();
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const targets = () => {
    const q = a.value; if (!q) return { its: [], cats: [] };
    const re = new RegExp(esc(q), "i"), nq = norm(wbsQ).trim();
    let its = allWbsItems().map((x) => x.it);
    if (lc.checked && nq) its = its.filter((it) => norm(dStt(it) + " " + dName(it) + " " + dv(it).cat).includes(nq));
    return { its: its.filter((it) => re.test(dName(it))), cats: cc.checked ? its.filter((it) => re.test(dv(it).cat)) : [], re };
  };
  const upd = () => { const t = targets(); info.textContent = a.value ? t.its.length + " tên" + (cc.checked ? " · " + t.cats.length + " mục có tên nhóm" : "") + " khớp" : ""; };
  a.oninput = upd; cc.onchange = upd; lc.onchange = upd;
  [a, b].forEach((i) => (i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") go.click(); if (e.key === "Escape") f.remove(); }));
  x.onclick = () => f.remove();
  go.onclick = () => {
    if (!edOK()) return; const t = targets(); if (!t.its.length && !t.cats.length) return status("Không có gì khớp", 2500);
    const rp = (s) => s.replace(new RegExp(esc(a.value), "gi"), b.value).replace(/\s{2,}/g, " ").trim();
    const done = new Set();
    for (const it of t.its) { saveOv(it, { name: rp(dName(it)) || it.name, _quiet: true }); done.add(it.id); }
    for (const it of t.cats) saveOv(it, { cat: rp(dv(it).cat) || "Khác", _quiet: true });
    status("Đã thay " + t.its.length + " tên hạng mục" + (t.cats.length ? " và tên nhóm của " + t.cats.length + " mục" : "") + " · sửa lại được bằng ↺ trên từng mục", 5000);
    renderWbs(); afterMarkEdit();
  };
}
function openWbsAll(title, id, items) {
  if (!items.length) return status("Chưa có hạng mục", 2500);
  wbsCur = null; document.querySelectorAll(".wi.cur").forEach((e) => e.classList.remove("cur"));
  showCtx({ kind: "group", id, items, title: title + " – tất cả hạng mục (" + items.length + ")" });
}
function openWbsGroup(z, p, c) {
  if (!c.items.length) return status("Nhóm chưa có hạng mục", 2500);
  wbsCur = null; document.querySelectorAll(".wi.cur").forEach((e) => e.classList.remove("cur"));
  document.querySelectorAll(".wc.cur").forEach((e) => e.classList.remove("cur"));
  showCtx({ kind: "group", id: "g:" + p.id + "|" + c.name, items: c.items.slice(), title: z.title.split(" — ")[0] + " · " + c.name + " (" + c.items.length + " hạng mục)" });
}
async function goPage(doc, page, boxes, wide) {
  if ($("#wv") && !$("#wv").classList.contains("hidden")) wvHide(true);
  const pe = await revealPage(doc, page); if (!pe) return status("Không thấy trang này trên bảng", 3000);
  clearHl(); pe.el.classList.add("focus"); hlEls.push(pe.el);
  if (!boxes || !boxes.length) return focusRect(pe.it, 0.04);
  // khoanh vị trí hạng mục trên trang (toạ độ 0–1 theo trang) rồi phóng tới vùng đó
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const b of boxes) {
    if (!mkOn) { const h = el("div", "hl loc"); Object.assign(h.style, { left: b[0] * 100 + "%", top: b[1] * 100 + "%", width: (b[2] - b[0]) * 100 + "%", height: (b[3] - b[1]) * 100 + "%" }); pe.el.appendChild(h); hlEls.push(h); }
    x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]);
  }
  const it = pe.it, mw = Math.min(1, Math.max(x1 - x0, wide ? 0.6 : 0.12)), mh = Math.min(1, Math.max(y1 - y0, wide ? 0.34 : 0.08)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  focusRect({ x: it.x + (cx - mw / 2) * it.w, y: it.y + (cy - mh / 2) * it.h, w: mw * it.w, h: mh * it.h }, 0.15);
}
function boxesOf(it, ref) { if (!ref) return null; const own = regionOf(it.id, ref.doc, ref.page); if (own) return own; if (ref.boxes) return ref.boxes; const d = it.drawings.find((x) => x.doc === ref.doc && x.page === ref.page); return d ? d.boxes : null; }
/* ----- bảng thông tin của GÓI (mục lớn): như hạng mục con – mã, bản vẽ minh họa, hạng mục trong gói,
   SPEC / bản vẽ gộp từ các hạng mục, trang gắn thêm, rà soát, ghi chú + hình. Lưu theo id "g:<id gói>" ----- */
function openWbsPkg(id, noFocus) {
  let z = null, p = null;
  for (const z0 of wbs.zones) for (const p0 of z0.packages) if ("g:" + p0.id === id) { z = z0; p = p0; }
  if (!p) return;
  wbsCur = id;
  $("#results").classList.add("hidden"); $("#wbsd").classList.toggle("hidden", !wbsInfoOn);
  document.querySelectorAll(".wi.cur").forEach((e) => e.classList.remove("cur"));
  const st = me ? wbsState(id) : { chk: {}, links: {}, note: "" }; st.chk = st.chk || {};
  const its = p.items, uniq = (a, k) => { const s = new Set(); return a.filter((x) => { const kk = k(x); if (s.has(kk)) return false; s.add(kk); return true; }); };
  const drawings = uniq(its.flatMap((it) => it.drawings || []), (d) => d.doc + "#" + d.page);
  const specs = uniq(its.flatMap((it) => it.specs || []), (s) => s.code + "#" + s.doc + "#" + s.page);
  const pseudo = { id, drawings, specs };
  const B = $("#wbsdBody"); B.innerHTML = ""; $("#wbsdTitle").textContent = z.title;
  B.appendChild(el("h3", null, p.title));
  const nWarn = its.filter((it) => it.warnings.length).length, nOk = its.filter((it) => wbsPeers(it.id).length).length;
  B.appendChild(el("div", "sub", (p.area_m2 ? p.area_m2 + " m² · " : "") + its.length + " hạng mục" + (nOk ? " · " + nOk + " đã duyệt" : "") + (nWarn ? " · ⚠ " + nWarn + " cần rà soát" : "")));
  { // mã gói
    const ci = el("input", "cdin"); ci.placeholder = "Mã gói"; ci.value = codeOf(id); ci.disabled = !canWrite || !me;
    ci.oninput = () => { const s2 = wbsState(id); s2.code = ci.value.trim(); touchSt(s2); queueSave(); };
    const r = el("div", "wnb"); r.append(el("small", null, "Mã gói:"), ci); B.appendChild(r);
  }
  if (p.note) B.appendChild(el("div", "wbox", p.note));
  const row = (title, sub, click, pg) => {
    const r = el("div", "lk"), c = el("div", "c"); c.appendChild(el("b", null, title)); if (sub) c.appendChild(el("small", null, sub)); r.appendChild(c); r.onclick = click;
    if (pg && me) { const m0 = mainOf(id), on = m0 && m0.doc === pg.doc && m0.page === pg.page; const sb = el("button", "v" + (on ? " ok" : ""), "★"); sb.title = on ? "Đang là bản vẽ minh họa của gói" : "Đặt làm bản vẽ minh họa của gói"; sb.onclick = (e) => { e.stopPropagation(); setMain(id, pg.doc, pg.page); }; r.appendChild(sb); }
    return r;
  };
  B.appendChild(mainBox(id, pseudo));
  // hạng mục trong gói
  B.appendChild(el("h4", null, "Hạng mục trong gói (" + its.length + ")"));
  if (!its.length) B.appendChild(el("div", "wbox", "Gói chưa có hạng mục."));
  for (const it of its) {
    const D = dv(it), r = row(D.stt + ". " + D.name, [D.cat, fmtQ(D.qty, D.unit), codeOf(it.id) && "mã " + codeOf(it.id), it.warnings.length && "⚠" + it.warnings.length, wbsPeers(it.id).length && "✓ đã duyệt"].filter(Boolean).join(" · "), () => openWbsItem(it.id));
    B.appendChild(r);
  }
  B.appendChild(el("h4", null, "SPEC của các hạng mục (" + specs.length + ")"));
  if (!specs.length) B.appendChild(el("div", "wbox warn", "Chưa có mã SPEC nào gắn với các hạng mục trong gói."));
  for (const s of specs) B.appendChild(row(s.code + " · " + s.desc, [s.loc, s.product, s.supplier && "NCC: " + s.supplier].filter(Boolean).join(" · "), () => goPage(s.doc, s.page), { doc: s.doc, page: s.page }));
  B.appendChild(el("h4", null, "Bản vẽ của các hạng mục (" + drawings.length + ")"));
  if (!drawings.length) B.appendChild(el("div", "wbox warn", "Chưa có bản vẽ gắn với các hạng mục trong gói."));
  for (const d of drawings) B.appendChild(row(d.label, d.sub || "Trang " + d.page, () => goPage(d.doc, d.page, d.boxes), { doc: d.doc, page: d.page }));
  { // trang gắn thêm từ bảng cho cả gói
    const ex = [];
    for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.extra) for (const x of r.extra) ex.push({ x, owner, d, mine: !!me && owner === me.email }); }
    B.appendChild(el("h4", null, "Trang gắn thêm từ bảng (" + ex.length + ")"));
    if (!ex.length) B.appendChild(el("div", "wbox", "Đang mở gói này: chọn trang trên bảng rồi bấm “＋ vào hạng mục đang mở” để gắn vào gói."));
    for (const e2 of ex) {
      const dd = board.docs[e2.x.doc], r = row((dd ? dd.name : e2.x.doc) + " · tr." + e2.x.page, e2.mine ? "Bạn gắn" : "Bởi " + (e2.d.author || e2.owner), () => goPage(e2.x.doc, e2.x.page), { doc: e2.x.doc, page: e2.x.page });
      if (e2.mine) { const rm = el("button", "v", "✕"); rm.title = "Bỏ gắn"; rm.onclick = (ev) => { ev.stopPropagation(); st.extra = st.extra.filter((q) => q !== e2.x); queueSave(); openWbsPkg(id, true); }; r.appendChild(rm); }
      B.appendChild(r);
    }
  }
  const cad = uniq(its.flatMap((it) => it.files || []), (f2) => f2.path);
  if (cad.length) { B.appendChild(el("h4", null, "File CAD")); for (const f2 of cad) B.appendChild(row(f2.label, f2.path.split("/").pop(), () => { const u = src.openUrl(f2.path); if (u) window.open(u, "_blank"); else status("Chưa tìm thấy file trên Drive", 3000); })); }
  B.appendChild(el("h4", null, "Rà soát gói"));
  for (const [k, lab] of CHK) {
    const l = el("label"), c = el("input"); c.type = "checkbox"; c.checked = !!st.chk[k]; c.disabled = !me;
    c.onchange = () => { st.chk[k] = c.checked; touchSt(st); queueSave(); renderWbs(); };
    l.append(c, document.createTextNode(" " + lab.replace("hạng mục", "gói"))); B.appendChild(l);
  }
  const ta = el("textarea"); ta.placeholder = me ? "Ghi chú cho cả gói… (Ctrl+V để dán hình)" : "Đăng nhập để ghi chú"; ta.value = st.note || ""; ta.disabled = !me;
  ta.oninput = () => { st.note = ta.value; touchSt(st); queueSave(); };
  B.appendChild(ta);
  {
    const holder = el("div"), redraw = () => { holder.innerHTML = ""; holder.appendChild(thumbs(id, redraw)); };
    const bar = el("div", "wnb"), fi = el("input"); fi.type = "file"; fi.accept = "image/*"; fi.multiple = true; fi.style.display = "none";
    fi.onchange = async () => { await pasteFiles(id, [...fi.files], redraw); fi.value = ""; };
    const b1 = el("button", null, "＋ Thêm ảnh"), b3 = el("button", null, "✂ Cắt hình từ bảng"); b1.onclick = () => fi.click(); b3.onclick = () => startCrop(id, false);
    if (!me) { b1.disabled = true; b3.disabled = true; }
    bar.append(b1, b3, el("small", null, "Hoặc Ctrl+V trong ô ghi chú"), fi); B.appendChild(bar);
    ta.addEventListener("paste", (e) => { const fl = [...(e.clipboardData ? e.clipboardData.files : [])].filter((x) => /^image\//.test(x.type)); if (fl.length) { e.preventDefault(); pasteFiles(id, fl, redraw); } });
    holder.appendChild(thumbs(id, redraw)); B.appendChild(holder);
  }
  for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.note && !(me && owner === me.email)) B.appendChild(el("div", "wbox", (d.author || owner) + ": " + r.note)); }
  document.querySelectorAll("#wbsList .wp").forEach((e) => e.classList.toggle("cur", e.dataset.pid === id));
  if (!noFocus && its.length) openWbsAll(z.title.split(" — ")[0] + " · " + p.title, id, its.slice()), (wbsCur = id);
  renderSelBar();
}
function openWbsItem(id, noFocus) {
  if (id && id.startsWith("g:")) return openWbsPkg(id, noFocus); // id của gói (mục lớn)
  const f = allWbsItems().find((x) => x.it.id === id); if (!f) return; const { z, p, it } = f; wbsCur = id;
  $("#results").classList.add("hidden"); $("#wbsd").classList.toggle("hidden", !wbsInfoOn);
  document.querySelectorAll(".wi").forEach((e) => e.classList.toggle("cur", e.dataset.id === id));
  document.querySelectorAll("#wbsList .wp.cur").forEach((e) => e.classList.remove("cur"));
  const st = me ? wbsState(id) : { chk: {}, links: {}, note: "" };
  const B = $("#wbsdBody"); B.innerHTML = ""; $("#wbsdTitle").textContent = z.title + " · " + p.title;
  const D0 = dv(it);
  B.appendChild(el("h3", null, D0.stt + ". " + D0.name));
  B.appendChild(el("div", "sub", it.cat + (fmtQ(D0.qty, D0.unit) ? " · " + fmtQ(D0.qty, D0.unit) : "") + " · BOQ NEM mục: " + it.boq_group + (D0.ov ? " · ✎ sửa tay bởi " + D0.ov.by : "")));
  // phạm vi
  B.appendChild(el("h4", null, "Phạm vi"));
  const sc = el("div", "wbox" + (it.matrix === "NEM" ? "" : " err"));
  sc.className = "wbox" + (it.matrix === "NEM" ? "" : it.matrix === "Central" ? " err" : " warn");
  sc.textContent = "Báo giá (BOQ): NEM · Ma trận phạm vi cho '" + it.cat + "': " + it.matrix + (it.matrix === "NEM" ? " ✓ khớp" : it.matrix === "Central" ? " ✗ không khớp" : " (chưa có nhà thầu trong ma trận)"); B.appendChild(sc);
  if (it.desc) { B.appendChild(el("h4", null, "Mô tả vật liệu theo BOQ")); const d = el("div", "wbox"); d.style.whiteSpace = "pre-wrap"; d.textContent = it.desc; B.appendChild(d); }
  if (it.warnings.length) { B.appendChild(el("h4", null, "Cần rà soát")); for (const w of it.warnings) B.appendChild(el("div", "wbox warn", "⚠ " + w)); }
  const linkRow = (key, title, sub, click, conf, pg) => {
    const r = el("div", "lk"); const c = el("div", "c"); c.appendChild(el("b", null, title)); if (sub) c.appendChild(el("small", null, sub)); if (conf) c.appendChild(el("small", "cf", conf));
    r.appendChild(c); r.onclick = click;
    if (pg && me) { const m0 = mainOf(id), on = m0 && m0.doc === pg.doc && m0.page === pg.page; const sb = el("button", "v" + (on ? " ok" : ""), "★"); sb.title = on ? "Đang là bản vẽ minh họa" : "Đặt làm bản vẽ minh họa của hạng mục"; sb.onclick = (e) => { e.stopPropagation(); setMain(id, pg.doc, pg.page); }; r.appendChild(sb); }
    if (key) {
      const v = el("button", "v", "?"); const paint = () => { const s = st.links[key]; v.className = "v" + (s === "ok" ? " ok" : s === "no" ? " no" : ""); v.textContent = s === "ok" ? "✓" : s === "no" ? "✗" : "?"; v.title = "Bấm để duyệt: ? → ✓ đúng → ✗ sai"; };
      paint(); v.onclick = (e) => { e.stopPropagation(); if (!me) return status("Cần đăng nhập để duyệt", 3000); st.links[key] = !st.links[key] ? "ok" : st.links[key] === "ok" ? "no" : ""; paint(); queueSave(); };
      r.appendChild(v);
    }
    return r;
  };
  B.appendChild(mainBox(id, it));
  B.appendChild(el("h4", null, "SPEC (" + it.specs.length + ")"));
  if (!it.specs.length) B.appendChild(el("div", "wbox warn", "Chưa có mã SPEC gắn với dòng này."));
  for (const s of it.specs) B.appendChild(linkRow("s:" + s.code, s.code + " · " + s.desc, s.loc + " · " + s.product + " · NCC: " + s.supplier, () => goPage(s.doc, s.page), s.conf === "cao" ? "Gợi ý: khớp tên" : "Gợi ý: tham khảo, cần xác nhận", { doc: s.doc, page: s.page }));
  B.appendChild(el("h4", null, "Bản vẽ (" + it.drawings.length + ")"));
  if (!it.drawings.length) B.appendChild(el("div", "wbox warn", "Chưa có bản vẽ DD cho dòng này."));
  for (const d of it.drawings) B.appendChild(linkRow("d:" + (d.doc === "d4407d2f69" ? "" : d.doc + ":") + d.page, d.label, d.sub || "Trang " + d.page + " – DD 1st Submission", () => goPage(d.doc, d.page, d.boxes), null, { doc: d.doc, page: d.page }));
  { // trang người dùng tự gắn từ bảng
    const ex = [];
    for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.extra) for (const x of r.extra) ex.push({ x, owner, d, mine: !!me && owner === me.email }); }
    B.appendChild(el("h4", null, "Trang gắn thêm từ bảng (" + ex.length + ")"));
    if (!ex.length) B.appendChild(el("div", "wbox", "Chọn trang trên bảng rồi bấm “＋ WBS” để gắn vào hạng mục này."));
    for (const e2 of ex) {
      const dd = board.docs[e2.x.doc];
      const r = linkRow(null, (dd ? dd.name : e2.x.doc) + " · tr." + e2.x.page, e2.mine ? "Bạn gắn" : "Bởi " + (e2.d.author || e2.owner), () => goPage(e2.x.doc, e2.x.page), null, { doc: e2.x.doc, page: e2.x.page });
      if (e2.mine) { const rm = el("button", "v", "✕"); rm.title = "Bỏ gắn"; rm.onclick = (ev) => { ev.stopPropagation(); st.extra = st.extra.filter((q) => q !== e2.x); queueSave(); openWbsItem(id, true); }; r.appendChild(rm); }
      B.appendChild(r);
    }
  }
  if (it.files.length) {
    B.appendChild(el("h4", null, "File CAD"));
    for (const f2 of it.files) B.appendChild(linkRow(null, f2.label, f2.path.split("/").pop(), () => { const u = src.openUrl(f2.path); if (u) window.open(u, "_blank"); else status("Chưa tìm thấy file trên Drive", 3000); }));
  }
  B.appendChild(el("h4", null, "Rà soát"));
  for (const [k, lab] of CHK) {
    const l = el("label"); const c = el("input"); c.type = "checkbox"; c.checked = !!st.chk[k]; c.disabled = !me;
    c.onchange = () => { st.chk[k] = c.checked; st.by = me.name || me.email; st.at = new Date().toISOString().slice(0, 10); queueSave(); renderWbs(); };
    l.append(c, document.createTextNode(" " + lab)); B.appendChild(l);
  }
  const ta = el("textarea"); ta.placeholder = me ? "Ghi chú của bạn… (Ctrl+V để dán hình)" : "Đăng nhập để ghi chú"; ta.value = st.note || ""; ta.disabled = !me;
  ta.oninput = () => { st.note = ta.value; st.by = me.name || me.email; st.at = new Date().toISOString().slice(0, 10); queueSave(); };
  B.appendChild(ta);
  { // hình mô tả tình trạng: dán Ctrl+V vào ô ghi chú, thêm file, hoặc cắt từ bảng
    const holder = el("div"), redraw = () => { holder.innerHTML = ""; holder.appendChild(thumbs(id, redraw)); renderWbs(); };
    const bar = el("div", "wnb"), fi = el("input"); fi.type = "file"; fi.accept = "image/*"; fi.multiple = true; fi.style.display = "none";
    fi.onchange = async () => { await pasteFiles(id, [...fi.files], redraw); fi.value = ""; };
    const b1 = el("button", null, "＋ Thêm ảnh"), b3 = el("button", null, "✂ Cắt hình từ bảng"); b1.onclick = () => fi.click(); b3.onclick = () => startCrop(id, false);
    b3.title = "Kéo chọn vùng trên một trang của bảng để thêm vào hạng mục này";
    if (!me) { b1.disabled = true; b3.disabled = true; }
    bar.append(b1, b3, el("small", null, "Hoặc bấm Ctrl+V trong ô ghi chú để dán hình"), fi); B.appendChild(bar);
    ta.addEventListener("paste", (e) => { const fl = [...(e.clipboardData ? e.clipboardData.files : [])].filter((x) => /^image\//.test(x.type)); if (fl.length) { e.preventDefault(); pasteFiles(id, fl, redraw); } });
    holder.appendChild(thumbs(id, redraw)); B.appendChild(holder);
  }
  const peers = wbsPeers(id); if (peers.length) B.appendChild(el("div", "who", "Đã duyệt bởi: " + peers.join(", ")));
  for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.note && !(me && owner === me.email)) B.appendChild(el("div", "wbox", (d.author || owner) + ": " + r.note)); }
  // đưa bản vẽ chính lên màn hình
  const first = mainOf(id) || it.drawings[0] || it.specs[0];
  if (!noFocus) showCtx({ kind: "item", id: it.id, items: [it], title: z.title.split(" — ")[0] + " · " + dStt(it) + ". " + dName(it) });
  renderSelBar();
}
/* ----- nút <> ẩn/hiện bảng thông tin hạng mục ----- */
let wbsInfoOn = false; try { wbsInfoOn = localStorage.getItem("pb_wbsinfo") === "1"; } catch (e) {}
function setWbsInfo(on) {
  wbsInfoOn = on; try { localStorage.setItem("pb_wbsinfo", on ? "1" : "0"); } catch (e) {}
  if (on && wbsCur) openWbsItem(wbsCur, true); else $("#wbsd").classList.add("hidden");
  renderWbs();
}
/* ----- vùng khoanh do người dùng chọn lại (lưu theo hạng mục + trang, cả nhóm thấy) ----- */
const rgKey = (doc, page) => doc + "#" + page;
// wbs.docAlias: { idMới: idCũ } khi thay file nặng bằng bản nhẹ – vùng đã chỉnh trên file cũ vẫn dùng được
const aliasOld = (doc) => (wbs && wbs.docAlias && wbs.docAlias[doc]) || null;
const aliasNew = (doc) => { const a = wbs && wbs.docAlias; if (a) for (const [n, o] of Object.entries(a)) if (o === doc) return n; return null; };
function regionOf(id, doc, page) { // vùng khoanh do người dùng chỉnh (bản chỉnh mới nhất của nhóm); null = dùng mặc định
  const ks = [rgKey(doc, page)]; if (aliasOld(doc)) ks.push(rgKey(aliasOld(doc), page)); let best = null, bt = "";
  for (const [owner, d] of Object.entries(notes)) {
    const r = d.wbs && d.wbs[id]; if (!r || !r.rg) continue;
    for (const k of ks) {
      if (r.rg[k] === undefined) continue;
      const t = (r.rgts && r.rgts[k]) || ""; if (best === null || t > bt || (t === bt && me && owner === me.email)) { best = r.rg[k]; bt = t; }
    }
  }
  return best === null || best === "auto" ? null : best;
}
function setRegion(id, doc, page, boxes) { // boxes = null → trả về mặc định; [] → bỏ hết vùng khoanh trên trang này
  if (!edOK()) return false;
  const st = wbsState(id); st.rg = st.rg || {}; st.rgts = st.rgts || {}; const k = rgKey(doc, page);
  st.rg[k] = boxes ? boxes.map((b) => b.map((v) => Math.round(v * 1e4) / 1e4)) : "auto"; st.rgts[k] = new Date().toISOString();
  touchSt(st); queueSave(); return true;
}
/* ----- lớp ký hiệu hạng mục trên bảng (khoanh trên layout, nhãn mã trên phối cảnh) – sửa được ----- */
let mkOn = true, mkEdit = false; try { mkOn = localStorage.getItem("pb_mkon") !== "0"; } catch (e) {}
function markIndex() {
  const idx = new Map(), add = (k, o) => { if (!idx.has(k)) idx.set(k, { tag: false, items: new Map() }); const e = idx.get(k); if (o.tag) e.tag = true; if (o.it && !e.items.has(o.it.id)) e.items.set(o.it.id, o.it); };
  for (const { it } of allWbsItems()) {
    for (const d of it.drawings || []) if (d.boxes) add(rgKey(d.doc, d.page), { it, tag: d.mk === "tag" || isPersp(d) });
    for (const nd of Object.values(notes)) { const r = nd.wbs && nd.wbs[it.id]; if (r && r.rg) for (const k of Object.keys(r.rg)) { const [dd, pp] = k.split("#"), nn = aliasNew(dd); add(nn ? rgKey(nn, +pp) : k, { it }); } }
  }
  return idx;
}
function pageMarks(doc, page) { // mọi vùng khoanh của mọi hạng mục trên 1 trang (để ô layout luôn hiện cùng một khung nhìn)
  const E = markIndex().get(rgKey(doc, page)); if (!E) return [];
  return [...E.items.values()].flatMap((it) => boxesOn(it, doc, page));
}
function boxesOn(it, doc, page) { const own = regionOf(it.id, doc, page); if (own) return own; const d = (it.drawings || []).find((x) => x.doc === doc && x.page === page && x.boxes); return d ? d.boxes : []; }
function renderWbsMarks() { // ký hiệu chỉ hiện trong 3 ô xem khi gọi hạng mục / nhóm
  applyWbsEdits(); world.querySelectorAll(".wmk").forEach((e) => e.remove());
}
const afterMarkEdit = () => { renderWbsMarks(); picRedraws.forEach((f) => f()); };
function markEl(it, pe, b, i, tag, grp) {
  const m = el("div", "wmk " + (tag ? "tag" : "circ") + (grp ? " wgrp" : "")); m.dataset.id = it.id;
  Object.assign(m.style, { left: b[0] * 100 + "%", top: b[1] * 100 + "%", width: (b[2] - b[0]) * 100 + "%", height: (b[3] - b[1]) * 100 + "%" });
  // phối cảnh: chỉ hiện số note, cỡ chữ theo khung (kéo góc để phóng to / thu nhỏ); layout: vòng khoanh
  const lb = el("span", "wml", String(dStt(it))); lb.style.fontSize = tag ? Math.max(4, (b[3] - b[1]) * pe.it.h * 0.8) + "px" : Math.max(4, pe.it.w * 0.014) + "px";
  m.appendChild(lb); m.title = it.stt + ". " + dName(it) + (mkEdit ? "\nKéo: di chuyển · kéo góc: đổi cỡ · ✕: xoá" : "");
  if (!mkEdit || !canWrite) return m;
  const hd = el("span", "wmh"), x = el("span", "wmx", "✕"); m.append(hd, x);
  const commit = (fn) => { const doc = pe.it.doc, page = pe.it.page, list = boxesOn(it, doc, page).map((v) => v.slice()); fn(list); if (setRegion(it.id, doc, page, list)) afterMarkEdit(); };
  x.onpointerdown = (e) => { e.stopPropagation(); e.preventDefault(); };
  x.onclick = (e) => { e.stopPropagation(); commit((l) => l.splice(i, 1)); };
  m.onpointerdown = (e) => {
    if (e.target === x) return; e.stopPropagation(); e.preventDefault();
    const R = pe.el.getBoundingClientRect(), sx = e.clientX, sy = e.clientY, rz = e.target === hd; let moved = false, nb = b.slice();
    m.setPointerCapture(e.pointerId);
    const mv = (ev) => {
      const dx = (ev.clientX - sx) / R.width, dy = (ev.clientY - sy) / R.height; if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true;
      nb = rz ? [b[0], b[1], Math.max(b[0] + 0.004, b[2] + dx), Math.max(b[1] + 0.004, b[3] + dy)] : [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
      Object.assign(m.style, { left: nb[0] * 100 + "%", top: nb[1] * 100 + "%", width: (nb[2] - nb[0]) * 100 + "%", height: (nb[3] - nb[1]) * 100 + "%" });
    };
    const up = () => { m.removeEventListener("pointermove", mv); m.removeEventListener("pointerup", up); if (moved) commit((l) => { l[i] = nb; }); };
    m.addEventListener("pointermove", mv); m.addEventListener("pointerup", up);
  };
  return m;
}
function setMk(on, edit) {
  if (edit && !edOK()) return;
  mkOn = true; mkEdit = !!edit; renderWbs(); if (wvCtx) showCtx(null, true);
  if (mkEdit) status("Sửa ký hiệu: kéo để di chuyển, kéo góc để phóng/thu, ✕ để xoá. Thêm: bấm ⬚ trên ô rồi kéo khung.", 7000);
}
/* ảnh trang cho 2 ô hình: vẽ nhanh bản nhỏ trước, bản nét sau; giữ lại trong bộ nhớ để bấm hạng mục khác cùng trang hiện ngay */
const winCache = new Map();
function winPage(doc, page, px) {
  const k = doc + "#" + page + "@" + px;
  if (winCache.has(k)) { const e = winCache.get(k); winCache.delete(k); winCache.set(k, e); return e; }
  if (px < 2000) for (const [kk, e] of winCache) if (kk.startsWith(doc + "#" + page + "@") ) return e; // đã có bản nét thì dùng luôn
  const p = (async () => {
    const pdf = await getPdf(doc), pg = await pdf.getPage(page), v0 = pg.getViewport({ scale: 1 });
    const vp2 = pg.getViewport({ scale: Math.min(4, px / Math.max(v0.width, v0.height)) });
    const cv = document.createElement("canvas"); cv.width = Math.floor(vp2.width); cv.height = Math.floor(vp2.height);
    const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    await pg.render({ canvasContext: ctx, viewport: vp2 }).promise;
    const blob = await new Promise((ok) => cv.toBlob(ok, "image/jpeg", 0.9)); const url = URL.createObjectURL(blob);
    const img = new Image(); img.src = url; await img.decode();
    return { url, w: cv.width, h: cv.height, get img() { const i = new Image(); i.src = url; return i; } };
  })();
  winCache.set(k, p); p.catch(() => winCache.delete(k));
  while (winCache.size > 24) { const kk = winCache.keys().next().value; const e = winCache.get(kk); winCache.delete(kk); e.then((r) => URL.revokeObjectURL(r.url)).catch(() => {}); }
  return p;
}
/* =====================================================================
   3 Ô XEM (crop view) cho WBS: bảng lớn | ô trên | ô dưới – cùng một kiểu
   Nội dung lấy từ bố cục gốc; mặc định phối cảnh | layout | SPEC; ＋ để thêm hình từ bố cục gốc.
   Ký hiệu (vòng khoanh trên layout, số note trên phối cảnh) chỉ hiện ở đây, theo hạng mục / nhóm đang chọn.
   ===================================================================== */
const isPersp = (d) => /phối cảnh|thực tế|perspective/i.test(d.label || "") || /phối cảnh/i.test(d.sub || "");
let picSeq = 0, picRedraws = [], wvCtx = null, bdIt = null;
const viewItem = (v) => ({ doc: v.doc, page: v.page, crop: v.box, mk: v.mk });
function slotView(id, slot) {
  const m = me && notes[me.email] && notes[me.email].wbs && notes[me.email].wbs[id];
  if (m && m.view && m.view[slot] !== undefined) return m.view[slot] || null;
  for (const d of Object.values(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.view && r.view[slot]) return r.view[slot]; }
  return null;
}
function setSlotView(id, slot, val) { if (!edOK()) return false; const st = wbsState(id); st.view = st.view || {}; st.view[slot] = val; touchSt(st); queueSave(); return true; }
// mỗi ô lưu được nhiều hình: view[slot] là mảng (bản cũ: 1 đối tượng)
const slotViews = (id, slot) => { const v = slotView(id, slot); return !v ? [] : Array.isArray(v) ? v : [v]; };
let wvFocus = null; // hình vừa thêm / sửa: ô mở ngay tại hình đó
// at >= 0: thay hình thứ at (📌 sửa khung hình đang xem); at < 0: thêm hình mới vào cuối (＋)
function putSlotView(id, slot, val, at) {
  if (!edOK()) return false; const a = slotViews(id, slot).slice();
  if (at >= 0 && at < a.length) a[at] = val; else a.push(val);
  const h = slotHide(id, slot), key = rgKey(val.doc, val.page); if (h.includes(key)) setSlotHide(id, slot, h.filter((x) => x !== key));
  wvFocus = { slot, i: at >= 0 && at < a.length ? at : a.length - 1 };
  return setSlotView(id, slot, a);
}
// trang đã xoá khỏi từng ô (nút 🗑): mảng "doc#page"; của mình ưu tiên, chưa có thì theo người khác
function slotHide(id, slot) {
  const m = me && notes[me.email] && notes[me.email].wbs && notes[me.email].wbs[id];
  if (m && m.hide && m.hide[slot] !== undefined) return m.hide[slot] || [];
  for (const d of Object.values(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.hide && r.hide[slot]) return r.hide[slot]; }
  return [];
}
function setSlotHide(id, slot, arr) { if (!edOK()) return false; const st = wbsState(id); st.hide = st.hide || {}; st.hide[slot] = arr; touchSt(st); queueSave(); return true; }
function pageIsTag(doc, page) { const E = markIndex().get(rgKey(doc, page)); return !!(E && E.tag); }
function uniqPages(list) { const s = new Set(), o = []; for (const d of list) { const k = rgKey(d.doc, d.page); if (!s.has(k)) { s.add(k); o.push(d); } } return o; }
// tài liệu thuộc bộ DD (TKKT / DD): theo đường dẫn file, vd ".../TKKT_DD/...", "1F1.5 - DD 1st Submission.pdf"
const docPathOf = (id) => ((docsAll && docsAll[id]) || (board && board.docs && board.docs[id]) || {}).path || "";
const isDD = (id) => /(^|[\/_\s.-])(DD|TKKT)([\/_\s.-]|$)/i.test(docPathOf(id));
// danh sách trang cho 3 ô từ một nhóm hạng mục: phối cảnh | layout (DD trước, không có DD thì layout SD) | SPEC
function pagesOf(items) {
  const dr = items.flatMap((it) => it.drawings || []);
  const per = uniqPages(dr.filter(isPersp)).map((d) => ({ doc: d.doc, page: d.page, mk: "tag" })).sort((a, b) => a.page - b.page);
  const lay0 = uniqPages(dr.filter((d) => !isPersp(d))).map((d) => ({ doc: d.doc, page: d.page }));
  const dd = lay0.filter((d) => isDD(d.doc)), lay = dd.length ? dd : lay0;
  const specs = items.flatMap((it) => (it.specs || []).map((s) => ({ doc: s.doc, page: s.page })));
  for (const it of items) for (const d of Object.values(notes)) { const r = d.wbs && d.wbs[it.id]; if (r && r.extra) for (const x of r.extra) specs.push({ doc: x.doc, page: x.page }); }
  return { per, lay, spec: uniqPages(specs) };
}
// bộ DD của một khu (mã khu ở đầu tên khu, vd "1F1.1"): tìm theo đường dẫn file (kể cả bản copy trong dupes)
// -> mọi trang bản vẽ DD (trừ Dwg Schedule) và mọi trang SPEC trong thư mục DD của khu đó
const zonePgCount = {};
// đếm số trang 1 file mà không chiếm chỗ trong bộ nhớ đệm getPdf (chỉ giữ 3 file: mở thêm sẽ đóng file đang xem ở ô khác)
let countQ = Promise.resolve();
// đếm xong số trang các bộ DD của khu: vẽ lại 3 ô MỘT lần khi đã đếm xong hết (trước đây vẽ lại sau mỗi file → 3 ô chớp liên tục)
let ctxRefreshT = 0;
function refreshCtxSoon() {
  clearTimeout(ctxRefreshT);
  ctxRefreshT = setTimeout(() => { const pend = Object.values(zonePgCount).some((n) => n === 0); if (pend) return refreshCtxSoon(); if (wvCtx && $("#wv") && !$("#wv").classList.contains("hidden")) showCtx(null, true); }, 600);
}
function countPages(id) {
  const run = async () => { const d = docsAll[id]; const buf = await cachedBytes(d.path); const p = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise; const n = p.numPages; p.destroy(); return n; };
  const r = countQ.then(run, run); countQ = r.catch(() => {}); return r;
}
function zoneDD(zoneTitle) {
  const code = norm((zoneTitle || "").split(/[\s·—]/)[0] || ""); if (!/^(1f1\.\d|gf\d)$/.test(code)) return { lay: [], spec: [] };
  const re = new RegExp("(^|[^a-z0-9.])" + code.replace(".", "\\.") + "([^0-9]|$)"), lay = [], spec = [];
  const pagesOfDoc = (id, d) => {
    const n = d.pages || (docMeta[id] && docMeta[id].n) || zonePgCount[id];
    if (n) return Array.from({ length: n }, (_, i) => ({ doc: id, page: i + 1 }));
    if (!(id in zonePgCount)) { zonePgCount[id] = 0; countPages(id).then((c) => { zonePgCount[id] = c; refreshCtxSoon(); }).catch(() => { zonePgCount[id] = 1; refreshCtxSoon(); }); }
    return [{ doc: id, page: 1 }];
  };
  for (const [id, d] of Object.entries(docsAll || {})) {
    if (d.kind !== "pdf") continue;
    const ps = [d.path, ...(d.dupes || []).map((p) => (typeof p === "string" ? p : p.path))].map(norm);
    if (!ps.some((p) => re.test(p) && /(^|[\/_\s.-])(dd|tkkt)([\/_\s.-]|$)/.test(p))) continue;
    if (/spec|material|finish|furniture|switches/.test(ps[0])) spec.push(...pagesOfDoc(id, d));
    else if (!/schedule|issue record/.test(ps[0])) lay.push(...pagesOfDoc(id, d));
  }
  return { lay, spec };
}
function ctxDefaults(ctx) {
  const items = ctx.items, own = pagesOf(items);
  // ô nào hạng mục / nhóm không có trang: lấy của hạng mục tổng (cả gói) để chọn lại
  const f = allWbsItems().find((x) => x.it.id === items[0].id), pk = f ? pagesOf(f.p.items) : { per: [], lay: [], spec: [] };
  // gói chưa gắn trang DD nào: lấy cả bộ DD / SPEC của khu để lướt chọn (không có DD thì giữ layout SD)
  if (f && !pk.lay.some((d) => isDD(d.doc))) { const zd = zoneDD(f.z.title); if (zd.lay.length) pk.lay = zd.lay; if (!pk.spec.length) pk.spec = zd.spec; }
  // ô 2: layout DD của chính hạng mục > DD của gói / khu > layout SD của hạng mục > của gói
  const hasDD = (l) => l.some((d) => isDD(d.doc));
  const lay = hasDD(own.lay) ? own.lay : hasDD(pk.lay) ? pk.lay : own.lay.length ? own.lay : pk.lay;
  const per = own.per.length ? own.per : pk.per.slice(), spec = own.spec.length ? own.spec : pk.spec;
  if (ctx.kind === "item") { const m = mainOf(items[0].id); if (m && !per.some((d) => d.doc === m.doc && d.page === m.page)) per.unshift({ doc: m.doc, page: m.page }); }
  return { board: per.length ? per : lay.slice(0, 1), w1: per.length ? lay : lay.slice(1), w2: spec };
}
function wvEl() {
  let w = $("#wv"); if (w) return w;
  w = el("div"); w.id = "wv"; w.className = "hidden";
  w.innerHTML = '<div class="wvbar"><b class="wvt"></b><span class="sp"></span></div><div class="wvp" data-slot="board"></div><div class="wvdx"></div><div class="wvr"><div class="wvp" data-slot="w1"></div><div class="wvdy"></div><div class="wvp" data-slot="w2"></div></div>';
  document.body.appendChild(w);
  let rx = 0.6, ry = 0.5; try { const o = JSON.parse(localStorage.getItem("pb_wv") || "{}"); rx = o.x || rx; ry = o.y || ry; } catch (e) {}
  const apply = () => { w.style.setProperty("--wx", rx * 100 + "%"); w.querySelector(".wvr").style.setProperty("--wy", ry * 100 + "%"); };
  apply();
  const drag = (dv, horiz) => dv.addEventListener("pointerdown", (e) => {
    e.preventDefault(); dv.setPointerCapture(e.pointerId);
    const mv = (ev) => { const R = (horiz ? w.querySelector(".wvr") : w).getBoundingClientRect(); if (horiz) ry = Math.min(0.85, Math.max(0.15, (ev.clientY - R.top) / R.height)); else rx = Math.min(0.85, Math.max(0.25, (ev.clientX - R.left) / R.width)); apply(); };
    const up = () => { dv.removeEventListener("pointermove", mv); dv.removeEventListener("pointerup", up); try { localStorage.setItem("pb_wv", JSON.stringify({ x: rx, y: ry })); } catch (e) {} picRedraws.forEach((f) => f(true)); };
    dv.addEventListener("pointermove", mv); dv.addEventListener("pointerup", up);
  });
  drag(w.querySelector(".wvdx"), false); drag(w.querySelector(".wvdy"), true);
  return w;
}
window.addEventListener("resize", () => { wvPlace(); picRedraws.forEach((f) => f(true)); });
function wvPlace() { const w = $("#wv"); if (!w) return; w.style.left = ($("#side").classList.contains("hidden") ? 0 : $("#side").offsetWidth) + "px"; }
// ô đã bấm ⤢ để mở trang trên bố cục gốc: dùng cho nút 📌 trên thanh "Về 3 ô xem"
let wvFrom = null;
const slotNo = (s) => ({ board: 1, w1: 2, w2: 3 }[s] || "");
// doc/page: trang khác do người dùng chọn trên bảng (mặc định: trang đang mở từ ô)
function saveBoardFrame(doc, page) {
  if (!wvFrom || !edOK()) return;
  const f = Object.assign({}, wvFrom, doc ? { doc, page, mk: undefined } : {});
  const pe = pageEls.find((p) => p.it.doc === f.doc && p.it.page === f.page); if (!pe) return status("Không thấy trang này trên bảng", 3000);
  // khung đang thấy trên màn hình (trừ thanh bên trái / kết quả tìm), đổi ra toạ độ 0–1 của trang
  const W = vp.clientWidth, H = vp.clientHeight, L = $("#side").classList.contains("hidden") ? 0 : $("#side").offsetWidth, R = $("#results").classList.contains("hidden") ? 0 : $("#results").offsetWidth;
  const bx = (sx) => (sx - view.x) / view.s, by = (sy) => (sy - view.y) / view.s, it = pe.it, cl = (x) => Math.round(Math.max(0, Math.min(1, x)) * 1e4) / 1e4;
  const box = [cl((bx(L) - it.x) / it.w), cl((by(0) - it.y) / it.h), cl((bx(W - R) - it.x) / it.w), cl((by(H) - it.y) / it.h)];
  if (box[2] - box[0] < 0.002 || box[3] - box[1] < 0.002) { if (!doc) return status("Trang này không nằm trong khung đang xem", 3000); box.splice(0, 4, 0, 0, 1, 1); } // trang chọn nằm ngoài màn hình: lấy cả trang
  if (doc && sel.size) { sel.clear(); applySelection(); }
  if (putSlotView(f.id, f.slot, { doc: f.doc, page: f.page, box, mk: f.mk }, f.idx)) { status("Đã lưu vào ô " + slotNo(f.slot), 2500); if (wvCtx && wvCtx.id === f.id) { wvShow(); showCtx(null, true); } }
}
let wvAway = false; // đang xem bố cục gốc, có 3 ô xem để quay về (Esc)
function wvShow() { wvFrom = null; wvAway = false; if (!wvCtx) return; wvEl().classList.remove("hidden"); $("#wbsBoardBar").classList.add("hidden"); wvPlace(); renderSelBar(); }
function wvHide(keepBar) {
  const w = $("#wv"); if (w) w.classList.add("hidden");
  // thanh “Về 3 ô xem” đã bỏ: Esc để quay về; 📌 lưu khung nằm ở thanh dưới (renderSelBar)
  $("#wbsBoardBar").classList.add("hidden");
  updateImages(); // xếp lại các trang bảng gốc bị bỏ qua lúc 3 ô che
  wvAway = !!(keepBar && wvCtx);
  if (!wvAway) wvFrom = null;
  else if (!regionMode) status("Esc để về 3 ô xem", 3000);
  renderSelBar();
}
function showCtx(ctx, keep) {
  if (!keep) wvCtx = ctx; ctx = wvCtx; if (!ctx) return;
  const seq = ++picSeq, W = wvEl(), D = ctxDefaults(ctx);
  W.querySelector(".wvt").textContent = ctx.title;
  const bar = W.querySelector(".wvbar"); bar.querySelectorAll("button").forEach((b) => b.remove());
  const B = (t, tip, fn, on) => { const b = el("button", on ? "on" : null, t); b.title = tip; b.onclick = fn; bar.appendChild(b); return b; };
  // nút sửa ký hiệu / bố cục gốc đã chuyển xuống thanh từng ô (✎, ⤢); chỉ giữ ✕ đóng
  B("✕", "Đóng 3 ô xem", () => { wvCtx = null; wvHide(false); });
  picRedraws = []; W.classList.toggle("mkedit", mkEdit);
  for (const slot of ["board", "w1", "w2"]) {
    // ◀ ▶ lướt các hình của ô
    // hình đã lưu (＋ / 📌) đứng đầu, sau đó các trang mặc định chưa bị 🗑
    const sv = slotViews(ctx.id, slot), hid = new Set(slotHide(ctx.id, slot)), used = new Set(sv.map((v) => rgKey(v.doc, v.page)));
    const list = sv.map(viewItem).concat(D[slot].filter((d) => !used.has(rgKey(d.doc, d.page)) && !hid.has(rgKey(d.doc, d.page))));
    const k0 = wvFocus && wvFocus.slot === slot ? Math.min(wvFocus.i, list.length - 1) : 0;
    const host = W.querySelector(`.wvp[data-slot="${slot}"]`); host.innerHTML = "";
    host.appendChild(pane(slot, list, seq, ctx, sv.length > 0 || hid.size > 0, sv.length, Math.max(0, k0)));
  }
  wvFocus = null;
  wvShow();
}
function pickSlot(ctx, slot) {
  if (!edOK()) return;
  regionMode = { id: ctx.id, slot }; wvHide(true); setTool("crop");
  status("Phóng bố cục gốc tới trang cần lấy rồi kéo khung chọn vùng (Esc để huỷ)", 8000);
}
function pane(slot, list, seq, ctx, own, nSaved, k0) {
  const w = el("div", "pw"), h = el("div", "pwh"), body = el("div", "pwb"), inner = el("div", "pwi");
  let k = k0 || 0, v = { x: 0, y: 0, s: 1 }, natW = 1, natH = 1, addMode = false;
  // đoạn 1 – hình: ＋ thêm hình · 📌 lưu khung hình đang xem · 🗑 · ↺ · ⤢ | đoạn 2 – ký hiệu: ⬚ ghi ký hiệu · ✎ sửa ký hiệu
  const t = el("span", "pwt"), prev = el("button", null, "◀"), next = el("button", null, "▶"), pk = el("button", null, "＋"), ad = el("button", null, "⬚"), rs = el("button", null, "↺"), go = el("button", null, "⤢");
  prev.title = "Hình trước"; next.title = "Hình sau"; go.title = "Mở trang này trên bố cục gốc"; pk.title = "Thêm hình vào ô này: kéo khung trên bố cục gốc (◀ ▶ để lướt các hình)"; rs.title = "Trả ô này về mặc định (bỏ các hình đã thêm / đã xoá)";
  ad.title = "Ghi ký hiệu: bấm rồi kéo khung trong ô"; ad.style.display = canWrite && ctx.kind === "item" ? "" : "none"; pk.style.display = canWrite ? "" : "none";
  const me2 = el("button", mkEdit ? "on" : null, "✎"); me2.title = mkEdit ? "Đang sửa ký hiệu (bấm để tắt)" : "Sửa ký hiệu: kéo để di chuyển, kéo góc để phóng/thu, ✕ để xoá"; me2.style.display = canWrite ? "" : "none"; me2.onclick = () => setMk(true, !mkEdit);
  const sep = el("span", "pwsep"); sep.style.display = canWrite ? "" : "none";
  const sv = el("button", null, "📌"); sv.title = "Lưu khung đang xem cho hình này"; sv.style.display = canWrite ? "" : "none";
  sv.onclick = () => {
    const d = cur(); if (!d || !edOK()) return; const W = body.clientWidth, H = body.clientHeight, cl = (x) => Math.max(0, Math.min(1, x));
    // trang nằm giữa ô: trang chính, hoặc một trang lân cận đã kéo tới
    const cx = (W / 2 - v.x) / v.s, cy = (H / 2 - v.y) / v.s;
    let t = { doc: d.doc, page: d.page, mk: d.mk, x: 0, y: 0, w: natW, h: natH };
    if (!(cx >= 0 && cx <= natW && cy >= 0 && cy <= natH)) { const n = nbs.find((q) => cx >= q.x && cx <= q.x + q.w && cy >= q.y && cy <= q.y + q.h); if (n) t = { doc: n.p.it.doc, page: n.p.it.page, x: n.x, y: n.y, w: n.w, h: n.h }; }
    const box = [cl((-v.x / v.s - t.x) / t.w), cl((-v.y / v.s - t.y) / t.h), cl(((W - v.x) / v.s - t.x) / t.w), cl(((H - v.y) / v.s - t.y) / t.h)].map((x) => Math.round(x * 1e4) / 1e4);
    if (putSlotView(ctx.id, slot, { doc: t.doc, page: t.page, box, mk: t.mk }, k < nSaved ? k : -1)) { status(t.doc === d.doc && t.page === d.page ? "Đã lưu khung đang xem cho hình này" : "Đã đổi hình này sang trang mới", 2500); showCtx(null, true); }
  };
  /* trang lân cận theo bố cục gốc: kéo (pan) ra ngoài trang đang xem để thấy các bản vẽ bên cạnh */
  let nbs = [];
  // hình dùng chung với bố cục gốc: ảnh nhỏ có sẵn (_t.webp) hoặc bản vẽ PDF 520px của bảng (vẽ 1 lần, giữ lại) – không dùng bộ nhớ đệm hình nét của ô
  const nbLoad = (n) => {
    const p = n.p, it = p.it, put = (u) => { if (u && n.box.isConnected) n.im.src = u; };
    if (it.kind === "pdf") { if (p.failed) return; const k = keyOf(it); if (renderCache.has(k)) return put(renderCache.get(k)); queueRender(p, true, () => n.box.isConnected && nbVis(n)).then(() => { if (renderCache.has(k)) put(renderCache.get(k)); else n.on = false; }); return; }
    if (p.img && p.img.src && p.level > 0) put(p.img.src);
    const path = it.thumb || it.src; if (path) loadImg(path, put);
  };
  const nbVis = (n) => { const W = body.clientWidth, H = body.clientHeight, sx = v.x + n.x * v.s, sy = v.y + n.y * v.s; return !(sx + n.w * v.s < -80 || sx > W + 80 || sy + n.h * v.s < -80 || sy > H + 80); };
  const nbLazy = () => {
    const W = body.clientWidth, H = body.clientHeight;
    for (const n of nbs) {
      const sw = n.w * v.s, sx = v.x + n.x * v.s, sy = v.y + n.y * v.s;
      if (sx + sw < -80 || sx > W + 80 || sy + n.h * v.s < -80 || sy > H + 80) continue;
      // PDF mới (chưa có ảnh nhỏ sẵn) phải tải file + vẽ lại: chỉ làm khi trang đủ lớn trên màn hình để nhìn được
      if (!n.on && (sw >= 70 || n.p.it.kind !== "pdf" || renderCache.has(keyOf(n.p.it)))) { n.on = true; nbLoad(n); }
      if (!n.big && sw > 500 && n.p.it.kind !== "pdf" && n.p.it.src && n.p.it.thumb) { n.big = true; loadImg(n.p.it.src, (u) => { if (n.box.isConnected) n.im.src = u; }); } // phóng to: lấy ảnh nét
    }
  };
  const nbBuild = (d) => {
    nbs = []; const pe = pageEls.find((p) => p.it.doc === d.doc && p.it.page === d.page); if (!pe) return;
    const c = pe.it, k = natW / c.w, frag = document.createDocumentFragment();
    // tên các bộ hồ sơ (để biết đang ở bộ nào khi thu nhỏ)
    for (const { st } of setEls.values()) {
      const t = el("div", "pwst", st.s.title + (st.collapsed ? " (đang ẩn)" : ""));
      Object.assign(t.style, { left: (st.x - c.x) * k + "px", top: (st.y - c.y) * k + "px", width: st.w * k + "px", fontSize: Math.max(6, K.setHead * 0.45 * k) + "px" });
      frag.appendChild(t);
    }
    for (const p of pageEls) {
      if (p === pe || p.it.kind === "sheet") continue;
      const n = { p, x: (p.it.x - c.x) * k, y: (p.it.y - c.y) * k, w: p.it.w * k, h: p.it.h * k, box: el("div", "pwnb"), im: el("img") };
      Object.assign(n.box.style, { left: n.x + "px", top: n.y + "px", width: n.w + "px", height: n.h + "px" });
      const pn = el("span", "pn", p.it.page + "/" + ((board.docs[p.it.doc] || {}).pages || "?")); pn.style.fontSize = Math.max(4, n.w * 0.03) + "px";
      n.im.draggable = false; n.im.decoding = "sync"; n.box.append(n.im, pn); // sync: không để trống ảnh khi đang zoom/pan
      frag.appendChild(n.box); nbs.push(n);
    }
    inner.insertBefore(frag, inner.firstChild);
    nbLazy();
  };
  const dl = el("button", null, "🗑"); dl.title = "Xoá trang đang xem khỏi ô này (↺ để lấy lại)"; dl.style.display = canWrite ? "" : "none";
  // 🔍 zoom vùng trong ô: kéo khung → ô phóng tới khung đó (1 lần rồi tự tắt)
  const zb = el("button", null, "🔍"); zb.title = "Zoom vùng: bấm rồi kéo khung trong ô"; let zMode = false;
  const setZ = (on) => { zMode = on; zb.classList.toggle("on", on); body.classList.toggle("zbox", on); if (on && addMode) ad.onclick(); };
  zb.onclick = () => setZ(!zMode);
  h.append(prev, t, next, zb, pk, sv, dl, rs, go, sep, ad, me2); body.appendChild(inner); w.append(h, body);
  rs.style.display = own && canWrite ? "" : "none";
  const cur = () => list[k];
  const tagPg = (d) => d.mk === "tag" || pageIsTag(d.doc, d.page);
  let raf = 0, lastS = 0, invT = 0;
  // --inv (độ dày nét ký hiệu) đổi là trình duyệt phải vẽ lại cả ô (~800 trang lân cận) → chỉ đổi khi đã ngừng zoom, tránh chớp
  const setInv = () => { invT = 0; if (v.s !== lastS) { lastS = v.s; inner.style.setProperty("--inv", (1 / v.s).toFixed(4)); } };
  const ap = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; inner.style.transform = `translate3d(${v.x}px,${v.y}px,0) scale(${v.s})`; if (v.s !== lastS) { if (!lastS) setInv(); else { clearTimeout(invT); invT = setTimeout(setInv, 200); } } if (nbs.length) nbLazy(); }); };
  const fitBox = (bx, mode) => {
    const W = body.clientWidth || 400, H = body.clientHeight || 260; let x0 = 0, y0 = 0, x1 = 1, y1 = 1;
    if (bx && bx.length) { x0 = Math.min(...bx.map((b) => b[0])); y0 = Math.min(...bx.map((b) => b[1])); x1 = Math.max(...bx.map((b) => b[2])); y1 = Math.max(...bx.map((b) => b[3])); }
    let rw = (x1 - x0) * natW, rh = (y1 - y0) * natH;
    if (mode === "crop") { rw *= 1.03; rh *= 1.03; } else if (mode === "plan") { rw *= 1.12; rh *= 1.2; } else if (mode === "persp") { x0 = 0; x1 = 1; rw = natW; rh = Math.max(rh * 1.4, natH * 0.45); } else { rw = Math.max(rw, 1); rh = Math.max(rh, 1); }
    v.s = Math.min(W / rw, H / rh); v.x = W / 2 - ((x0 + x1) / 2) * natW * v.s; v.y = H / 2 - ((y0 + y1) / 2) * natH * v.s; ap();
  };
  const fit = () => {
    const d = cur(); if (!d) return;
    if (d.crop) return fitBox([d.crop], "crop");
    if (tagPg(d)) { const bx = ctx.items.flatMap((it) => boxesOn(it, d.doc, d.page)); return bx.length ? fitBox(bx, "persp") : fitBox(null); }
    const pm = pageMarks(d.doc, d.page); return pm.length ? fitBox(pm, "plan") : fitBox(null);
  };
  const pins = () => {
    inner.querySelectorAll(".wmk").forEach((x) => x.remove()); const d = cur(); if (!d) return;
    const host = { el: inner, it: { doc: d.doc, page: d.page, w: natW, h: natH } }, tg = tagPg(d);
    for (const it of ctx.items) boxesOn(it, d.doc, d.page).forEach((b, i) => inner.appendChild(markEl(it, host, b, i, tg, ctx.kind === "group")));
  };
  const load = async () => {
    const many = list.length > 1; prev.style.display = next.style.display = t.style.display = many ? "" : "none";
    if (!list.length) { go.style.display = dl.style.display = "none"; inner.innerHTML = ""; inner.style.transform = ""; inner.appendChild(el("div", "pwload wrap", canWrite ? "Ô trống. Bấm ＋ rồi kéo khung trên bố cục gốc để thêm hình vào ô này." : "Ô trống.")); return; }
    const d = cur(); go.style.display = ""; t.textContent = k + 1 + "/" + list.length; prev.disabled = k === 0; next.disabled = k === list.length - 1;
    inner.innerHTML = ""; inner.style.transform = ""; inner.appendChild(el("div", "pwload", "Đang tải hình…"));
    let node, upgrade = false;
    try {
      const doc = board.docs[d.doc];
      if (doc && doc.kind === "img") { const im = new Image(); im.src = cache.get(doc.path) || await src.blobUrl(doc.path); await im.decode(); node = im; natW = im.naturalWidth; natH = im.naturalHeight; }
      else { const r = await winPage(d.doc, d.page, 1100); node = r.img; natW = r.w; natH = r.h; upgrade = true; }
      if (seq !== picSeq) return;
      inner.innerHTML = ""; node.className = "pwimg"; node.draggable = false; node.decoding = "sync"; inner.style.width = natW + "px"; inner.style.height = natH + "px"; inner.appendChild(node);
      try { nbBuild(d); } catch (e2) { console.warn("trang lân cận:", e2); nbs = []; } // lỗi phần trang lân cận không được làm hỏng hình chính
      if (upgrade) winPage(d.doc, d.page, 2600).then((r) => { if (seq === picSeq && cur() === d && node.isConnected && node.src !== r.url) { const im = r.img; im.className = "pwimg"; im.draggable = false; im.decoding = "sync"; node.replaceWith(im); node = im; } }).catch(() => {});
      pins(); fit();
      picRedraws.push((refit) => { if (inner.isConnected && cur() === d) { pins(); if (refit) fit(); } });
    } catch (e) {
      // file bị đóng giữa chừng (bộ nhớ đệm PDF đầy): tải lại 1 lần
      if (!load.retried && /cancel|destroy/i.test(e.message || "") && seq === picSeq) { load.retried = true; return load(); }
      inner.innerHTML = "";
      // danh sách file trên Drive chưa về: chờ, bảng dựng lại xong sẽ tự tải lại 3 ô
      if (e.noDoc || !board.docs[d.doc]) {
        if (!filesDone) { ctxWaitDocs = true; inner.appendChild(el("div", "pwload wrap", "Đang chờ danh sách file trên Drive… (tự tải lại)")); }
        else inner.appendChild(el("div", "pwload wrap", "Không thấy file của trang này trên Drive (đã xoá / đổi tên?). Bấm ↺ để trả ô về mặc định, hoặc ◀ ▶ xem trang khác."));
        return;
      }
      inner.appendChild(el("div", "pwload wrap", "Không tải được hình: " + (e.message || e)));
    }
  };
  prev.onclick = () => { if (k > 0) { k--; load(); } }; next.onclick = () => { if (k < list.length - 1) { k++; load(); } };
  pk.onclick = () => pickSlot(ctx, slot);
  ad.onclick = () => { if (!edOK()) return; addMode = !addMode; ad.classList.toggle("on", addMode); body.classList.toggle("adding", addMode); if (addMode) status("Kéo khung trong ô để đặt ký hiệu cho “" + dName(ctx.items[0]) + "”", 5000); };
  rs.onclick = () => { setSlotView(ctx.id, slot, null); setSlotHide(ctx.id, slot, []); showCtx(null, true); };
  // 🗑 xoá trang đang xem khỏi ô này (chỉ bỏ khỏi ô, không gỡ bản vẽ khỏi hạng mục; ↺ để lấy lại)
  dl.onclick = () => {
    const d = cur(); if (!d || !edOK()) return; const key = rgKey(d.doc, d.page);
    if (k < nSaved) { // hình đã thêm: bỏ khỏi danh sách đã lưu
      const a = slotViews(ctx.id, slot).slice(); a.splice(k, 1); setSlotView(ctx.id, slot, a.length ? a : null);
      if (a.some((x) => rgKey(x.doc, x.page) === key)) { wvFocus = { slot, i: Math.max(0, k - 1) }; status("Đã xoá hình khỏi ô " + slotNo(slot), 3000); return showCtx(null, true); }
    }
    const arr = slotHide(ctx.id, slot).slice(); if (!arr.includes(key)) arr.push(key); // trang mặc định cùng trang: ẩn luôn
    wvFocus = { slot, i: Math.max(0, k - 1) };
    if (setSlotHide(ctx.id, slot, arr)) { status("Đã xoá hình khỏi ô " + slotNo(slot) + " · ↺ để lấy lại", 3000); showCtx(null, true); }
  };
  go.onclick = () => { const d = cur(); wvFrom = { id: ctx.id, slot, doc: d.doc, page: d.page, mk: d.mk, idx: k < nSaved ? k : -1 }; wvHide(true); renderSelBar(); goPage(d.doc, d.page, d.crop ? [d.crop] : ctx.items.flatMap((it) => boxesOn(it, d.doc, d.page)), true); };
  body.addEventListener("wheel", (e) => { e.preventDefault(); const r = body.getBoundingClientRect(), cx = e.clientX - r.left, cy = e.clientY - r.top, ns = Math.min(8, Math.max(0.004, v.s * Math.exp(-e.deltaY * 0.0015))); v.x = cx - (cx - v.x) * (ns / v.s); v.y = cy - (cy - v.y) * (ns / v.s); v.s = ns; ap(); }, { passive: false });
  body.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; e.preventDefault(); body.setPointerCapture(e.pointerId); body.classList.add("panning");
    const r0 = body.getBoundingClientRect(), toN = (ev) => [Math.max(0, Math.min(1, (ev.clientX - r0.left - v.x) / v.s / natW)), Math.max(0, Math.min(1, (ev.clientY - r0.top - v.y) / v.s / natH))];
    let mv, up;
    if (zMode) {
      const zs = el("div", "zsel"); body.appendChild(zs); let ex = e.clientX, ey = e.clientY;
      mv = (ev) => { ex = ev.clientX; ey = ev.clientY; Object.assign(zs.style, { left: Math.min(e.clientX, ex) - r0.left + "px", top: Math.min(e.clientY, ey) - r0.top + "px", width: Math.abs(ex - e.clientX) + "px", height: Math.abs(ey - e.clientY) + "px" }); };
      up = () => {
        zs.remove(); setZ(false); if (Math.abs(ex - e.clientX) < 8 || Math.abs(ey - e.clientY) < 8) return;
        const W = body.clientWidth, H = body.clientHeight, x0 = (Math.min(e.clientX, ex) - r0.left - v.x) / v.s, y0 = (Math.min(e.clientY, ey) - r0.top - v.y) / v.s;
        const rw = Math.abs(ex - e.clientX) / v.s, rh = Math.abs(ey - e.clientY) / v.s, ns = Math.min(8, W / rw, H / rh);
        v.s = ns; v.x = W / 2 - (x0 + rw / 2) * ns; v.y = H / 2 - (y0 + rh / 2) * ns; ap();
      };
    } else if (addMode) {
      const a = toN(e), sel = el("div", "rsel"); inner.appendChild(sel);
      const paint = (b) => Object.assign(sel.style, { left: Math.min(a[0], b[0]) * 100 + "%", top: Math.min(a[1], b[1]) * 100 + "%", width: Math.abs(b[0] - a[0]) * 100 + "%", height: Math.abs(b[1] - a[1]) * 100 + "%" });
      mv = (ev) => paint(toN(ev));
      up = (ev) => {
        sel.remove(); const b = toN(ev), bx = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
        addMode = false; ad.classList.remove("on"); body.classList.remove("adding");
        if (bx[2] - bx[0] < 0.004 || bx[3] - bx[1] < 0.004) return;
        const d = cur(), it = ctx.items[0], l = boxesOn(it, d.doc, d.page).map((x) => x.slice()); l.push(bx);
        if (setRegion(it.id, d.doc, d.page, l)) { afterMarkEdit(); status("Đã thêm ký hiệu", 2000); }
      };
    } else { const sx = e.clientX - v.x, sy = e.clientY - v.y; mv = (ev) => { v.x = ev.clientX - sx; v.y = ev.clientY - sy; ap(); }; }
    const end = (ev) => { body.classList.remove("panning"); body.removeEventListener("pointermove", mv); body.removeEventListener("pointerup", end); body.removeEventListener("pointercancel", end); if (up) up(ev); };
    body.addEventListener("pointermove", mv); body.addEventListener("pointerup", end); body.addEventListener("pointercancel", end);
  });
  body.addEventListener("dblclick", (e) => { if (!e.target.closest(".wmk")) fit(); });
  body.addEventListener("dragstart", (e) => e.preventDefault());
  setTimeout(load, 0); return w;
}


/* ================= BỐ CỤC 4 CỘT: BOQ · BẢN VẼ · SPEC · CÁC HS KHÁC ================= */
// Mỗi file = 1 "bộ" (tiêu đề + line đậm + nút ẩn/hiện). File mới trên Drive tự hiện ra.
// Bố cục sửa riêng của mỗi người: notes[email].layout (v2). Trạng thái ẩn/hiện: notes[email].coll.
const clone = (o) => JSON.parse(JSON.stringify(o));
const K = { colW: 2240, colGap: 160, colHead: 230, pad: 40, setHead: 120, setGap: 50, gap: 15, tableK: 1 };
// PHỐI CẢNH: bộ concept / SD (phối cảnh 3D); BẢN VẼ rộng gấp đôi để xếp các bộ DD không bị quá dài
const BASE_COLS = [{ id: "BOQ", title: "BOQ" }, { id: "PERSP", title: "PHỐI CẢNH" }, { id: "DWG", title: "BẢN VẼ", w: 2 * K.colW }, { id: "SPEC", title: "SPEC" }, { id: "OTH", title: "CÁC HS KHÁC" }];
const keyOf = (it) => it.type === "link" ? "K:" + it.path : it.doc + "#" + it.page;
const isPageKey = (k) => !k.startsWith("K:");
const MK = { red: ["#dc2626", "Cần sửa"], amber: ["#f59e0b", "Cần xem lại"], green: ["#16a34a", "Đã duyệt"], blue: ["#2563eb", "Quan trọng"] };
const DROP_DIR = "02-INCOMING/00-CHUA LOC", IMG_RE = /^(jpe?g|png|webp|gif|bmp)$/;
const hashStr = (s2) => { let h = 5381; for (let i = 0; i < s2.length; i++) h = ((h << 5) + h + s2.charCodeAt(i)) | 0; return Math.abs(h).toString(36); };
const r1 = (v) => Math.round(v * 10) / 10;
var filesDone = false; // danh sách file trên Drive đã về
let files = [], origDone = false, docsAll = {}, SETS = new Map(), coll = {}, pendingIdx = [];
const docMeta = {}, sheetCache = {}, loadP = new Map(), loadErr = {}, setEls = new Map();

function classify(path, kind) {
  const p = norm(path);
  if (/boq|bao gia|du toan|budget|khoi luong|ngan sach/.test(p)) return "BOQ";
  if (kind === "xlsx") return /tien do|schedule|nhan su|danh sach|tracking|theo doi/.test(p) ? "OTH" : "BOQ";
  if (/spec|material|finish|furniture|vat lieu|ff&e|catalog/.test(p)) return "SPEC";
  if (isPerspPath(path)) return "PERSP";
  if (/dwg|drawing|ban ve|\bdd\b|\bsd\b|tkkt|layout|shop ?drawing|mat bang|\b3d\b/.test(p)) return "DWG";
  return "OTH";
}
// bộ phối cảnh 3D: tên file (hoặc thư mục chứa nó) là concept / SD / 3D / phối cảnh, không phải bộ DD / bản vẽ / spec
function isPerspPath(path) {
  const seg = norm(path).split("/"), file = seg.pop(), dir = seg.pop() || "";
  const P = /concept|scheme|phoi canh|perspective|render|(^|[^a-z0-9])(3d|sd)([^a-z0-9]|$)/, D = /(^|[^a-z0-9])(dd|tkkt|tktc|cd|dwgs?|ban ve|spec)([^a-z0-9]|$)/;
  if (D.test(file)) return false;
  if (P.test(file)) return true;
  return !D.test(dir) && P.test(dir);
}
// các file WBS đang dùng làm trang phối cảnh (kể cả bản nặng / bản nhẹ trong docAlias) cũng là bộ phối cảnh
function wbsPerspDocs() {
  const s = new Set(), w = wbsBase; if (!w || !w.zones) return s;
  for (const z of w.zones) for (const p of z.packages || []) for (const it of p.items || []) for (const d of it.drawings || []) if (isPersp(d)) s.add(d.doc);
  for (const [n, o] of Object.entries(w.docAlias || {})) { if (s.has(n)) s.add(o); if (s.has(o)) s.add(n); }
  return s;
}
// bộ bản vẽ nằm cùng 1 gói DD (thư mục chứa Dwgs/) -> đứng cạnh nhau trong cột BẢN VẼ, xếp theo mã khu
function dwgPackKey(path) {
  const p = norm(path), i = p.search(/\/(dwgs?|drawings?)\//), pk = i >= 0 ? p.slice(0, i) : p.replace(/\/[^/]*$/, "");
  const z = p.match(/1f1\.p?(\d)/) || p.match(/gf(\d)/);
  return (z ? "0" + z[0].replace(".p", ".") : "1") + "|" + pk; // có mã khu (bộ DD các gate) lên đầu cột
}
function collectSets() {
  const S = new Map(), known = new Set(); let ord = 0;
  const GM = { A: "DWG", F: "DWG", B: "SPEC", C: "OTH", D: "OTH" };
  docsAll = clone(baseBoard.docs);
  const byName = new Map();
  for (const [bid, d] of Object.entries(baseBoard.docs)) { known.add(d.path); (d.dupes || []).forEach((p) => known.add(typeof p === "string" ? p : p.path)); if (d.kind !== "img") byName.set(d.name.toLowerCase(), { id: bid, size: null }); }
  for (const it of baseBoard.items) {
    if (it.type !== "page") continue;
    const d = baseBoard.docs[it.doc]; let s = S.get(it.doc);
    if (!s) S.set(it.doc, s = { id: it.doc, title: d.name, path: d.path, kind: "pdf", pre: true, col: GM[d.group] || classify(d.path, "pdf"), ord: ord++, pages: [] });
    s.pages.push({ page: it.page, w: it.w, h: it.h, src: it.src, thumb: it.thumb });
  }
  const addFile = (path, size, mt, isNew) => {
    if (known.has(path) || /(^|\/)~\$/.test(path) || path.startsWith("_BOARD/") || /(^|\/)(desktop\.ini|thumbs\.db|\.ds_store)$/i.test(path)) return;
    const e = ((path.match(/\.(\w+)$/) || [])[1] || "").toLowerCase(), inDrop = path.startsWith(DROP_DIR + "/");
    // ngoài thư mục thả file chỉ lấy PDF/Excel; trong thư mục thả file lấy mọi loại (ảnh hiện như trang, còn lại là link)
    const kind = e === "pdf" ? "pdf" : /^(xlsx|xlsm|xls)$/.test(e) ? "xlsx" : !inDrop ? null : IMG_RE.test(e) ? "img" : "links";
    if (!kind) return;
    known.add(path);
    const id = "x" + hashStr(path), name = path.split("/").pop();
    // bản copy (cùng tên + cùng dung lượng, hoặc trùng tên file đã có trong bố cục gốc): không thêm bộ mới, chỉ ghi vào dupes
    const nk = name.toLowerCase(), twin = byName.get(nk);
    if (twin && (twin.size == null || twin.size === size)) { const d = docsAll[twin.id]; if (d) (d.dupes = d.dupes || []).push(path); return; }
    byName.set(nk, { id, size });
    if (kind === "links") { S.set(id, { id, title: name, path, kind, col: classify(path, kind), ord: ord++, size, mt, isNew, links: [{ path, name, ext: e || "?" }] }); return; }
    S.set(id, { id, title: name, path, kind, col: classify(path, kind), ord: ord++, size, mt, isNew });
    const m = docMeta[id] || cachedMeta(path, mt); if (m) docMeta[id] = m;
    docsAll[id] = { name, path, pages: kind === "img" ? 1 : m ? m.n : (sheetCache[id] ? sheetCache[id].sheets.length : 0), kind, group: "", dupes: [], scanned: false };
  };
  const att = {};
  for (const it of baseBoard.items) {
    if (it.type !== "link") continue;
    if (/^xls/i.test(it.ext)) { addFile(it.path, it.size || 0, "", false); continue; }
    const g = baseBoard.groups.find((g2) => it.x >= g2.x && it.x <= g2.x + g2.w && it.y >= g2.y && it.y <= g2.y + g2.h);
    const col = (g && GM[g.id]) || "OTH", id = "att-" + col;
    if (!att[id]) S.set(id, att[id] = { id, title: "Tệp đính kèm (CAD, ZIP…)", kind: "links", col, ord: 5000 + ord++, links: [] });
    att[id].links.push(it);
  }
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) addFile(f.path, f.size, f.mt, true);
  // bộ WBS dùng làm phối cảnh -> cột PHỐI CẢNH (trừ SPEC)
  const pd = wbsPerspDocs();
  for (const s of S.values()) if (s.kind === "pdf" && s.col !== "SPEC" && (pd.has(s.id) || (s.path && isPerspPath(s.path)))) s.col = "PERSP";
  // cột BẢN VẼ: các bộ cùng một gói DD đứng liền nhau, xếp theo mã khu; trong gói: bộ chính trước, "Dwg Schedule" sau
  const dw = [...S.values()].filter((s) => s.col === "DWG").map((s) => ({ s, k: dwgPackKey(s.path || s.title || ""), sch: /schedule|issue record/i.test(s.title || "") ? 1 : 0 }));
  dw.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0) || a.sch - b.sch || a.s.ord - b.s.ord);
  dw.forEach((x, i) => { x.s.ord = -10000 + i; });
  return S;
}
function cachedMeta(path, mt) { try { const v = localStorage.getItem("pb_pm:" + path + "|" + (mt || "")); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function defCollapsed(s) { return (s.kind === "pdf" && !s.pre && (s.size || 0) > 20e6) || (s.kind === "xlsx" && (s.size || 0) > 8e6); }
const isCollapsed = (s) => (s.id in coll ? !!coll[s.id] : defCollapsed(s));

function normL(l) {
  if (!l || l.v !== 2) l = { v: 2 };
  l.cols = l.cols || {}; l.extra = l.extra || []; l.colOrder = l.colOrder || []; l.sets = l.sets || {}; l.o = l.o || {}; l.hide = l.hide || []; l.hideSets = l.hideSets || [];
  return l;
}
function hasLayout(d) { const l = d && d.layout; return !!l && l.v === 2 && (Object.keys(l.cols || {}).length + (l.extra || []).length + (l.colOrder || []).length + Object.keys(l.sets || {}).length + Object.keys(l.o || {}).length + (l.hide || []).length + (l.hideSets || []).length) > 0; }
function colList() {
  const l = L || normL(null), ids = [...BASE_COLS.map((c) => c.id), ...l.extra.map((c) => c.id)];
  const order = l.colOrder.filter((id) => ids.includes(id)); for (const id of ids) if (!order.includes(id)) order.push(id);
  return order.map((id) => { const b = BASE_COLS.find((c) => c.id === id), x = b || l.extra.find((c) => c.id === id), o = l.cols[id] || {}; return { id, title: o.title || x.title, w: o.w || x.w || K.colW, base: !!b }; });
}
const setColOf = (s, cols) => { const o = L && L.sets[s.id]; return o && cols.some((c) => c.id === o.col) ? o.col : s.col; };
const ordOf = (s) => { const o = L && L.sets[s.id]; return o && o.ord != null ? o.ord : s.ord; };
function rawItems(s, iw) {
  const fit = (w, h) => { const f = Math.min(1, iw / w); return [r1(w * f), r1(h * f)]; };
  if (s.kind === "links") return s.links.map((l) => ({ type: "link", path: l.path, name: l.name, ext: l.ext, w: 230, h: 46 }));
  if (s.pre) return s.pages.map((p) => { const [w, h] = fit(p.w, p.h); return { type: "page", kind: "img", page: p.page, w, h, src: p.src, thumb: p.thumb }; });
  if (loadErr[s.id]) return null;
  if (s.kind === "img") { const m = docMeta[s.id]; if (!m) return null; const [w, h] = fit(m.sz[0][0], m.sz[0][1]); return [{ type: "page", kind: "img", page: 1, w, h, src: s.path, thumb: s.path }]; }
  if (s.kind === "pdf") { const m = docMeta[s.id]; if (!m) return null; return m.sz.map((wh, i) => { const [w, h] = fit(wh[0], wh[1]); return { type: "page", kind: "pdf", page: i + 1, w, h }; }); }
  const c = sheetCache[s.id]; if (!c) return null;
  return c.sheets.map((sh, i) => { const k = Math.min(K.tableK, iw / sh.pw); return { type: "page", kind: "sheet", page: i + 1, name: sh.name, w: r1(sh.pw * k), h: r1(sh.ph * k), k, sh }; });
}
function layoutBoard() {
  const cols = colList(), l = L || normL(null), hideS = new Set(l.hideSets), hide = new Set(l.hide), O = l.o;
  const groups = [], sets = [], items = [], all = [...SETS.values()]; let x = 0;
  for (const c of cols) {
    const list = all.filter((s) => !hideS.has(s.id) && setColOf(s, cols) === c.id).sort((a, b) => ordOf(a) - ordOf(b));
    let y = K.colHead;
    for (const s of list) {
      const sx = x + K.pad, sw = c.w - 2 * K.pad, cx = sx + 20, cy = y + K.setHead + 16, iw = sw - 40;
      const st = { id: s.id, s, x: sx, y, w: sw, col: c.id, cx, cy, collapsed: isCollapsed(s), state: "ok", n: 0 };
      let h = K.setHead;
      if (!st.collapsed) {
        const raw = rawItems(s, iw);
        if (!raw) { st.state = loadErr[s.id] ? "err" : "need"; h = K.setHead + 180; }
        else {
          let rx = 0, ry = 0, rh = 0, bottom = 0;
          for (const r of raw) {
            r.doc = s.id; const key = keyOf(r);
            if (hide.has(key)) continue;
            if (rx > 0 && rx + r.w > iw) { rx = 0; ry += rh + K.gap; rh = 0; }
            let px = rx, py = ry; rx += r.w + K.gap; rh = Math.max(rh, r.h);
            const o = O[key]; if (o) { px = o.x; py = o.y; }
            Object.assign(r, { x: r1(cx + px), y: r1(cy + py), ox: cx, oy: cy, set: s.id });
            items.push(r); bottom = Math.max(bottom, py + r.h); st.n++;
          }
          h = Math.max(K.setHead + 16 + bottom + 30, K.setHead + 70);
        }
      }
      st.h = h; sets.push(st); y += h + K.setGap;
    }
    groups.push({ id: c.id, title: c.title, base: c.base, x, y: 0, w: c.w, h: Math.max(y + K.pad, 1600) });
    x += c.w + K.colGap;
  }
  return { groups, sets, items };
}
function rebuildBoard() {
  SETS = collectSets();
  const lay = layoutBoard();
  board = { project: baseBoard.project, docs: docsAll, groups: lay.groups, sets: lay.sets, items: lay.items };
  build(); applySelection(); renderAnnotations();
  for (const st of board.sets) if (st.state === "need") ensureLoaded(st.s);
  if (ctxWaitDocs && wvCtx) { ctxWaitDocs = false; showCtx(null, true); } // 3 ô đang chờ file: tải lại
}
var ctxWaitDocs = false;
let rbT = 0;
function scheduleRebuild() {
  clearTimeout(rbT);
  rbT = setTimeout(() => { const a = document.activeElement; if (eDrag || (a && world.contains(a) && a.isContentEditable)) return scheduleRebuild(); rebuildBoard(); }, 150);
}
function infoText(st) {
  const s = st.s; let t;
  if (s.kind === "links") t = s.path ? (s.links[0].ext || "").toUpperCase() + " · link" : s.links.length + " tệp";
  else if (s.kind === "img") t = "ảnh";
  else if (s.kind === "xlsx") t = sheetCache[s.id] ? sheetCache[s.id].sheets.length + " sheet" : "Excel";
  else t = (docsAll[s.id] && docsAll[s.id].pages ? docsAll[s.id].pages + " trang" : "PDF");
  if (s.size && !s.pre) t += " · " + (s.size / 1048576).toFixed(1) + " MB";
  if (st.collapsed) t += " · đang ẩn";
  return t;
}

/* ----- dựng phần tử trên bảng ----- */
function build() {
  // giữ ảnh đã tải + bản vẽ nét của trang cũ để dựng lại bảng không bị nháy trắng
  const keep = new Map(); for (const p of pageEls) keep.set(keyOf(p.it), p);
  world.innerHTML = ""; pageEls.length = 0; nodeEls.clear(); setEls.clear();
  const B = (cls, txt, title, fn) => { const b = el("button", cls, txt); b.title = title; b.onclick = fn; return b; };
  for (const g of board.groups) {
    const d = el("div", "grp"); d.dataset.gid = g.id; Object.assign(d.style, { left: g.x + "px", top: g.y + "px", width: g.w + "px", height: g.h + "px" });
    d.appendChild(el("div", "gt", g.title));
    const c = el("div", "gctl");
    c.append(B(null, "⊟", "Ẩn tất cả các bộ trong vùng này", () => collapseCol(g.id, true)), B(null, "⊞", "Hiện tất cả các bộ trong vùng này", () => collapseCol(g.id, false)));
    c.append(B("eo", "✎", "Đổi tên vùng", () => renameCol(g.id)));
    if (!g.base) c.append(B("eo danger", "✕", "Xoá vùng (các bộ bên trong trở về vùng mặc định)", () => deleteCol(g.id)));
    const gm = el("div", "gm eo", "✥"); gm.title = "Kéo để đổi thứ tự vùng";
    c.prepend(gm); d.appendChild(c);
    const gw = el("div", "gw eo"); gw.title = "Kéo để đổi độ rộng vùng"; d.appendChild(gw);
    world.appendChild(d);
  }
  for (const st of board.sets) {
    const d = el("div", "set" + (st.collapsed ? " col" : "")); d.dataset.sid = st.id;
    Object.assign(d.style, { left: st.x + "px", top: st.y + "px", width: st.w + "px", height: st.h + "px" });
    const h = el("div", "sh"); h.title = st.s.path || "";
    h.appendChild(B("tg", st.collapsed ? "▸ Hiện" : "▾ Ẩn", st.collapsed ? "Hiện bộ hồ sơ này" : "Ẩn bộ này (chỉ còn tiêu đề) cho nhẹ bảng", () => toggleSet(st.id)));
    h.appendChild(el("b", null, st.s.title));
    if (st.s.isNew) h.appendChild(el("span", "new", "MỚI"));
    h.appendChild(el("small", null, infoText(st)));
    const bs = el("span", "sb");
    if (st.s.path) bs.appendChild(B(null, "📂", "Mở file gốc trên Drive", () => openPath(st.s.path)));
    bs.appendChild(B("eo danger", "✕", "Gỡ bộ này khỏi bảng (khôi phục được)", () => removeSet(st.id)));
    h.appendChild(bs); d.appendChild(h);
    if (!st.collapsed && st.state !== "ok") d.appendChild(el("div", "ph", st.state === "err" ? "⚠ Không đọc được file: " + loadErr[st.id] : "Đang tải " + (st.s.kind === "xlsx" ? "Excel" : st.s.kind === "img" ? "ảnh" : "PDF") + "…"));
    world.appendChild(d); setEls.set(st.id, { st, el: d });
  }
  for (const it of board.items) {
    const k = keyOf(it);
    if (it.type === "page") {
      const d = el("div", "pg" + (it.kind === "sheet" ? " sheet" : "")); Object.assign(d.style, { left: it.x + "px", top: it.y + "px", width: it.w + "px", height: it.h + "px" });
      d.dataset.doc = it.doc; d.dataset.page = it.page; d.dataset.k = k;
      const img = el("img"); img.alt = ""; img.draggable = false; if (it.kind !== "sheet") d.appendChild(img);
      d.appendChild(el("span", "pn", it.kind === "sheet" ? it.name : it.page + "/" + ((board.docs[it.doc] || {}).pages || "?")));
      const np = { it, el: d, img, level: 0, want: 0 }, op = keep.get(k);
      if (op && Math.abs(op.it.w - it.w) < 0.5 && Math.abs(op.it.h - it.h) < 0.5) {
        if (op.level > 0 && op.img.src) { img.src = op.img.src; np.level = op.level; }
        if (op.canvas) { d.insertBefore(op.canvas, img.nextSibling); np.canvas = op.canvas; np.hiW = op.hiW; }
        np.failed = op.failed;
      }
      world.appendChild(d); pageEls.push(np);
      nodeEls.set(k, { it, el: d });
    } else {
      const d = el("div", "lnk"); Object.assign(d.style, { left: it.x + "px", top: it.y + "px", width: it.w + "px", height: it.h + "px" });
      d.dataset.path = it.path; d.dataset.k = k; d.title = it.path + "\n(bấm để mở)";
      if (origDone && src.has && !src.has(it.path)) d.classList.add("nf");
      d.appendChild(el("span", "ext " + it.ext, it.ext)); d.appendChild(el("span", "nm", it.name));
      d.addEventListener("click", () => { if (editMode) return; openPath(it.path); });
      world.appendChild(d); nodeEls.set(k, { it, el: d });
    }
  }
  const g2 = el("div"); g2.id = "insbar"; g2.className = "hidden"; world.appendChild(g2);
  buildToc(); apply();
}
function openPath(p) { const u = src.openUrl(p); if (u) window.open(u, "_blank"); else status("Chưa tìm thấy file trên Drive (đang đồng bộ?)", 4000); }
function buildToc() {
  const toc = $("#toc"); toc.innerHTML = "";
  for (const g of board.groups) {
    const box = el("div", "tg"), h = el("div", "th", g.title); h.onclick = () => focusRect(g, 0.02); box.appendChild(h);
    for (const st of board.sets.filter((t) => t.col === g.id)) {
      const r = el("div", "td" + (st.collapsed ? " off" : "")), eye = el("span", "eye", st.collapsed ? "▸" : "▾");
      eye.title = st.collapsed ? "Hiện bộ này" : "Ẩn bộ này"; eye.onclick = (ev) => { ev.stopPropagation(); toggleSet(st.id); };
      r.append(eye, document.createTextNode(" " + st.s.title + " "), el("small", null, infoText(st)));
      r.title = st.s.path || ""; r.onclick = () => { if (st.collapsed) { coll[st.id] = false; saveColl(); rebuildBoard(); } const t = board.sets.find((x) => x.id === st.id); if (t) focusRect(t, 0.03); };
      box.appendChild(r);
    }
    toc.appendChild(box);
  }
}
function saveColl() {
  if (me) { myNotes().coll = coll; queueSave(); }
  try { localStorage.setItem("pb_coll", JSON.stringify(coll)); } catch (e) {}
}
function toggleSet(id) { const s = SETS.get(id); if (!s) return; coll[id] = !isCollapsed(s); saveColl(); rebuildBoard(); }
function collapseCol(gid, v) { for (const st of board.sets) if (st.col === gid) coll[st.id] = v; saveColl(); rebuildBoard(); status(v ? "Đã ẩn các bộ trong vùng" : "Đã hiện các bộ trong vùng", 2000); }
async function revealPage(doc, page) {
  const s = SETS.get(doc); if (!s) return null;
  if (L && L.hideSets.includes(doc)) { status("Bộ này đang bị gỡ khỏi bảng (khôi phục trong chế độ Sửa bảng)", 4000); return null; }
  if (isCollapsed(s)) { coll[doc] = false; saveColl(); rebuildBoard(); }
  let pe = pageEls.find((p) => p.it.doc === doc && p.it.page === page);
  if (!pe && !s.pre) { await ensureLoaded(s); rebuildBoard(); pe = pageEls.find((p) => p.it.doc === doc && p.it.page === page); }
  return pe || null;
}

/* ----- nạp PDF mới / Excel ----- */
function ensureLoaded(s) {
  if (loadP.has(s.id)) return loadP.get(s.id);
  const p = (async () => {
    const once = async () => { if (s.kind === "xlsx") await loadSheets(s); else if (s.kind === "img") await loadImgMeta(s); else await loadPdfMeta(s); };
    try { await once(); }
    catch (e) {
      // file bị đóng giữa chừng: thử lại 1 lần, không ghi lỗi vĩnh viễn
      try { if (/destroy|cancel/i.test(e.message || "")) await once(); else throw e; }
      catch (e2) { loadErr[s.id] = e2.message || String(e2); console.warn(e2); }
    }
    scheduleRebuild();
  })();
  loadP.set(s.id, p); return p;
}
async function loadImgMeta(s) {
  const u = cache.get(s.path) || await src.blobUrl(s.path); cache.set(s.path, u);
  const im = new Image(); im.src = u; await im.decode();
  const k = 297 / Math.max(im.naturalWidth, im.naturalHeight);
  docMeta[s.id] = { n: 1, sz: [[r1(im.naturalWidth * k), r1(im.naturalHeight * k)]] };
  try { localStorage.setItem("pb_pm:" + s.path + "|" + (s.mt || ""), JSON.stringify(docMeta[s.id])); } catch (e) {}
}
async function loadPdfMeta(s) {
  // đọc số trang + khổ trang bằng bản mở riêng, lần lượt từng file: không chiếm chỗ của getPdf (đang vẽ trang / 3 ô xem)
  const run = async () => {
    const buf = await cachedBytes(s.path), pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    try { const n = Math.min(pdf.numPages, 300), sz = []; for (let i = 1; i <= n; i++) { const v = (await pdf.getPage(i)).getViewport({ scale: 1 }); sz.push([r1(v.width * 0.3528), r1(v.height * 0.3528)]); } return { n: pdf.numPages, sz }; }
    finally { pdf.destroy(); }
  };
  const r = countQ.then(run, run); countQ = r.catch(() => {});
  docMeta[s.id] = await r;
  try { localStorage.setItem("pb_pm:" + s.path + "|" + (s.mt || ""), JSON.stringify(docMeta[s.id])); } catch (e) {}
}
let xlsxLib = null;
function loadXlsxLib() {
  if (window.XLSX) return Promise.resolve();
  return xlsxLib || (xlsxLib = new Promise((res, rej) => { const sc = document.createElement("script"); sc.src = "lib/xlsx.full.min.js?v=1"; sc.onload = res; sc.onerror = () => rej(new Error("không tải được thư viện Excel")); document.head.appendChild(sc); }));
}
function sheetRender(ws, name) {
  const ref = ws["!ref"]; if (!ref) return null;
  const r = XLSX.utils.decode_range(ref);
  // vùng dữ liệu thật: nhiều file (VBA, mẫu) có !ref kéo tới hàng chục nghìn dòng trống chỉ vì định dạng ô
  let lr = -1, lc = -1;
  for (const k in ws) { if (k[0] === "!") continue; const c = ws[k]; if (!c || c.v === undefined || c.v === null || c.v === "") continue; const a = XLSX.utils.decode_cell(k); if (a.r > lr) lr = a.r; if (a.c > lc) lc = a.c; }
  for (const m of ws["!merges"] || []) { if (m.s.r <= lr && m.e.r > lr) lr = m.e.r; if (m.s.c <= lc && m.e.c > lc) lc = m.e.c; }
  if (lr < r.s.r || lc < r.s.c) return null; // sheet trống
  r.e.r = Math.min(r.e.r, lr); r.e.c = Math.min(r.e.c, lc);
  const C = Math.min(r.e.c, r.s.c + 39);
  // bỏ các dòng trống trong vùng hiển thị (sheet tiến độ/Gantt có rất nhiều dòng trống ở các cột đầu); bảng chỉ xem trước 80 dòng có dữ liệu
  const inMerge = new Set(); for (const m of ws["!merges"] || []) if (m.e.r > m.s.r) for (let y = m.s.r; y <= m.e.r; y++) inMerge.add(y);
  const keep = new Set(); let R = r.s.r, nData = 0;
  for (let y = r.s.r; y <= r.e.r; y++) {
    let has = inMerge.has(y);
    if (!has) for (let x = r.s.c; x <= C; x++) { const c = ws[XLSX.utils.encode_cell({ r: y, c: x })]; if (c && c.v !== undefined && c.v !== null && c.v !== "") { has = true; break; } }
    if (has) { nData++; if (keep.size < 80) { keep.add(y); R = y; } }
  }
  if (!keep.size) return null;
  ws["!ref"] = XLSX.utils.encode_range({ s: r.s, e: { r: R, c: C } });
  let html = XLSX.utils.sheet_to_html(ws, { header: "", footer: "" });
  { let y = r.s.r - 1; html = html.replace(/<tr[\s\S]*?<\/tr>/g, (m) => (keep.has(++y) ? m : "")); }
  const text = XLSX.utils.sheet_to_csv(ws, { FS: " ", blankrows: false });
  ws["!ref"] = ref;
  const cols = ws["!cols"] || []; let cg = "<colgroup>", tw = 0;
  for (let c = r.s.c; c <= C; c++) { const o = cols[c] || {}; let w = o.hidden ? 2 : (o.wpx || (o.wch ? Math.round(o.wch * 7 + 5) : (o.width ? Math.round(o.width * 7) : 64))); w = Math.max(2, Math.min(w, 600)); cg += `<col style="width:${w}px">`; tw += w; }
  const more = (nData > keep.size ? ` · xem trước ${keep.size}/${nData} dòng – mở File gốc để xem đủ` : "") + (r.e.c > C ? ` · ${C - r.s.c + 1}/${r.e.c - r.s.c + 1} cột` : "");
  html = html.replace(/ id="sjs-[^"]*"/g, "").replace(/ data-v="[^"]*"/g, "").replace(/^[\s\S]*?<table[^>]*>/, `<table class="xt" style="width:${tw}px"><caption>${esc(name)}<small>${more}</small></caption>${cg}</colgroup>`);
  return { html, text };
}
async function loadSheets(s) {
  await loadXlsxLib();
  const buf = await cachedBytes(s.path);
  const wb = XLSX.read(new Uint8Array(buf), { type: "array", cellStyles: true });
  let m = $("#xm"); if (!m) { m = el("div"); m.id = "xm"; document.body.appendChild(m); }
  const out = [];
  wb.SheetNames.forEach((name, i) => {
    const info = wb.Workbook && wb.Workbook.Sheets && wb.Workbook.Sheets[i]; if (info && info.Hidden) return;
    const r = sheetRender(wb.Sheets[name], name); if (!r) return;
    m.innerHTML = r.html; const t = m.firstChild;
    out.push({ name, html: r.html, pw: Math.ceil(t.offsetWidth), ph: Math.ceil(t.offsetHeight), text: r.text });
  });
  m.innerHTML = "";
  sheetCache[s.id] = { sheets: out };
  addIndex(out.map((sh, i) => { const text = (s.title + " · " + sh.name + "\n" + sh.text).normalize("NFC"); return { doc: s.id, page: i + 1, text, n: normC(text) }; }));
}
function addIndex(arr) { if (index) index.push(...arr); else pendingIdx.push(...arr); }
function buildSheetEl(p) {
  const it = p.it, w = el("div", "xw"); w.style.width = it.sh.pw + "px"; w.style.transform = `scale(${it.k})`; w.innerHTML = it.sh.html;
  p.el.insertBefore(w, p.el.firstChild); p.built = true;
}

/* ----- thumbnail trang PDF mới (pdf.js) ----- */
// hàng đợi vẽ lần lượt từng trang; urgent = trang đang xem trong 3 ô (vẽ trước, mới nhất trước).
// Trang của bảng gốc đã ra khỏi màn hình lúc tới lượt thì bỏ qua (sẽ xếp lại khi kéo tới) – đỡ vẽ cả trăm trang lúc mở app.
const renderCache = new Map(), rq = []; let rBusy = false;
function queueRender(p, urgent, alive) {
  const k = keyOf(p.it);
  if (renderCache.has(k)) { p.img.src = renderCache.get(k); p.level = 1; return Promise.resolve(); }
  if (p.rjob) { if (urgent) { p.rjob.urgent = true; p.rjob.alive = alive; } return p.rjob.promise; }
  const job = { p, k, urgent: !!urgent, alive }; job.promise = new Promise((r) => (job.res = r));
  p.rjob = job; p.rendering = true; rq.push(job); pumpRender(); return job.promise;
}
const onBoardScreen = (it) => { const w = $("#wv"); if (w && !w.classList.contains("hidden")) return false; /* bảng gốc đang bị 3 ô che */ const m = 300, sx = it.x * view.s + view.x, sy = it.y * view.s + view.y; return sx + it.w * view.s > -m && sx < vp.clientWidth + m && sy + it.h * view.s > -m && sy < vp.clientHeight + m; };
async function pumpRender() {
  if (rBusy) return; rBusy = true;
  while (rq.length) {
    let i = -1; for (let j = rq.length - 1; j >= 0; j--) if (rq[j].urgent) { i = j; break; }
    const job = rq.splice(i < 0 ? 0 : i, 1)[0], p = job.p;
    if ((job.urgent && (!job.alive || job.alive())) || (p.el.isConnected && onBoardScreen(p.it))) {
      try {
        const pdf = await getPdf(p.it.doc), page = await pdf.getPage(p.it.page), v0 = page.getViewport({ scale: 1 }), v = page.getViewport({ scale: 520 / v0.width });
        const cv = document.createElement("canvas"); cv.width = Math.floor(v.width); cv.height = Math.floor(v.height);
        const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
        // trang quá nặng (vẽ > 10 s) thì bỏ, để không chặn các trang khác và 3 ô xem (pdf.js chỉ có 1 luồng vẽ)
        const task = page.render({ canvasContext: ctx, viewport: v }), to = setTimeout(() => task.cancel(), 10000);
        try { await task.promise; } finally { clearTimeout(to); }
        const blob = await new Promise((r) => cv.toBlob(r, "image/jpeg", 0.82)), u = URL.createObjectURL(blob);
        renderCache.set(job.k, u); if (p.el.isConnected) { p.img.src = u; p.level = 1; }
      } catch (e) { console.warn("render", e); p.failed = true; if (/cancel/i.test(e.message || e.name || "")) { p.el.classList.add("heavy"); p.el.title = "Trang quá nặng để vẽ ảnh nhỏ – bấm đúp / ⤢ để xem bản đầy đủ"; } }
    }
    p.rendering = false; p.rjob = null; job.res();
  }
  rBusy = false;
}

/* ----- bố cục của ai ----- */
function renderAnnotations() { renderNotes(); renderPins(); renderMarks(); renderShapes(); renderWbsMarks(); }
function curL() { if (layoutOwner === "base") return null; const d = notes[layoutOwner]; return d && d.layout && d.layout.v === 2 ? normL(d.layout) : null; }
function setLayoutOwner(o) {
  if (editMode && !(me && o === me.email)) setEditMode(false);
  layoutOwner = o; L = curL(); if (me && o === me.email && !L) { myNotes().layout = L = normL(null); }
  try { localStorage.setItem("pb_layout", o === "base" ? "base" : (me && o === me.email ? "me" : o)); } catch (e) {}
  rebuildBoard(); renderLayoutSel();
  status(o === "base" ? "Đang xem bố cục mặc định" : "Đang xem bố cục của " + (me && o === me.email ? "bạn" : (notes[o].author || o)), 2500);
}
function renderLayoutSel() {
  const s = $("#layoutSel"); s.innerHTML = "";
  const add = (v, t) => { const o = el("option", null, t); o.value = v; s.appendChild(o); };
  add("base", "Bố cục mặc định");
  if (me) add(me.email, "Bố cục của tôi");
  for (const [owner, d] of Object.entries(notes)) if (hasLayout(d) && !(me && owner === me.email)) add(owner, "Bố cục: " + (d.author || owner));
  s.value = layoutOwner; if (s.value !== layoutOwner) s.value = "base";
  s.classList.toggle("hidden", !board);
}
function initLayoutAfterNotes() {
  let want = "base"; try { want = localStorage.getItem("pb_layout") || ""; } catch (e) {}
  const mineHas = me && hasLayout(notes[me.email]);
  if (want === "base") layoutOwner = "base";
  else if (want && want !== "me" && notes[want] && hasLayout(notes[want])) layoutOwner = want;
  else layoutOwner = mineHas ? me.email : "base";
  L = curL();
  if (me && notes[me.email] && notes[me.email].coll) coll = notes[me.email].coll;
  rebuildBoard(); renderLayoutSel(); histReset();
}
$("#layoutSel").onchange = (e) => setLayoutOwner(e.target.value);

/* ----- hoàn tác (bố cục + hình vẽ của tôi) ----- */
let hist = [], hpos = 0;
function snap0() { const m = me ? myNotes() : {}; return JSON.stringify({ L: m.layout && m.layout.v === 2 ? m.layout : null, S: m.shapes || [] }); }
function histReset() { hist = [snap0()]; hpos = 0; renderEditBar(); }
function commit() {
  hist = hist.slice(0, hpos + 1); hist.push(snap0()); hpos = hist.length - 1;
  if (hist.length > 100) { hist.shift(); hpos--; }
  queueSave(); renderEditBar(); renderLayoutSel();
}
function restoreHist() {
  const o = JSON.parse(hist[hpos]), m = myNotes();
  m.shapes = o.S;
  if (me && layoutOwner === me.email) m.layout = L = normL(o.L); else m.layout = o.L;
  selShape = null; rebuildBoard(); queueSave(); renderEditBar();
}
function undo() { if (hpos > 0) { hpos--; restoreHist(); } }
function redo() { if (hpos < hist.length - 1) { hpos++; restoreHist(); } }
function renderEditBar() { $("#eUndo").disabled = hpos <= 0; $("#eRedo").disabled = hpos >= hist.length - 1; }

/* ----- chế độ sửa bảng ----- */
function setEditMode(on) {
  if (on) {
    if (!me) return status("Cần đăng nhập Google để sửa bố cục", 3000);
    if (layoutOwner !== me.email) { myNotes().layout = L = normL(L ? clone(L) : null); layoutOwner = me.email; renderLayoutSel(); histReset(); }
    setTool("select");
  }
  editMode = on; document.body.classList.toggle("editing", on);
  $("#editbar").classList.toggle("hidden", !on); $("#btnEdit").classList.toggle("on", on);
  rebuildBoard(); renderEditBar(); renderSelBar();
  status(on ? "Kéo trang · kéo tiêu đề bộ để đổi chỗ · ✥ đổi thứ tự vùng · quét khung chọn nhiều · Delete gỡ · Ctrl+Z" : "Đã thoát chế độ sửa", on ? 7000 : 2000);
}
$("#btnEdit").onclick = () => setEditMode(!editMode);
$("#eDone").onclick = () => setEditMode(false);
$("#eUndo").onclick = undo; $("#eRedo").onclick = redo;
$("#eAdd").onclick = () => openRestore();
$("#eGroup").onclick = () => { L.extra.push({ id: "Z" + Date.now().toString(36), title: "Vùng mới" }); commit(); rebuildBoard(); status("Đã thêm vùng mới ở cuối bảng – kéo tiêu đề bộ hồ sơ vào đó", 4000); };
$("#eReset").onclick = () => { if (!confirm("Đưa bảng về bố cục mặc định 4 vùng? (Ctrl+Z để hoàn tác)")) return; myNotes().layout = L = normL(null); commit(); rebuildBoard(); };
function renameCol(id) { const g = board.groups.find((x) => x.id === id); const v = prompt("Tên vùng:", g.title); if (v == null || !v.trim()) return; L.cols[id] = Object.assign(L.cols[id] || {}, { title: v.trim() }); commit(); rebuildBoard(); }
function deleteCol(id) {
  const g = board.groups.find((x) => x.id === id); if (!confirm("Xoá vùng “" + g.title + "”? Các bộ hồ sơ bên trong trở về vùng mặc định của chúng.")) return;
  L.extra = L.extra.filter((c) => c.id !== id); delete L.cols[id]; L.colOrder = L.colOrder.filter((c) => c !== id);
  for (const [k, v] of Object.entries(L.sets)) if (v.col === id) delete L.sets[k];
  commit(); rebuildBoard();
}
function removeSet(id) { const s = SETS.get(id); if (!confirm("Gỡ bộ “" + s.title + "” khỏi bảng?\n(File gốc không bị xoá; khôi phục bằng nút ↺ Khôi phục.)")) return; L.hideSets.push(id); commit(); rebuildBoard(); }

/* ----- chọn trang ----- */
let lastClick = { k: "", t: 0 };
function registerClick(k) { const now = performance.now(), dbl = lastClick.k === k && now - lastClick.t < 400; lastClick = dbl ? { k: "", t: 0 } : { k, t: now }; return dbl; }
function boardClick(e) {
  const t = document.elementFromPoint(e.clientX, e.clientY), n = t && t.closest && t.closest(".pg");
  const multi = e.shiftKey || e.ctrlKey || e.metaKey;
  if (!n) { if (!multi && sel.size) { sel.clear(); applySelection(); } return; }
  const k = n.dataset.k;
  if (registerClick(k)) { const nd = nodeEls.get(k); if (nd) focusRect(nd.it, 0.04); return; }
  if (multi) { if (sel.has(k)) sel.delete(k); else sel.add(k); } else { sel.clear(); sel.add(k); }
  applySelection();
}
function paintSel() { for (const [k, n] of nodeEls) n.el.classList.toggle("sel", sel.has(k)); }
function applySelection() { for (const k of [...sel]) if (!nodeEls.has(k)) sel.delete(k); paintSel(); renderSelBar(); }
const selNodes = () => [...sel].map((k) => nodeEls.get(k)).filter(Boolean);
const boxOf = (n) => ({ x: n.it.x, y: n.it.y, w: n.it.w, h: n.it.h });
function moveNode(n, x, y) { n.it.x = r1(x); n.it.y = r1(y); n.el.style.left = n.it.x + "px"; n.el.style.top = n.it.y + "px"; }
function recordMoves(ns) { for (const n of ns) L.o[keyOf(n.it)] = { x: r1(n.it.x - n.it.ox), y: r1(n.it.y - n.it.oy) }; }
function renderSelBar() {
  const bar = $("#selbar"); bar.innerHTML = "";
  // đang phóng ra bố cục gốc từ ô N (nút ⤢): 📌 lưu khung đang thấy vào ô N, Esc về 3 ô
  const fromN = wvAway && wvFrom && wvCtx && wvFrom.id === wvCtx.id && canWrite && !!me;
  const pinBtn = (doc, page) => { const b = el("button", "pri", "📌 Lưu khung này vào ô " + slotNo(wvFrom.slot)); b.title = "Zoom / kéo tới đúng vùng cần xem rồi bấm: ô " + slotNo(wvFrom.slot) + " sẽ luôn mở đúng khung này (Esc: về 3 ô không lưu)"; b.onclick = () => saveBoardFrame(doc, page); bar.appendChild(b); };
  if (!sel.size && !fromN) { bar.classList.add("hidden"); return; }
  bar.classList.remove("hidden");
  if (!sel.size) { // chưa chọn trang: lưu khung của trang đang mở từ ô
    bar.appendChild(el("b", null, "Ô " + slotNo(wvFrom.slot)));
    pinBtn();
    bar.appendChild(el("small", "selhint", "Chọn trang khác rồi bấm 📌 để đổi trang · Esc: về 3 ô"));
    return;
  }
  const keys = [...sel], pk = keys.filter(isPageKey);
  bar.appendChild(el("b", null, pk.length === keys.length ? keys.length + " trang" : keys.length + " mục"));
  const btn = (txt, title, fn, cls) => { const b = el("button", cls || null, txt); b.title = title; b.onclick = fn; bar.appendChild(b); return b; };
  if (pk.length === 1) {
    btn("🔍", "Phóng to trang này", () => { const n = nodeEls.get(pk[0]); if (n) focusRect(n.it, 0.04); });
    btn("📂 File gốc", "Mở file gốc trên Drive", () => { const d = board.docs[pk[0].split("#")[0]]; if (d) openPath(d.path); });
  }
  if (pk.length) {
    const sw = el("span", "sw");
    for (const [c, [hex, lab]] of Object.entries(MK)) { const i = el("i"); i.style.background = hex; i.title = "Đánh dấu: " + lab; i.onclick = () => setMark(pk, c); sw.appendChild(i); }
    const clr = el("i", "clr", "∅"); clr.title = "Bỏ đánh dấu"; clr.onclick = () => setMark(pk, ""); sw.appendChild(clr);
    bar.appendChild(sw);
    btn(wbsCur ? "＋ vào hạng mục đang mở" : "＋ WBS", wbsCur ? "Gắn các trang đã chọn thẳng vào hạng mục WBS đang mở" : "Gắn các trang đã chọn vào một hạng mục WBS", () => wbsPick(pk));
    if (wbsCur) btn("…khác", "Gắn vào một hạng mục WBS khác", () => wbsPickOther(pk));
    if (wbsCur && pk.length === 1 && me) {
      const [d0, p0] = pk[0].split("#");
      // đang phóng ra bố cục gốc từ ô N (nút ⤢): ★ đưa trang này (khung đang thấy) vào đúng ô N
      if (fromN) pinBtn(d0, +p0); // lưu trang đã chọn (đúng khung đang thấy) vào ô N
      else btn("★ Bản vẽ minh họa cho hạng mục đang mở", "Đặt trang này làm bản vẽ minh họa của hạng mục WBS đang mở", () => setMain(wbsCur, d0, +p0), "pri");
    }
  }
  if (editMode) {
    bar.appendChild(el("span", "sep"));
    btn("⇤", "Căn trái", () => alignSel("l")); btn("⤒", "Căn trên", () => alignSel("t"));
    btn("↔", "Dàn đều ngang", () => alignSel("h")); btn("↕", "Dàn đều dọc", () => alignSel("v"));
    btn("▦", "Xếp lưới…", gridSel);
    btn("↺", "Trả về vị trí tự động trong bộ", () => { for (const k of keys) delete L.o[k]; commit(); rebuildBoard(); });
    btn("🗑", "Gỡ khỏi bảng (Delete) – file gốc không bị xoá", deleteSelection, "danger");
  }
  btn("✕", "Bỏ chọn (Esc)", () => { sel.clear(); applySelection(); });
}

/* ----- đánh dấu màu ----- */
function markOf(k) { let r = null; for (const [owner, d] of Object.entries(notes)) { const c = d.marks && d.marks[k]; if (c) { if (me && owner === me.email) return c; r = r || c; } } return r; }
function setMark(keys, c) {
  if (!me) return status("Cần đăng nhập để đánh dấu", 3000);
  const m = (myNotes().marks = myNotes().marks || {});
  for (const k of keys) { if (c) m[k] = c; else delete m[k]; }
  queueSave(); renderMarks(); status(c ? "Đã đánh dấu " + keys.length + " trang: " + MK[c][1] : "Đã bỏ đánh dấu", 2000);
}
function renderMarks() {
  for (const [k, n] of nodeEls) {
    if (!isPageKey(k)) continue;
    const c = markOf(k);
    if (c && MK[c]) { n.el.dataset.mark = c; n.el.style.setProperty("--mk", MK[c][0]); } else { delete n.el.dataset.mark; n.el.style.removeProperty("--mk"); }
  }
}

/* ----- ghim ----- */
let pinEls = [];
function renderPins() {
  world.querySelectorAll(".pin").forEach((e) => e.remove()); pinEls = [];
  for (const [owner, d] of Object.entries(notes)) {
    const mine = !!me && owner === me.email;
    for (const pn of d.pins || []) {
      if (!nodeEls.has(pn.k)) continue;
      const box = el("div", "pin" + (mine ? " mine" : "")); box.dataset.id = pn.id;
      box.appendChild(el("div", "pd", "📍"));
      const pb = el("div", "pb"), t = el("div", "txt"); t.textContent = pn.text || ""; t.contentEditable = mine ? "true" : "false";
      t.addEventListener("input", () => { pn.text = t.innerText; pn.t = new Date().toISOString(); queueSave(); });
      pb.appendChild(t); pb.appendChild(el("div", "au", (d.author || owner) + " · " + (pn.t || "").slice(0, 10)));
      if (mine) { const del = el("button", "del", "✕"); del.title = "Xoá ghim"; del.onclick = () => { if (!confirm("Xoá ghim này?")) return; d.pins = d.pins.filter((x) => x !== pn); renderPins(); queueSave(); }; pb.appendChild(del); }
      box.appendChild(pb); box.firstChild.onclick = () => box.classList.toggle("open");
      world.appendChild(box); pinEls.push({ el: box, pn });
    }
  }
  placePins();
}
function placePins() { for (const { el: e, pn } of pinEls) { const n = nodeEls.get(pn.k); if (!n) continue; e.style.left = (n.it.x + pn.fx * n.it.w) + "px"; e.style.top = (n.it.y + pn.fy * n.it.h) + "px"; } }
function addPinAt(e) {
  if (!me) return status("Cần đăng nhập để ghim", 3000);
  const pg = e.target.closest && e.target.closest(".pg"); if (!pg) return status("Bấm vào một trang để ghim", 2500);
  const n = nodeEls.get(pg.dataset.k), p = toWorld(e);
  const pn = { id: Date.now().toString(36), k: pg.dataset.k, fx: Math.round((p.x - n.it.x) / n.it.w * 1000) / 1000, fy: Math.round((p.y - n.it.y) / n.it.h * 1000) / 1000, text: "", t: new Date().toISOString() };
  (myNotes().pins = myNotes().pins || []).push(pn); renderPins(); setTool("select");
  const pe = pinEls.find((x) => x.pn === pn); if (pe) { pe.el.classList.add("open"); const t = pe.el.querySelector(".txt"); setTimeout(() => t.focus(), 0); }
  queueSave();
}

/* ----- hình vẽ: đám mây, chữ nhật, mũi tên, chữ, highlight ----- */
const DRAW = { cloud: 1, rect: 1, arrow: 1, text: 1, hl: 1, crop: 1 };
const COLORS = ["#dc2626", "#f97316", "#facc15", "#16a34a", "#2563eb", "#9333ea", "#111827"];
let curColor = localStorage.getItem("pb_color") || COLORS[0], selShape = null, drawTmp = null;
(function initColors() {
  const box = $("#colors");
  for (const c of COLORS) { const i = el("i"); i.style.background = c; i.dataset.c = c; i.title = "Màu nét"; i.onclick = () => pickColor(c); box.appendChild(i); }
  paintColors();
})();
function paintColors() { document.querySelectorAll("#colors i").forEach((i) => i.classList.toggle("on", i.dataset.c === curColor)); }
function pickColor(c) {
  curColor = c; try { localStorage.setItem("pb_color", c); } catch (e) {} paintColors();
  const s = selShape && myShapes().find((x) => x.id === selShape); if (s) { s.c = c; commit(); renderShapes(); }
}
function myShapes() { const m = myNotes(); return (m.shapes = m.shapes || []); }
function allShapes() { const o = []; for (const [owner, d] of Object.entries(notes)) for (const sh of d.shapes || []) o.push({ sh, owner, d, mine: !!me && owner === me.email }); return o; }
function geo(sh) {
  const n = sh.k ? nodeEls.get(sh.k) : null; if (sh.k && !n) return null;
  const tr = (x, y) => n ? [n.it.x + x * n.it.w, n.it.y + y * n.it.h] : [x, y];
  const [x0, y0] = tr(sh.p[0], sh.p[1]); if (sh.t === "text") return { x0, y0 };
  const [x1, y1] = tr(sh.p[2], sh.p[3]); return { x0, y0, x1, y1 };
}
function cloudPath(x0, y0, x1, y1, r) {
  const Lx = Math.min(x0, x1), T = Math.min(y0, y1), R = Math.max(x0, x1), Bt = Math.max(y0, y1), pts = [];
  const edge = (ax, ay, bx, by) => { const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / (2 * r))); for (let i = 1; i <= n; i++) pts.push([ax + (bx - ax) * i / n, ay + (by - ay) * i / n]); };
  edge(Lx, T, R, T); edge(R, T, R, Bt); edge(R, Bt, Lx, Bt); edge(Lx, Bt, Lx, T);
  let d = `M${r1(Lx)},${r1(T)}`, px = Lx, py = T;
  for (const [x, y] of pts) { const c = r1(Math.hypot(x - px, y - py) / 2 * 1.15); d += ` A${c},${c} 0 0 1 ${r1(x)},${r1(y)}`; px = x; py = y; }
  return d + "Z";
}
function shapeSvg(sh, g, sid, cls) {
  if (sh.t === "crop") { const x = Math.min(g.x0, g.x1), y = Math.min(g.y0, g.y1), w0 = Math.abs(g.x1 - g.x0), h0 = Math.abs(g.y1 - g.y0), s = 2.5 / (sh.w ? 2.5 / sh.w : 1); return `<g class="tmp"><path d="M${x},${y}h${w0}v${h0}h${-w0}Z" fill="#2563eb" fill-opacity=".14" stroke="#1d4ed8" stroke-width="${sh.w * 1.2}" stroke-dasharray="${sh.w * 4} ${sh.w * 3}"/></g>`; }
  const c = /^#[0-9a-f]{3,8}$/i.test(sh.c) ? sh.c : "#dc2626", w = sh.w || 3;
  const Lx = Math.min(g.x0, g.x1), T = Math.min(g.y0, g.y1), W = Math.abs(g.x1 - g.x0), H = Math.abs(g.y1 - g.y0);
  let d;
  if (sh.t === "rect" || sh.t === "hl") d = `M${Lx},${T}h${W}v${H}h${-W}Z`;
  else if (sh.t === "cloud") d = cloudPath(g.x0, g.y0, g.x1, g.y1, Math.max(w * 5, Math.min(W, H) / 10, 4));
  else { const a = Math.atan2(g.y1 - g.y0, g.x1 - g.x0), hl = Math.max(w * 5, 10); const h1 = [g.x1 - hl * Math.cos(a - 0.45), g.y1 - hl * Math.sin(a - 0.45)], h2 = [g.x1 - hl * Math.cos(a + 0.45), g.y1 - hl * Math.sin(a + 0.45)]; d = `M${g.x0},${g.y0}L${g.x1},${g.y1}M${h1}L${g.x1},${g.y1}L${h2}`; }
  const vis = sh.t === "hl" ? `<path d="${d}" fill="${c}" fill-opacity=".33" stroke="none"/>` : `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const hit = sid ? `<path class="hit" data-sid="${sid}" d="${d}" fill="${sh.t === "hl" ? "transparent" : "none"}" stroke="transparent" stroke-width="${w * 4 + 6}"/>` : "";
  const box = cls === "on" ? `<rect class="sbox" x="${Lx - w * 2}" y="${T - w * 2}" width="${W + w * 4}" height="${H + w * 4}"/>` : "";
  return `<g class="${cls || ""}">${vis}${hit}${box}</g>`;
}
function renderShapes() {
  world.querySelectorAll(".shp,.tx").forEach((e) => e.remove());
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("class", "shp"); svg.setAttribute("width", "1"); svg.setAttribute("height", "1"); world.appendChild(svg);
  for (const { sh, owner, d, mine } of allShapes()) {
    if (sh.t !== "text") continue;
    const box = el("div", "tx" + (mine ? " mine" : "")); box.dataset.sid = sh.id; box.style.color = sh.c; box.style.transform = `scale(${sh.fs || 1})`;
    if (mine) { const hd = el("span", "txh", "⠿"); hd.title = "Kéo để di chuyển chữ"; box.appendChild(hd); }
    const t = el("div", "tt"); t.textContent = sh.text || ""; t.contentEditable = mine ? "true" : "false"; t.title = (d.author || owner);
    if (mine) {
      t.addEventListener("input", () => { sh.text = t.innerText; queueSave(); });
      t.addEventListener("blur", () => { if (!sh.text || !sh.text.trim()) { const a = myShapes(); a.splice(a.indexOf(sh), 1); renderShapes(); } commit(); });
    }
    box.appendChild(t); world.appendChild(box);
  }
  placeShapes();
}
let psRaf = 0;
function placeShapesSoon() { if (!psRaf) psRaf = requestAnimationFrame(() => { psRaf = 0; placeShapes(); }); }
function placeShapes() {
  const svg = world.querySelector(".shp"); if (!svg) return;
  let h = "";
  for (const { sh, mine } of allShapes()) {
    const g = geo(sh);
    if (sh.t === "text") { const e = world.querySelector(`.tx[data-sid="${sh.id}"]`); if (e) { e.style.display = g ? "" : "none"; if (g) { e.style.left = g.x0 + "px"; e.style.top = g.y0 + "px"; e.classList.toggle("on", selShape === sh.id); } } continue; }
    if (g) h += shapeSvg(sh, g, mine ? sh.id : "", selShape === sh.id ? "on" : "");
  }
  if (drawTmp) h += shapeSvg(drawTmp, drawTmp.g, "", "tmp");
  svg.innerHTML = h;
}
function relTo(n, x, y) { return n ? [Math.round((x - n.it.x) / n.it.w * 10000) / 10000, Math.round((y - n.it.y) / n.it.h * 10000) / 10000] : [r1(x), r1(y)]; }
function startDraw(e) {
  if (!me) { status("Cần đăng nhập để vẽ ghi chú", 3000); return false; }
  const p = toWorld(e), pg = e.target.closest && e.target.closest(".pg"), n = pg ? nodeEls.get(pg.dataset.k) : null;
  if (tool === "crop" && !n) { status("Kéo chuột bên trong một trang để cắt", 2500); return false; }
  if (tool === "text") {
    const sh = { id: Date.now().toString(36), t: "text", c: curColor, k: n ? pg.dataset.k : "", p: relTo(n, p.x, p.y), fs: Math.round(1 / view.s * 1000) / 1000, text: "", by: me.email, at: new Date().toISOString().slice(0, 10) };
    myShapes().push(sh); renderShapes();
    setTimeout(() => { const t = world.querySelector(`.tx[data-sid="${sh.id}"] .tt`); if (t) t.focus(); }, 0);
    return false;
  }
  eDrag = { type: "draw", pid: e.pointerId, t: tool, n, k: n ? pg.dataset.k : "", x0: p.x, y0: p.y, sx: e.clientX, sy: e.clientY, moved: false };
  vp.setPointerCapture(e.pointerId); return true;
}
function shapePointerDown(e) {
  const hEl = e.target.closest && e.target.closest("[data-sid]");
  const was = selShape;
  if (!hEl) { if (selShape) { selShape = null; placeShapes(); } return false; }
  const sh = myShapes().find((x) => x.id === hEl.dataset.sid); if (!sh) return false;
  selShape = sh.id; if (was !== sh.id) placeShapes();
  eDrag = { type: "shape", pid: e.pointerId, sh, p0: sh.p.slice(), n: sh.k ? nodeEls.get(sh.k) : null, sx: e.clientX, sy: e.clientY, moved: false };
  vp.setPointerCapture(e.pointerId); e.preventDefault(); return true;
}
function deleteShape() { const a = myShapes(), i = a.findIndex((x) => x.id === selShape); if (i < 0) return; a.splice(i, 1); selShape = null; commit(); renderShapes(); status("Đã xoá hình (Ctrl+Z để hoàn tác)", 2000); }

/* ----- tia gióng (snap) ----- */
function snapPrep(skip) {
  const W = vp.clientWidth, H = vp.clientHeight, xs = [], ys = [];
  const vis = (b) => b.x * view.s + view.x < W + 200 && (b.x + b.w) * view.s + view.x > -200 && b.y * view.s + view.y < H + 200 && (b.y + b.h) * view.s + view.y > -200;
  for (const [k, n] of nodeEls) { if (skip.has(k)) continue; const b = boxOf(n); if (!vis(b)) continue; xs.push(b.x, b.x + b.w / 2, b.x + b.w); ys.push(b.y, b.y + b.h / 2, b.y + b.h); }
  for (const st of board.sets) if (!st.collapsed) { xs.push(st.cx); ys.push(st.cy); }
  return { xs, ys };
}
function snapBox(b, S) {
  const th = 7 / view.s; let bx = null, by = null;
  for (const v of [b.x, b.x + b.w / 2, b.x + b.w]) for (const c of S.xs) { const d = c - v; if (Math.abs(d) < th && (!bx || Math.abs(d) < Math.abs(bx.d))) bx = { d, c }; }
  for (const v of [b.y, b.y + b.h / 2, b.y + b.h]) for (const c of S.ys) { const d = c - v; if (Math.abs(d) < th && (!by || Math.abs(d) < Math.abs(by.d))) by = { d, c }; }
  showGuides(bx && bx.c, by && by.c);
  return { dx: bx ? bx.d : 0, dy: by ? by.d : 0 };
}
function showGuides(gx, gy) {
  const G = $("#guides"); G.innerHTML = "";
  if (gx != null) { const l = el("div", "gv"); l.style.left = (gx * view.s + view.x) + "px"; G.appendChild(l); }
  if (gy != null) { const l = el("div", "gh2"); l.style.top = (gy * view.s + view.y) + "px"; G.appendChild(l); }
}
const unionBox = (bs) => { const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y)), x1 = Math.max(...bs.map((b) => b.x + b.w)), y1 = Math.max(...bs.map((b) => b.y + b.h)); return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; };

/* ----- kéo thả ----- */
let eDrag = null;
function editPointerDown(e) {
  const t = e.target, grp = t.closest(".grp");
  if (t.closest(".gm")) { const g = board.groups.find((x) => x.id === grp.dataset.gid); eDrag = { type: "col", pid: e.pointerId, sx: e.clientX, sy: e.clientY, g, el: grp, moved: false }; vp.setPointerCapture(e.pointerId); return true; }
  if (t.closest(".gw")) { const g = board.groups.find((x) => x.id === grp.dataset.gid); eDrag = { type: "colw", pid: e.pointerId, sx: e.clientX, sy: e.clientY, g, el: grp, moved: false }; vp.setPointerCapture(e.pointerId); return true; }
  const sh = t.closest(".sh");
  if (sh) { const se = sh.parentNode, st = board.sets.find((x) => x.id === se.dataset.sid); eDrag = { type: "set", pid: e.pointerId, sx: e.clientX, sy: e.clientY, st, el: se, moved: false }; vp.setPointerCapture(e.pointerId); return true; }
  const nd = t.closest(".pg,.lnk");
  if (nd) {
    const k = nd.dataset.k, multi = e.shiftKey || e.ctrlKey || e.metaKey; let collapse = null;
    if (!sel.has(k)) { if (!multi) sel.clear(); sel.add(k); paintSel(); renderSelBar(); } else collapse = multi ? "toggle" : "single";
    const items = selNodes().map((n) => ({ n, ox: n.it.x, oy: n.it.y }));
    eDrag = { type: "move", pid: e.pointerId, sx: e.clientX, sy: e.clientY, k, collapse, moved: false, items, b0: unionBox(items.map((o) => boxOf(o.n))), S: snapPrep(new Set(sel)) };
    vp.setPointerCapture(e.pointerId); return true;
  }
  const multi = e.shiftKey || e.ctrlKey || e.metaKey;
  eDrag = { type: "marq", pid: e.pointerId, sx: e.clientX, sy: e.clientY, base: multi ? new Set(sel) : new Set(), moved: false };
  if (!multi && sel.size) { sel.clear(); paintSel(); renderSelBar(); }
  vp.setPointerCapture(e.pointerId); return true;
}
function eDragMove(e) {
  const d = eDrag; let dx = (e.clientX - d.sx) / view.s, dy = (e.clientY - d.sy) / view.s;
  if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return;
  d.moved = true;
  if (d.type === "move") {
    const sn = snapBox({ x: d.b0.x + dx, y: d.b0.y + dy, w: d.b0.w, h: d.b0.h }, d.S); dx += sn.dx; dy += sn.dy;
    for (const o of d.items) moveNode(o.n, o.ox + dx, o.oy + dy); placePins(); placeShapesSoon();
  } else if (d.type === "shape") {
    if (!d.S) d.S = snapPrep(new Set());
    const g0 = geo(Object.assign({}, d.sh, { p: d.p0 })); if (!g0) return;
    const bb = d.sh.t === "text" ? { x: g0.x0, y: g0.y0, w: 0, h: 0 } : { x: Math.min(g0.x0, g0.x1), y: Math.min(g0.y0, g0.y1), w: Math.abs(g0.x1 - g0.x0), h: Math.abs(g0.y1 - g0.y0) };
    const sn = snapBox({ x: bb.x + dx, y: bb.y + dy, w: bb.w, h: bb.h }, d.S); dx += sn.dx; dy += sn.dy;
    const fx = d.n ? dx / d.n.it.w : dx, fy = d.n ? dy / d.n.it.h : dy;
    d.sh.p = d.p0.map((v, i) => Math.round((v + (i % 2 ? fy : fx)) * 10000) / 10000); placeShapes();
  } else if (d.type === "draw") {
    const p = toWorld(e); d.x1 = p.x; d.y1 = p.y;
    drawTmp = { t: d.t, c: curColor, w: 2.5 / view.s, g: { x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 } }; placeShapes();
  } else if (d.type === "set") {
    d.el.style.transform = `translate(${dx}px,${dy}px)`; d.el.classList.add("drag");
    const p = toWorld(e), gs = board.groups;
    const col = gs.find((g) => p.x >= g.x && p.x <= g.x + g.w) || gs.reduce((a, g) => Math.abs(g.x + g.w / 2 - p.x) < Math.abs(a.x + a.w / 2 - p.x) ? g : a, gs[0]);
    const list = board.sets.filter((t) => t.col === col.id && t.id !== d.st.id), idx = list.filter((t) => t.y + t.h / 2 < p.y).length;
    const yb = idx < list.length ? list[idx].y - K.setGap / 2 : (list.length ? list[list.length - 1].y + list[list.length - 1].h + K.setGap / 2 : K.colHead - K.setGap / 2);
    const ib = $("#insbar"); Object.assign(ib.style, { left: (col.x + K.pad) + "px", top: (yb - 6) + "px", width: (col.w - 2 * K.pad) + "px" }); ib.classList.remove("hidden");
    d.target = { col, list, idx };
  } else if (d.type === "col") { d.el.style.transform = `translateX(${dx}px)`; d.el.classList.add("drag"); d.dx = dx; }
  else if (d.type === "colw") { d.w = Math.max(800, Math.round(d.g.w + dx)); d.el.style.width = d.w + "px"; }
  else if (d.type === "zbox") {
    const r = vp.getBoundingClientRect(), m = $("#marq");
    Object.assign(m.style, { left: Math.min(d.sx, e.clientX) - r.left + "px", top: Math.min(d.sy, e.clientY) - r.top + "px", width: Math.abs(e.clientX - d.sx) + "px", height: Math.abs(e.clientY - d.sy) + "px" }); m.classList.remove("hidden");
    d.ex = e.clientX; d.ey = e.clientY;
  }
  else if (d.type === "marq") {
    const r = vp.getBoundingClientRect(), m = $("#marq");
    const x0 = Math.min(d.sx, e.clientX) - r.left, y0 = Math.min(d.sy, e.clientY) - r.top, x1 = Math.max(d.sx, e.clientX) - r.left, y1 = Math.max(d.sy, e.clientY) - r.top;
    Object.assign(m.style, { left: x0 + "px", top: y0 + "px", width: x1 - x0 + "px", height: y1 - y0 + "px" }); m.classList.remove("hidden");
    const wx0 = (x0 - view.x) / view.s, wy0 = (y0 - view.y) / view.s, wx1 = (x1 - view.x) / view.s, wy1 = (y1 - view.y) / view.s;
    sel.clear(); for (const k of d.base) sel.add(k);
    for (const [k, n] of nodeEls) { const b = boxOf(n); if (b.x < wx1 && b.x + b.w > wx0 && b.y < wy1 && b.y + b.h > wy0) sel.add(k); }
    paintSel();
  }
}
function eDragEnd(e, cancelled) {
  const d = eDrag; eDrag = null; vp.classList.remove("panning"); $("#marq").classList.add("hidden"); $("#guides").innerHTML = "";
  if (!d) return;
  if (d.type === "zbox") { // zoom vùng: phóng tới khung vừa kéo (khung quá nhỏ = bỏ qua)
    setZoomBox(false);
    if (cancelled || !d.moved || Math.abs(d.ex - d.sx) < 8 || Math.abs(d.ey - d.sy) < 8) return;
    const r = vp.getBoundingClientRect(), wx = (cx) => (cx - r.left - view.x) / view.s, wy = (cy) => (cy - r.top - view.y) / view.s;
    const x0 = wx(Math.min(d.sx, d.ex)), y0 = wy(Math.min(d.sy, d.ey)); focusRect({ x: x0, y: y0, w: wx(Math.max(d.sx, d.ex)) - x0, h: wy(Math.max(d.sy, d.ey)) - y0 }, 0.01);
    return;
  }
  if (d.type === "draw") {
    const dt = drawTmp; drawTmp = null;
    if (!cancelled && d.moved && dt && Math.hypot((d.x1 - d.x0) * view.s, (d.y1 - d.y0) * view.s) > 6 && d.t === "crop") { renderShapes(); cropDone(d); return; }
    if (!cancelled && d.moved && dt && Math.hypot((d.x1 - d.x0) * view.s, (d.y1 - d.y0) * view.s) > 6) {
      myShapes().push({ id: Date.now().toString(36), t: d.t, c: curColor, w: r1(2.5 / view.s) || 0.1, k: d.k, p: [...relTo(d.n, d.x0, d.y0), ...relTo(d.n, d.x1, d.y1)], by: me.email, at: new Date().toISOString().slice(0, 10) });
      commit();
    }
    renderShapes(); return;
  }
  if (cancelled) { rebuildBoard(); return; }
  if (d.type === "shape") { if (d.moved) commit(); return; }
  if (d.type === "marq") { applySelection(); return; }
  if (!d.moved) {
    if (d.type === "move") {
      if (registerClick(d.k)) { const nd = nodeEls.get(d.k); if (nd) focusRect(nd.it, 0.04); }
      else if (d.collapse === "toggle") sel.delete(d.k);
      else if (d.collapse === "single") { sel.clear(); sel.add(d.k); }
      applySelection();
    }
    return;
  }
  if (d.type === "move") recordMoves(d.items.map((o) => o.n));
  else if (d.type === "set") { if (!d.target) return rebuildBoard(); const { col, list, idx } = d.target, ids = list.map((t) => t.id); ids.splice(idx, 0, d.st.id); ids.forEach((id, i) => (L.sets[id] = { col: col.id, ord: i })); }
  else if (d.type === "col") { const c = (g) => g === d.g ? g.x + g.w / 2 + d.dx : g.x + g.w / 2; L.colOrder = [...board.groups].sort((a, b) => c(a) - c(b)).map((g) => g.id); }
  else if (d.type === "colw") L.cols[d.g.id] = Object.assign(L.cols[d.g.id] || {}, { w: d.w });
  commit(); rebuildBoard();
}
function deleteSelection() {
  if (!editMode || !sel.size) return;
  if (sel.size > 3 && !confirm("Gỡ " + sel.size + " mục khỏi bảng?\n(File gốc không bị xoá; khôi phục bằng ↺ Khôi phục.)")) return;
  const n0 = sel.size; for (const k of sel) if (!L.hide.includes(k)) L.hide.push(k);
  sel.clear(); commit(); rebuildBoard(); status("Đã gỡ " + n0 + " mục khỏi bảng (Ctrl+Z để hoàn tác)", 3500);
}
function nudgeSel(key, step) {
  const ns = selNodes(); if (!ns.length) return;
  const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0, dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
  for (const n of ns) moveNode(n, n.it.x + dx, n.it.y + dy);
  recordMoves(ns); placePins(); placeShapesSoon(); clearTimeout(nudgeSel.t); nudgeSel.t = setTimeout(() => { commit(); rebuildBoard(); }, 500);
}
function alignSel(mode) {
  const ns = selNodes(); if (ns.length < 2) return status("Chọn ít nhất 2 mục", 2500);
  const bx = ns.map(boxOf);
  if (mode === "l") { const m = Math.min(...bx.map((b) => b.x)); ns.forEach((n) => moveNode(n, m, n.it.y)); }
  else if (mode === "t") { const m = Math.min(...bx.map((b) => b.y)); ns.forEach((n) => moveNode(n, n.it.x, m)); }
  else {
    const hz = mode === "h", arr = ns.map((n, i) => ({ n, b: bx[i] })).sort((a, b) => hz ? a.b.x - b.b.x : a.b.y - b.b.y);
    const f = arr[0].b, l = arr[arr.length - 1].b, start = hz ? f.x : f.y, end = hz ? l.x + l.w : l.y + l.h;
    const total = arr.reduce((s2, o) => s2 + (hz ? o.b.w : o.b.h), 0), gap = (end - start - total) / (arr.length - 1);
    let pos = start; for (const o of arr) { if (hz) moveNode(o.n, pos, o.n.it.y); else moveNode(o.n, o.n.it.x, pos); pos += (hz ? o.b.w : o.b.h) + gap; }
  }
  recordMoves(ns); commit(); rebuildBoard();
}
function gridSel() {
  const ns = selNodes(); if (ns.length < 2) return status("Chọn ít nhất 2 mục", 2500);
  const cols = parseInt(prompt("Xếp thành mấy cột?", String(Math.min(ns.length, 5))), 10); if (!cols || cols < 1) return;
  const bx = ns.map(boxOf), x0 = Math.min(...bx.map((b) => b.x)), y0 = Math.min(...bx.map((b) => b.y));
  const cw = Math.max(...bx.map((b) => b.w)) + K.gap, ch = Math.max(...bx.map((b) => b.h)) + K.gap, rh = bx.reduce((s2, b) => s2 + b.h, 0) / bx.length;
  ns.map((n, i) => ({ n, b: bx[i], row: Math.round(bx[i].y / rh) })).sort((a, b) => a.row - b.row || a.b.x - b.b.x).forEach((o, i) => moveNode(o.n, x0 + (i % cols) * cw, y0 + Math.floor(i / cols) * ch));
  recordMoves(ns); commit(); rebuildBoard();
}

/* ----- cửa sổ phụ ----- */
function openModal(title, node) { $("#mTitle").textContent = title; const b = $("#mBody"); b.innerHTML = ""; b.appendChild(node); $("#modal").classList.remove("hidden"); }
function closeModal() { $(".mbox").classList.remove("big"); $("#modal").classList.add("hidden"); $("#mBody").innerHTML = ""; }
$("#mClose").onclick = closeModal;
$("#modal").addEventListener("pointerdown", (e) => { if (e.target.id === "modal") closeModal(); });
function openRestore() {
  const B = el("div"), rows = [];
  for (const id of L.hideSets) { const s = SETS.get(id); if (s) rows.push({ kind: "set", id, text: "Bộ: " + s.title }); }
  for (const k of L.hide) { const [doc, pg] = k.split("#"), d = docsAll[doc]; rows.push({ kind: "item", id: k, text: k.startsWith("K:") ? "Tệp: " + k.slice(2).split("/").pop() : (d ? d.name : doc) + " — tr." + pg }); }
  if (!rows.length) { B.appendChild(el("div", "wbox", "Chưa có bộ hay trang nào bị gỡ khỏi bảng.")); return openModal("Khôi phục", B); }
  const chosen = new Set(), cbs = [];
  const all = el("label", "mrow"), ca = el("input"); ca.type = "checkbox"; all.append(ca, document.createTextNode(" Chọn tất cả (" + rows.length + ")")); B.appendChild(all);
  const lst = el("div", "mlist"); B.appendChild(lst);
  for (const r of rows) { const l = el("label", "mrow"), c = el("input"); c.type = "checkbox"; cbs.push(c); c.onchange = () => (c.checked ? chosen.add(r) : chosen.delete(r)); l.append(c, document.createTextNode(" " + r.text)); lst.appendChild(l); }
  ca.onchange = () => cbs.forEach((c) => { c.checked = ca.checked; c.onchange(); });
  const go = el("button", "primary", "Khôi phục mục đã chọn");
  go.onclick = () => { if (!chosen.size) return; const n = chosen.size; const cs = [...chosen]; L.hideSets = L.hideSets.filter((id) => !cs.some((r) => r.kind === "set" && r.id === id)); L.hide = L.hide.filter((k) => !cs.some((r) => r.kind === "item" && r.id === k)); commit(); rebuildBoard(); closeModal(); status("Đã khôi phục " + n + " mục", 3000); };
  B.appendChild(go); openModal("Khôi phục bộ / trang đã gỡ", B);
}

/* ----- gắn trang vào hạng mục WBS ----- */
function wbsPick(keys) {
  if (!wbs) return status("Chưa có dữ liệu WBS cho dự án này", 3000);
  if (!me) return status("Cần đăng nhập để gắn vào WBS", 3000);
  if (wbsCur) return addToWbs(wbsCur, keys); // đang mở hạng mục nào thì gắn thẳng vào đó
  wbsChoose("Gắn " + keys.length + " trang vào hạng mục WBS", (id) => addToWbs(id, keys));
}
function wbsPickOther(keys) { wbsChoose("Gắn " + keys.length + " trang vào hạng mục khác", (id) => addToWbs(id, keys)); }
function wbsChoose(title, onPick) {
  if (!wbs) return status("Chưa có dữ liệu WBS cho dự án này", 3000);
  if (!me) return status("Cần đăng nhập", 3000);
  const B = el("div"), q = el("input"); q.type = "search"; q.placeholder = "Tìm hạng mục (mã code, tên, nhóm, STT)…"; B.appendChild(q);
  const list = el("div", "mlist"); B.appendChild(list);
  const draw = () => {
    list.innerHTML = ""; const nq = norm(q.value); let c = 0;
    for (const { z, p, it } of allWbsItems()) {
      const cd = codeOf(it.id);
      if (nq && !norm(cd + " " + it.stt + " " + dName(it) + " " + it.cat + " " + p.title).includes(nq)) continue;
      if (++c > 80) break;
      const r = el("div", "mrow"); const b = el("b");
      if (cd) b.appendChild(el("span", "cdb", cd));
      b.appendChild(document.createTextNode(it.stt + ". " + dName(it)));
      r.append(b, el("small", null, z.title + " · " + p.title + " · " + it.cat));
      r.onclick = () => { closeModal(); onPick(it.id); }; list.appendChild(r);
    }
    if (!c) list.appendChild(el("div", "wbox", "Không có hạng mục phù hợp"));
  };
  q.oninput = draw; draw(); openModal(title, B); q.focus();
}
function addToWbs(id, keys) {
  const st = wbsState(id); st.extra = st.extra || []; let n = 0;
  for (const k of keys) { const [doc, pg] = k.split("#"), page = +pg; if (!st.extra.some((x) => x.doc === doc && x.page === page)) { st.extra.push({ doc, page }); n++; } }
  st.by = me.name || me.email; st.at = new Date().toISOString().slice(0, 10); queueSave();
  status("Đã gắn " + n + " trang vào hạng mục", 3000);
  $("#side").classList.remove("hidden"); setSideTab("wbs"); openWbsItem(id, true);
}

/* bản vẽ minh họa của hạng mục (chọn lại được) */
function mainOf(id) {
  const m = me && notes[me.email] && notes[me.email].wbs && notes[me.email].wbs[id];
  if (m && m.main !== undefined) return m.main || null;
  for (const d of Object.values(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.main) return r.main; }
  return null;
}
function setMain(id, doc, page) {
  if (!me) return status("Cần đăng nhập để chọn bản vẽ minh họa", 3000);
  const st = wbsState(id); st.main = doc ? { doc, page } : ""; touchSt(st); queueSave();
  status(doc ? "Đã đặt bản vẽ minh họa mới cho hạng mục" : "Đã trả về bản vẽ mặc định", 2500);
  if (wbsCur === id) openWbsItem(id, true);
}
function mainBox(id, it) {
  const w = el("div", "mainbox"), m = mainOf(id), cur = m || it.drawings[0] || it.specs[0];
  w.appendChild(el("h4", null, "Bản vẽ minh họa"));
  const row = el("div", "mrw");
  if (cur) {
    const dd = board.docs[cur.doc], tx = el("div", "mtx"); tx.append(el("b", null, (dd ? dd.name : cur.doc) + " · tr." + cur.page), el("small", null, m ? "Do bạn/nhóm chọn" : "Mặc định (gợi ý tự động)")); tx.style.cursor = "pointer"; tx.onclick = () => goPage(cur.doc, cur.page, boxesOf(it, cur)); row.appendChild(tx);
  } else row.appendChild(el("div", "wbox", "Chưa có bản vẽ minh họa."));
  w.appendChild(row);
  const bar = el("div", "wnb");
  const b1 = el("button", "pri", "↻ Chọn lại"); b1.title = "Bấm chọn 1 trang trên bảng rồi bấm ★ ở thanh dưới";
  b1.onclick = () => { setTool("select"); status("Bấm chọn 1 trang trên bảng, rồi bấm “★ Bản vẽ minh họa…” ở thanh dưới (hoặc ★ ở dòng bản vẽ bên dưới)", 8000); };
  bar.appendChild(b1);
  if (m) { const b2 = el("button", null, "Về mặc định"); b2.onclick = () => setMain(id, null); bar.appendChild(b2); }
  if (!me) bar.querySelectorAll("button").forEach((b) => (b.disabled = true));
  w.appendChild(bar); return w;
}

/* ================= WBS: mã code · ghi chú + hình · cắt hình ================= */
const touchSt = (st) => { st.by = me.name || me.email; st.at = new Date().toISOString().slice(0, 10); };
/* ----- sửa tay tên / số lượng / đơn vị hạng mục (lưu trên Drive, bản sửa mới nhất của nhóm được dùng) ----- */
function ovOf(it) {
  let best = null, by = "";
  for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[it.id]; if (r && r.ov && (!best || r.ov.ts > best.ts)) { best = r.ov; by = d.author || owner; } }
  return best && !best.reset ? Object.assign({ by }, best) : null;
}
function dv(it) { const o = ovOf(it); return { name: o && o.name != null ? o.name : it.name, qty: o && "qty" in o ? o.qty : it.qty, unit: o && o.unit != null ? o.unit : it.unit, stt: o && o.stt != null ? o.stt : it.stt, cat: o && o.cat != null ? o.cat : it.cat, ov: o }; }
const dStt = (it) => dv(it).stt;
const dName = (it) => dv(it).name;
const fmtQ = (q, u) => (q != null ? q.toLocaleString("vi-VN") + (u ? " " + u : "") : u || "");
function saveOv(it, patch) {
  if (!edOK()) return;
  const cur = dv(it), st = wbsState(it.id);
  if (patch === null) st.ov = { reset: true, ts: new Date().toISOString() };
  else {
    const o = { name: cur.name, qty: cur.qty, unit: cur.unit, stt: cur.stt, cat: cur.cat, ...patch }; delete o._quiet;
    st.ov = { ts: new Date().toISOString() };
    for (const k of ["name", "qty", "unit", "stt", "cat"]) if (o[k] !== it[k]) st.ov[k] = o[k];
    if (patch.pkg != null || (cur.ov && cur.ov.pkg)) st.ov.pkg = patch.pkg != null ? patch.pkg : cur.ov.pkg;
    if (patch.ord != null || (cur.ov && cur.ov.ord != null)) st.ov.ord = patch.ord != null ? patch.ord : cur.ov.ord;
    if (Object.keys(st.ov).length === 1) st.ov = { reset: true, ts: st.ov.ts };
  }
  touchSt(st); queueSave(); if (!patch || !patch._quiet) { renderWbs(); if (wbsCur === it.id) openWbsItem(it.id, true); }
}
function parseQ(txt) { // "10 vị trí" → {qty:10, unit:"vị trí"}; "1.234,5 m2" → 1234.5
  const m = String(txt).trim().match(/^([\d.,]+)?\s*(.*)$/); let q = null;
  if (m[1]) { let t = m[1]; if (t.includes(",")) t = t.replace(/\./g, "").replace(",", "."); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ""); q = parseFloat(t); if (isNaN(q)) q = null; }
  return { qty: q, unit: m[2].trim() };
}
function inlineEdit(span, val, orig, onSave, onReset) {
  if (!edOK()) return;
  const inp = el("input", "ied"); inp.value = val; inp.placeholder = orig; inp.title = "Enter: lưu · Esc: huỷ · Gốc: " + orig;
  const rb = el("button", "iedr", "↺"); rb.title = "Trả về giá trị gốc: " + orig;
  const wrap = el("span", "iedw"); wrap.append(inp, rb);
  span.replaceWith(wrap); inp.focus(); inp.select();
  let done = false; const fin = (fn) => { if (done) return; done = true; fn(); };
  inp.onclick = (e) => e.stopPropagation(); wrap.onclick = (e) => e.stopPropagation();
  inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") fin(() => onSave(inp.value)); if (e.key === "Escape") fin(() => renderWbs()); };
  inp.onblur = () => setTimeout(() => fin(() => onSave(inp.value)), 150);
  rb.onmousedown = (e) => { e.preventDefault(); fin(onReset); };
}
function codeOf(id) {
  const m = me && notes[me.email] && notes[me.email].wbs && notes[me.email].wbs[id];
  if (m && m.code != null) return m.code;
  for (const d of Object.values(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.code) return r.code; }
  return "";
}
function imgsOf(id) { // hình của mọi người cho hạng mục
  const o = [];
  for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.imgs) for (const im of r.imgs) o.push({ im, owner, d, mine: !!me && owner === me.email }); }
  return o;
}
const imgUrlCache = new Map();
function imgUrl(id) { if (!imgUrlCache.has(id)) imgUrlCache.set(id, Promise.resolve(src.imageUrl(id))); return imgUrlCache.get(id); }
function imgEl(im) { const i = el("img"); i.alt = ""; i.draggable = false; imgUrl(im.id).then((u) => { i.src = u; }).catch(() => { i.alt = "(không tải được hình)"; }); return i; }
async function toJpeg(b, max = 1600) {
  let cv;
  if (b instanceof HTMLCanvasElement) cv = b;
  else {
    const bm = await createImageBitmap(b), s = Math.min(1, max / Math.max(bm.width, bm.height));
    cv = document.createElement("canvas"); cv.width = Math.max(1, Math.round(bm.width * s)); cv.height = Math.max(1, Math.round(bm.height * s));
    const c = cv.getContext("2d"); c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height); c.drawImage(bm, 0, 0, cv.width, cv.height);
  }
  return new Promise((r) => cv.toBlob(r, "image/jpeg", 0.86));
}
async function addImg(id, blob, info) {
  if (!me) return status("Cần đăng nhập để thêm hình", 3000);
  status("Đang lưu hình…", 0);
  try {
    const iid = await src.saveImage(blob);
    imgUrlCache.set(iid, Promise.resolve(URL.createObjectURL(blob)));
    const st = wbsState(id); (st.imgs = st.imgs || []).push(Object.assign({ id: iid, t: new Date().toISOString().slice(0, 10) }, info ? { src: info } : {}));
    touchSt(st); queueSave(); status("Đã thêm hình vào hạng mục", 2500); return true;
  } catch (e) { status("Lưu hình lỗi: " + e.message, 7000); return false; }
}
function delImg(id, iid) { const st = wbsState(id); st.imgs = (st.imgs || []).filter((x) => x.id !== iid); touchSt(st); queueSave(); }
function lightbox(id, im) {
  const o = el("div"); o.id = "lb"; const i = imgEl(im); o.appendChild(i);
  const bar = el("div", "lbb");
  if (im.src && board && board.docs[im.src.doc]) { const g = el("button", null, "→ Đến trang gốc"); g.onclick = (e) => { e.stopPropagation(); o.remove(); closeModal(); goPage(im.src.doc, im.src.page); }; bar.appendChild(g); }
  const nt = el("button", null, "Mở tab mới"); nt.onclick = (e) => { e.stopPropagation(); imgUrl(im.id).then((u) => window.open(u, "_blank")); }; bar.appendChild(nt);
  const cl = el("button", null, "✕ Đóng"); cl.onclick = () => o.remove(); bar.appendChild(cl);
  o.appendChild(bar); o.onclick = (e) => { if (e.target === o) o.remove(); };
  document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { o.remove(); document.removeEventListener("keydown", esc); } });
  document.body.appendChild(o);
}
function thumbs(id, onChange) {
  const g = el("div", "wthumbs");
  const all = imgsOf(id);
  if (!all.length) g.appendChild(el("div", "wbox", "Chưa có hình. Dán (Ctrl+V), thêm file, hoặc dùng ✂ Cắt hình từ bảng."));
  for (const { im, owner, d, mine } of all) {
    const t = el("div", "th"); t.title = (mine ? "Bạn" : (d.author || owner)) + " · " + (im.t || "") + (im.src ? " · cắt từ tr." + im.src.page : "");
    t.appendChild(imgEl(im)); t.onclick = () => lightbox(id, im);
    if (im.src) t.appendChild(el("span", "tg", "✂"));
    if (mine) { const x = el("button", "tx2", "✕"); x.title = "Xoá hình"; x.onclick = (e) => { e.stopPropagation(); if (!confirm("Xoá hình này khỏi hạng mục?")) return; delImg(id, im.id); onChange && onChange(); }; t.appendChild(x); }
    g.appendChild(t);
  }
  return g;
}
async function pasteFiles(id, files, after) {
  let n = 0; for (const f of files) { if (!/^image\//.test(f.type)) continue; const b = await toJpeg(f); if (await addImg(id, b)) n++; }
  if (n) after && after();
}
/* cửa sổ pop-up ghi chú + hình của 1 hạng mục */
function openWbsNote(id) {
  const f = allWbsItems().find((x) => x.it.id === id); if (!f) return; const { z, p, it } = f;
  const st = me ? wbsState(id) : { note: "", imgs: [], code: codeOf(id) };
  const B = el("div", "wnote");
  const top = el("div", "wnh");
  const ci = el("input"); ci.placeholder = "Mã code"; ci.value = codeOf(id); ci.disabled = !me; ci.className = "cdin";
  ci.oninput = () => { st.code = ci.value.trim(); touchSt(st); queueSave(); }; ci.onchange = () => renderWbs();
  const tt = el("div", "wnt"); tt.append(el("b", null, it.stt + ". " + dName(it)), el("small", null, z.title + " · " + p.title + " · " + it.cat));
  top.append(ci, tt); B.appendChild(top);
  const ta = el("textarea"); ta.placeholder = me ? "Ghi chú / tình trạng hạng mục… (có thể dán hình bằng Ctrl+V)" : "Đăng nhập để ghi chú"; ta.value = st.note || ""; ta.disabled = !me; ta.rows = 6;
  let tmr = 0; ta.oninput = () => { st.note = ta.value; touchSt(st); queueSave(); clearTimeout(tmr); tmr = setTimeout(renderWbs, 700); };
  B.appendChild(ta);
  const bar = el("div", "wnb");
  const fi = el("input"); fi.type = "file"; fi.accept = "image/*"; fi.multiple = true; fi.style.display = "none";
  fi.onchange = async () => { await pasteFiles(id, [...fi.files], redraw); fi.value = ""; };
  const b1 = el("button", null, "＋ Thêm ảnh"); b1.onclick = () => fi.click();
  const b2 = el("button", null, "📋 Dán ảnh"); b2.title = "Hoặc bấm Ctrl+V"; b2.onclick = async () => {
    try { const items = await navigator.clipboard.read(); const fl = []; for (const itm of items) for (const ty of itm.types) if (/^image\//.test(ty)) fl.push(new File([await itm.getType(ty)], "p", { type: ty })); if (!fl.length) return status("Clipboard chưa có hình", 2500); await pasteFiles(id, fl, redraw); } catch (e) { status("Bấm Ctrl+V trong cửa sổ này để dán hình", 3500); }
  };
  const b3 = el("button", null, "✂ Cắt hình từ bảng"); b3.title = "Cắt một vùng trên trang của bảng rồi thêm vào hạng mục này"; b3.onclick = () => startCrop(id, true);
  if (!me) [b1, b2, b3].forEach((b) => (b.disabled = true));
  bar.append(b1, b2, b3, fi); B.appendChild(bar);
  const holder = el("div"); B.appendChild(holder);
  const redraw = () => { holder.innerHTML = ""; holder.appendChild(thumbs(id, redraw)); renderWbs(); if (wbsCur === id) openWbsItem(id, true); };
  holder.appendChild(thumbs(id, redraw));
  for (const [owner, d] of Object.entries(notes)) { const r = d.wbs && d.wbs[id]; if (r && r.note && !(me && owner === me.email)) B.appendChild(el("div", "wbox", (d.author || owner) + ": " + r.note)); }
  B.addEventListener("paste", (e) => { const fl = [...(e.clipboardData ? e.clipboardData.files : [])].filter((x) => /^image\//.test(x.type)); if (fl.length) { e.preventDefault(); pasteFiles(id, fl, redraw); } });
  B.addEventListener("dragover", (e) => e.preventDefault());
  B.addEventListener("drop", (e) => { const fl = [...e.dataTransfer.files].filter((x) => /^image\//.test(x.type)); if (fl.length) { e.preventDefault(); pasteFiles(id, fl, redraw); } });
  $(".mbox").classList.add("big"); openModal("Ghi chú & hình · " + (codeOf(id) || it.stt), B); ta.focus();
}
/* đầu trang chi tiết: mã + nút + hình */
function wbsHead(id, st) {
  const w = el("div", "whd");
  const row = el("div", "whr");
  const ci = el("input", "cdin"); ci.placeholder = "Mã code"; ci.value = codeOf(id); ci.disabled = !me;
  ci.oninput = () => { st.code = ci.value.trim(); touchSt(st); queueSave(); }; ci.onchange = () => renderWbs();
  const b1 = el("button", "pri", "📝 Ghi chú & hình"); b1.onclick = () => openWbsNote(id);
  const b2 = el("button", null, "✂ Cắt hình"); b2.title = "Cắt vùng trên bảng thêm vào hạng mục này"; b2.onclick = () => startCrop(id, false); b2.disabled = !me;
  row.append(el("span", "lab", "Mã"), ci, b1, b2); w.appendChild(row);
  if (imgsOf(id).length || st.note) w.appendChild(thumbs(id, () => { openWbsItem(id, true); renderWbs(); }));
  return w;
}
/* cắt hình */
function startCrop(id, fromPopup) {
  if (!me) return status("Cần đăng nhập để cắt hình", 3000);
  cropTarget = id; cropFromPopup = !!fromPopup; closeModal(); setTool("crop");
  status("✂ Kéo chuột chọn vùng cần cắt trên một trang (Esc để huỷ)", 6000);
}
async function cropBlob(it, r, pel) {
  if (it.type === "link" || it.kind === "sheet") throw new Error("loại trang này chưa hỗ trợ cắt");
  const MAXW = 1800; let cv = document.createElement("canvas");
  if (it.kind === "pdf") {
    const pdf = await getPdf(it.doc), page = await pdf.getPage(it.page), v0 = page.getViewport({ scale: 1 });
    const cw = (r[2] - r[0]) * v0.width, sc = Math.min(6, MAXW / cw), v = page.getViewport({ scale: sc });
    cv.width = Math.max(1, Math.round(cw * sc)); cv.height = Math.max(1, Math.round((r[3] - r[1]) * v0.height * sc));
    const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: v, transform: [1, 0, 0, 1, -r[0] * v.width, -r[1] * v.height] }).promise;
  } else {
    let im = new Image();
    try { im.src = cache.get(it.src) || await src.blobUrl(it.src); await im.decode(); }
    catch (e) { const vi = pel && pel.querySelector("img"); if (vi && vi.naturalWidth) im = vi; else throw new Error("không đọc được hình trang này"); }
    const sx = r[0] * im.naturalWidth, sy = r[1] * im.naturalHeight, sw = (r[2] - r[0]) * im.naturalWidth, sh = (r[3] - r[1]) * im.naturalHeight, s = Math.min(1, MAXW / sw);
    cv.width = Math.max(1, Math.round(sw * s)); cv.height = Math.max(1, Math.round(sh * s));
    const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(im, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  }
  return new Promise((res) => cv.toBlob(res, "image/jpeg", 0.88));
}
async function cropDone(d) {
  const n = d.n; if (!n) return;
  const it = n.it, cl = (v) => Math.max(0, Math.min(1, v));
  const r = [cl((Math.min(d.x0, d.x1) - it.x) / it.w), cl((Math.min(d.y0, d.y1) - it.y) / it.h), cl((Math.max(d.x0, d.x1) - it.x) / it.w), cl((Math.max(d.y0, d.y1) - it.y) / it.h)];
  if (r[2] - r[0] < 0.01 || r[3] - r[1] < 0.01) return status("Vùng cắt quá nhỏ", 2500);
  if (regionMode) { // lấy vùng từ bố cục gốc vào 1 trong 3 ô xem
    const { id, slot } = regionMode; setTool("select");
    if (putSlotView(id, slot, { doc: it.doc, page: it.page, box: r.map((v) => Math.round(v * 1e4) / 1e4) }, -1)) { if (wvCtx && wvCtx.id === id) showCtx(null, true); status("Đã thêm hình vào ô " + slotNo(slot), 2500); }
    return;
  }
  const target = cropTarget || wbsCur, fromPopup = cropFromPopup; cropTarget = null; cropFromPopup = false; setTool("select");
  status("Đang cắt hình…", 0);
  let blob; try { blob = await cropBlob(it, r, n.el); } catch (e) { return status("Không cắt được: " + e.message, 6000); }
  const info = { doc: it.doc, page: it.page, r: r.map((v) => Math.round(v * 1e4) / 1e4) };
  const done = async (id) => {
    if (!(await addImg(id, blob, info))) return;
    $("#side").classList.remove("hidden"); setSideTab("wbs"); renderWbs(); openWbsItem(id, true); if (fromPopup) openWbsNote(id);
  };
  if (target) done(target); else { status("", 1); wbsChoose("Thêm hình cắt vào hạng mục WBS", done); }
}


/* ---------------- khởi động ---------------- */
function start() {
  const local = params.get("local");
  if (local) { me = { email: "local@test", name: "Thử nghiệm" }; $("#btnLogin").classList.add("hidden"); src = LocalSource(local); openBoard().catch((e) => fail(e.message)); return; }
  const wait = () => { if (window.google && google.accounts) { initAuth(); afterAuthReady(); } else setTimeout(wait, 100); };
  wait();
}
function afterAuthReady() {
  const fid = folderIdFrom(params.get("folder") || localStorage.getItem("pb_folder") || CFG.defaultFolder || "");
  const go = (id) => {
    localStorage.setItem("pb_folder", id);
    if (params.get("folder") !== id) { const u = new URL(location.href); u.searchParams.set("folder", id); history.replaceState(null, "", u); }
    src = DriveSource(id);
    ensureToken().then(openBoard).catch((e) => fail(e.message));
  };
  $("#folderGo").onclick = () => { const id = folderIdFrom($("#folderInput").value.trim()); if (!id) return status("Link thư mục không hợp lệ", 3000); go(id); };
  if (fid) { $("#emptyMsg").textContent = "Bấm Đăng nhập Google để mở bảng."; $("#btnLogin").onclick = () => go(fid); }
  else { $("#emptyMsg").textContent = "Đăng nhập rồi dán link thư mục dự án."; $("#folderBox").classList.remove("hidden"); $("#btnLogin").onclick = () => ensureToken(); }
}
start();
(function () {
  const db = $("#drawbar"), tg = $("#dbToggle");
  const set = (m) => { db.classList.toggle("min", m); tg.textContent = m ? "🖊 ▴" : "🖊 ▾"; try { localStorage.setItem("pb_dbmin", m ? "1" : "0"); } catch (e) {} };
  tg.addEventListener("click", () => set(!db.classList.contains("min")));
  let m = false; try { m = localStorage.getItem("pb_dbmin") === "1"; } catch (e) {}
  set(m);
})();
})();
