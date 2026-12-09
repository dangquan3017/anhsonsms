/**
 * ============================================================================
 * src/main.ts — Anh Sơn SafeMap v4 (Vite + Firebase Auth + Cloud Firestore)
 * ============================================================================
 * Replaces IndexedDB completely with Cloud Firestore real-time listeners,
 * Firebase Authentication (Email/Password), and Firebase App Check.
 * Zero localStorage / IndexedDB usage.
 * ============================================================================
 */

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './styles.css';
import type { User } from 'firebase/auth';
import { getFirebaseStatus, isFirebaseConfigured, isBootstrapAdminEmail } from './lib/firebase';
import {
  signUpWithEmail,
  signInWithEmail,
  signOutUser,
  subscribeAuthState,
} from './lib/auth';
import {
  subscribeUserProfile,
  ensureUserProfile,
  subscribeMemberSafetyProfile,
  saveEvacuationChecklist,
  saveReportContact,
  getReportContact,
  deleteReportContact,
  saveMemberSafetyProfile,
  subscribeReports,
  saveReportToFirestore,
  updateReportStatusInFirestore,
  deleteReportFromFirestore,
  subscribeLiveAnnouncements,
  publishLiveAnnouncement,
  updateLiveAnnouncement,
  deleteLiveAnnouncement,
  writeAuditLog,
  subscribeAuditLogs,
  type UserProfile,
  type MemberSafetyProfile,
  type HazardReport,
  type LiveAnnouncement,
  type AuditLogEntry,
} from './lib/firestore';

declare global {
  interface Window {
    L?: any;
  }
}
declare const __BUILD_DATE__: string;

// Leaflet is bundled from npm (no CDN dependency); expose it for the map helpers.
window.L = L;

/* ================= 1. CONSTANTS & CONFIGURATION ================= */
const BASE = { lat: 18.9325, lng: 105.0764, name: 'Trạm Anh Sơn' };

const CONFIG = {
  appName: 'Anh Sơn SafeMap',
  version: '4.1',
  weights: { rain: 0.4, terrain: 0.35, community: 0.25 },
  thresholds: { safe: 4, danger: 7 },
  communityWindowMs: 24 * 60 * 60 * 1000,
  weatherTtlMs: 30 * 60 * 1000,
  weatherUrl:
    'https://api.open-meteo.com/v1/forecast?latitude=18.9325&longitude=105.0764' +
    '&hourly=precipitation,precipitation_probability' +
    '&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m' +
    '&forecast_days=2&past_days=1&timezone=Asia%2FBangkok',
  // Keep compressed JPEG compact (< ~120 KB) so photoDataUrl fits cleanly in Firestore docs
  photoMax: 800,
  photoQuality: 0.65,
  pageSize: 20,
  duplicateRadiusM: 200,
};

/** Evacuation kit checklist shown on the Guide page. */
const KIT_ITEMS: Array<{ key: string; label: string }> = [
  { key: 'giay-to', label: 'Giấy tờ tùy thân, sổ đỏ… bọc túi chống nước' },
  { key: 'nuoc', label: 'Nước uống đóng chai (ít nhất 2 lít/người)' },
  { key: 'luong-thuc', label: 'Lương khô, mì gói, đồ ăn liền cho 2–3 ngày' },
  { key: 'den-pin', label: 'Đèn pin, nến, bật lửa và pin dự phòng' },
  { key: 'sac', label: 'Sạc dự phòng đã sạc đầy cho điện thoại' },
  { key: 'thuoc', label: 'Thuốc thiết yếu, băng gạc, thuốc riêng của người già' },
  { key: 'ao-mua', label: 'Áo mưa, ủng, quần áo khô gói kín' },
  { key: 'radio', label: 'Radio cầm tay hoặc loa nghe bản tin địa phương' },
  { key: 'so-dien-thoai', label: 'Danh bạ số khẩn cấp ghi ra giấy' },
  { key: 'phao', label: 'Phao cứu sinh / can nhựa rỗng cho vùng ven sông' },
];


const TYPES: Record<string, { label: string; short: string; icon: string }> = {
  ngap: { label: 'Ngập lụt, nước dâng', short: 'Ngập lụt', icon: 'i-wave' },
  satlo: { label: 'Sạt lở sườn dốc', short: 'Sạt lở', icon: 'i-mountain' },
  bosong: { label: 'Sạt lở bờ sông', short: 'Sạt bờ sông', icon: 'i-wave' },
  dalan: { label: 'Đá lăn, đất trượt', short: 'Đá lăn', icon: 'i-mountain' },
  nuocchay: { label: 'Dòng chảy xiết', short: 'Nước xiết', icon: 'i-drop' },
  khac: { label: 'Loại khác', short: 'Khác', icon: 'i-info' },
};

const TERRAIN: Record<number, { label: string; hint: string; w: number }> = {
  2: { label: 'Bằng phẳng', hint: 'dốc < 5°', w: 2 },
  4: { label: 'Dốc nhẹ', hint: '5°–15°', w: 4 },
  7: { label: 'Dốc trung bình', hint: '15°–25°', w: 7 },
  9: { label: 'Dốc đứng', hint: '> 25°', w: 9 },
};

const SEVERITY: Record<string, string> = {
  low: 'Nhẹ',
  medium: 'Trung bình',
  high: 'Nghiêm trọng',
};

const STATUS: Record<string, string> = {
  pending: 'Chờ xác thực',
  verified: 'Đã xác thực',
  rejected: 'Từ chối',
};

const LIVE_LEVELS: Record<'safe' | 'watch' | 'danger', { label: string; badge: string }> = {
  safe: { label: 'Ổn định / An toàn', badge: 'pill-safe' },
  watch: { label: 'Cảnh báo / Theo dõi', badge: 'pill-watch' },
  danger: { label: 'Nguy hiểm / Khẩn cấp', badge: 'pill-danger' },
};

const WEATHER_CODES: Record<number, string> = {
  0: 'Trời quang', 1: 'Ít mây', 2: 'Có mây', 3: 'Nhiều mây',
  45: 'Sương mù', 48: 'Sương mù đóng băng',
  51: 'Mưa phùn nhẹ', 53: 'Mưa phùn', 55: 'Mưa phùn nặng',
  56: 'Mưa phùn lạnh', 57: 'Mưa phùn lạnh nặng',
  61: 'Mưa nhẹ', 63: 'Mưa vừa', 65: 'Mưa to',
  66: 'Mưa lạnh', 67: 'Mưa lạnh nặng',
  71: 'Mưa tuyết nhẹ', 73: 'Mưa tuyết', 75: 'Mưa tuyết dày',
  80: 'Mưa rào nhẹ', 81: 'Mưa rào', 82: 'Mưa rào rất to',
  95: 'Dông', 96: 'Dông kèm mưa đá', 99: 'Dông mạnh kèm mưa đá',
};

const SURVEY_POINTS = [
  { id: 'sv-1', name: 'Trường THPT Anh Sơn I', lat: 18.929, lng: 105.071, kind: 'shelter', note: 'Điểm tập kết cao ráo, có sân và nhà kiên cố.' },
  { id: 'sv-2', name: 'Trạm y tế khu vực', lat: 18.9446, lng: 105.0848, kind: 'shelter', note: 'Hỗ trợ y tế, sơ tán người yếu thế.' },
  { id: 'sv-3', name: 'Nhà văn hóa xóm 3', lat: 18.9208, lng: 105.0649, kind: 'shelter', note: 'Nơi tránh trú cộng đồng, gần đường lớn.' },
  { id: 'sv-4', name: 'Điểm sạt lở đèo Khe', lat: 18.9552, lng: 105.0956, kind: 'risk', note: 'Sườn dốc đứng, đã từng có đất trượt khi mưa lớn.' },
  { id: 'sv-5', name: 'Cầu tràn Khe Cạn', lat: 18.9151, lng: 105.0802, kind: 'risk', note: 'Nước dâng nhanh, không qua lại khi mưa to.' },
  { id: 'sv-6', name: 'Bờ sông Lam — bến cũ', lat: 18.9078, lng: 105.0604, kind: 'risk', note: 'Sạt lở bờ sông, mép đất yếu.' },
];

const DEMO_REPORTS = [
  { type: 'ngap', severity: 'high', terrain: 2, lat: 18.9251, lng: 105.0738, locationName: 'Cầu tràn xóm 5', desc: 'Nước ngập khoảng 0,6 m tại cầu tràn, dòng chảy mạnh, không nên qua lại bằng xe máy.', hoursAgo: 3, status: 'verified' },
  { type: 'satlo', severity: 'high', terrain: 9, lat: 18.9548, lng: 105.0948, locationName: 'Sườn đồi đèo Khe', desc: 'Vết nứt dài khoảng 8 m trên sườn đồi, có đất đá rơi xuống mặt đường sau trận mưa đêm.', hoursAgo: 5, status: 'verified' },
  { type: 'bosong', severity: 'medium', terrain: 7, lat: 18.9086, lng: 105.0612, locationName: 'Bờ sông Lam — bến cũ', desc: 'Mép bờ sông bị khoét sâu khoảng 2 m, cây bụi đổ nghiêng ra phía sông.', hoursAgo: 8, status: 'verified' },
  { type: 'nuocchay', severity: 'medium', terrain: 4, lat: 18.9174, lng: 105.0817, locationName: 'Ngầm Khe Cạn', desc: 'Nước chảy xiết qua ngầm, mực nước khoảng 0,3 m, đã đặt dây cảnh báo tạm.', hoursAgo: 11, status: 'verified' },
  { type: 'dalan', severity: 'medium', terrain: 9, lat: 18.9471, lng: 105.0872, locationName: 'Đường lên xóm 7', desc: 'Đá lăn từ taluy dương xuống lòng đường, một số tảng lớn chắn lối đi bộ.', hoursAgo: 14, status: 'verified' },
  { type: 'ngap', severity: 'medium', terrain: 2, lat: 18.9332, lng: 105.0781, locationName: 'Ngõ chợ trung tâm', desc: 'Nước đọng khoảng 0,25 m ở đoạn trũng trước chợ, đi lại khó khăn cho người già.', hoursAgo: 2, status: 'pending' },
  { type: 'satlo', severity: 'low', terrain: 7, lat: 18.9412, lng: 105.0695, locationName: 'Taluy đường liên xã', desc: 'Đất mặt bong tróc, rãnh thoát nước bị tắc, cần theo dõi thêm khi mưa kéo dài.', hoursAgo: 6, status: 'pending' },
  { type: 'khac', severity: 'low', terrain: 4, lat: 18.9301, lng: 105.0663, locationName: 'Cống thoát nước thôn 2', desc: 'Cống bị rác chắn một phần, nước rút chậm sau mưa. Đề nghị dọn thông thoáng.', hoursAgo: 5, status: 'pending' },
  { type: 'ngap', severity: 'low', terrain: 2, lat: 18.9368, lng: 105.0812, locationName: 'Sân vận động xã', desc: 'Một góc sân bị đọng nước nhưng không ảnh hưởng nhà dân.', hoursAgo: 26, status: 'rejected' },
] as const;

/* ================= 2. UTILITIES ================= */
function $<T extends Element = HTMLElement>(sel: string, root?: ParentNode): T | null {
  return (root || document).querySelector(sel) as T | null;
}
function $$<T extends Element = HTMLElement>(sel: string, root?: ParentNode): T[] {
  return Array.prototype.slice.call((root || document).querySelectorAll(sel));
}
function clamp(v: number, min: number, max: number) { return Math.min(max, Math.max(min, v)); }
function round1(v: number) { return Math.round(v * 10) / 10; }
function pad2(n: number) { return (n < 10 ? '0' : '') + n; }

function esc(v: unknown): string {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c)
  );
}

function num(v: unknown, digits?: number): string {
  if (v == null || isNaN(Number(v))) return '—';
  return Number(v).toLocaleString('vi-VN', {
    minimumFractionDigits: digits || 0,
    maximumFractionDigits: digits == null ? 1 : digits,
  });
}

function parseCoord(raw: unknown): number {
  if (raw == null) return NaN;
  const s = String(raw).trim().replace(/\s/g, '').replace(',', '.');
  const v = parseFloat(s);
  return isFinite(v) ? v : NaN;
}

function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function fmtDay(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

function timeAgo(iso?: string | null): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (!isFinite(t)) return '—';
  let diff = Date.now() - t;
  if (diff < 0) diff = 0;
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'vừa xong';
  if (m < 60) return m + ' phút trước';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' giờ trước';
  const d = Math.floor(h / 24);
  if (d < 30) return d + ' ngày trước';
  return fmtDay(iso);
}

function fmtBytes(b: number): string {
  if (!b || b < 1) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return (b / Math.pow(1024, i)).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' ' + units[i];
}

function uid(prefix = 'id'): string {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function makeCode(date?: Date): string {
  const d = date || new Date();
  const ymd = String(d.getFullYear()).slice(2) + pad2(d.getMonth() + 1) + pad2(d.getDate());
  const hm = pad2(d.getHours()) + pad2(d.getMinutes());
  const rand = Math.random().toString(36).slice(2, 5).toUpperCase();
  return 'AS-' + ymd + '-' + hm + '-' + rand;
}

/** Great-circle distance in metres. */
function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function fmtDistance(m: number): string {
  if (!isFinite(m)) return '—';
  return m < 1000 ? Math.round(m / 10) * 10 + ' m' : num(m / 1000, 1) + ' km';
}

function icon(name: string, cls?: string): string {
  return '<svg aria-hidden="true"' + (cls ? ' class="' + cls + '"' : '') + '><use href="#' + name + '"></use></svg>';
}

/* ---------- Risk Scoring Model (AHP) ---------- */
function scoreRainTotal(p24: number) { return clamp(Number(p24 || 0) / 15, 0, 10); }
function scoreRainIntensity(mmh: number) {
  const v = Number(mmh || 0);
  if (v >= 50) return 10;
  if (v >= 30) return 8;
  if (v >= 15) return 6;
  if (v >= 5) return 4;
  if (v > 0) return 2;
  return 0;
}
function scoreCommunity(n: number) { return Math.min(10, 2 + 1.5 * Math.max(0, n)); }

function classify(R: number) {
  if (R < CONFIG.thresholds.safe) return { key: 'safe', label: 'AN TOÀN', title: 'Rủi ro ở mức an toàn' };
  if (R < CONFIG.thresholds.danger) return { key: 'watch', label: 'CẢNH BÁO', title: 'Cần theo dõi và chuẩn bị' };
  return { key: 'danger', label: 'NGUY HIỂM', title: 'Nguy cơ cao — chủ động phòng tránh' };
}

function levelAdvice(level: string): string {
  if (level === 'danger') {
    return 'Chủ động sơ tán người và tài sản đến nơi cao ráo; tuyệt đối không qua sông, suối, ngầm tràn hoặc chân dốc. Theo dõi chỉ đạo của chính quyền địa phương và gọi 113/114/115 khi khẩn cấp.';
  }
  if (level === 'watch') {
    return 'Hạn chế đi qua vùng trũng, bờ sông và chân dốc; chuẩn bị túi sơ tán, đèn pin, pin dự phòng. Kiểm tra điểm cao ráo gần nhà và theo dõi bản tin mưa lũ.';
  }
  return 'Tiếp tục theo dõi diễn biến mưa, giữ khoảng cách với sông suối và khe núi. Kiểm tra nhà cửa, chuẩn bị phương án liên lạc cho người già và trẻ nhỏ.';
}

/* ---------- Toast & Confirm Dialog ---------- */
function toast(message: string, kind: 'ok' | 'warn' | 'err' = 'ok', timeout = 4200) {
  const stack = $('#toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  const ico = kind === 'err' ? 'i-alert-circle' : kind === 'warn' ? 'i-warning' : 'i-check-circle';
  el.innerHTML = '<span class="t-ico">' + icon(ico) + '</span><div class="toast-body">' + message + '</div>';
  stack.appendChild(el);
  while (stack.children.length > 4 && stack.firstElementChild) stack.removeChild(stack.firstElementChild);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
  }, timeout);
}

let confirmResolve: ((val: boolean) => void) | null = null;
function confirmDialog(opt: { title?: string; text?: string; okLabel?: string; safe?: boolean } = {}): Promise<boolean> {
  const dlg = $<HTMLDialogElement>('#confirmDialog');
  if (!dlg) return Promise.resolve(window.confirm((opt.title || 'Xác nhận') + '\n\n' + (opt.text || '')));
  const titleEl = $('#confirmTitle');
  const textEl = $('#confirmText');
  const ok = $('#confirmOk');
  if (titleEl) titleEl.textContent = opt.title || 'Xác nhận';
  if (textEl) textEl.textContent = opt.text || 'Bạn có chắc chắn muốn thực hiện thao tác này?';
  if (ok) {
    ok.textContent = opt.okLabel || 'Xác nhận';
    ok.className = 'btn ' + (opt.safe ? 'btn-primary' : 'btn-danger') + ' btn-sm';
  }
  if (confirmResolve) { confirmResolve(false); confirmResolve = null; }
  return new Promise((resolve) => {
    confirmResolve = resolve;
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else resolve(window.confirm(opt.text || 'Xác nhận?'));
  });
}

function settleConfirm(value: boolean) {
  const dlg = $<HTMLDialogElement>('#confirmDialog');
  if (dlg && dlg.open) dlg.close();
  if (confirmResolve) {
    const r = confirmResolve;
    confirmResolve = null;
    r(value);
  }
}

function openPhotoDialog(src: string, meta?: string) {
  const dlg = $<HTMLDialogElement>('#photoDialog');
  if (!dlg) { window.open(src, '_blank'); return; }
  const img = $<HTMLImageElement>('#photoDialogImg');
  const metaEl = $('#photoDialogMeta');
  if (img) img.src = src;
  if (metaEl) metaEl.textContent = meta || 'Ảnh do người gửi báo cáo cung cấp.';
  if (typeof dlg.showModal === 'function') dlg.showModal();
}

/* ================= 3. APPLICATION STATE ================= */
const state = {
  tab: 'overview',
  authReady: false,
  user: null as User | null,
  userProfile: null as UserProfile | null,
  memberProfile: null as MemberSafetyProfile | null,
  memberProfileLoading: false,
  authTab: 'login' as 'login' | 'signup',
  reports: [] as HazardReport[],
  reportsLoading: true,
  liveFeed: [] as LiveAnnouncement[],
  liveFeedLoading: true,
  liveFeedSyncedAt: null as string | null,
  liveFeedError: '',
  editingLiveId: null as string | null,
  firestoreStatus: 'connecting' as 'connecting' | 'live' | 'error' | 'unconfigured',
  weather: null as any,
  weatherSource: 'none',
  weatherLoading: false,
  areaTerrain: 7,
  sim: { on: false, rain: 120, intensity: 25, terrain: 7 },
  draft: null as { lat: number; lng: number; from: string } | null,
  photoDataUrl: null as string | null,
  photoMeta: null as { width: number; height: number; bytes: number } | null,
  filters: { status: 'all', type: 'all', q: '' },
  listLimit: CONFIG.pageSize,
  rejectTarget: null as HazardReport | null,
  mapView: 'field',
  windyOverlay: 'rain',
  windyProduct: 'ecmwf',
  audit: [] as AuditLogEntry[],
  feedFilter: 'all' as 'all' | 'safe' | 'watch' | 'danger',
  notify: false,
  feedPrimed: false,
  seenLiveIds: new Set<string>(),
  lastRiskKey: '',
  kit: [] as string[],
  shelterOrigin: null as { lat: number; lng: number; label: string } | null,
};

let unsubMemberProfile: (() => void) | null = null;
let unsubUserProfile: (() => void) | null = null;
let unsubAudit: (() => void) | null = null;
let ensureProfileTimer: ReturnType<typeof setTimeout> | null = null;
let kitSaveTimer: ReturnType<typeof setTimeout> | null = null;

function isUserAdmin(): boolean {
  return !!(state.user && state.userProfile && state.userProfile.role === 'admin');
}

function currentTerrainW(): number {
  return (TERRAIN[state.areaTerrain] || TERRAIN[7]).w;
}

function verifiedWithinWindow(): HazardReport[] {
  const cutoff = Date.now() - CONFIG.communityWindowMs;
  return state.reports.filter((r) => {
    if (r.status !== 'verified') return false;
    const t = new Date(r.verifiedAt || r.createdAt).getTime();
    return isFinite(t) && t >= cutoff;
  });
}

function computeRisk(opts: { terrainW?: number; community?: number; rain24?: number; maxIntensity?: number } = {}) {
  const weather = state.weather && state.weather.data ? state.weather.data : null;
  const terrainW = opts.terrainW != null ? opts.terrainW : currentTerrainW();
  const n = opts.community != null ? opts.community : verifiedWithinWindow().length;
  const rain24 = opts.rain24 != null ? opts.rain24 : (weather ? weather.rain24 : 0);
  const maxI = opts.maxIntensity != null ? opts.maxIntensity : (weather ? weather.maxIntensity : 0);
  const wRain = Math.max(scoreRainTotal(rain24), scoreRainIntensity(maxI));
  const wCommunity = scoreCommunity(n);
  const R = round1(CONFIG.weights.rain * wRain + CONFIG.weights.terrain * terrainW + CONFIG.weights.community * wCommunity);
  return {
    R,
    wRain: round1(wRain),
    wTerrain: terrainW,
    wCommunity: round1(wCommunity),
    cRain: round1(CONFIG.weights.rain * wRain),
    cTerrain: round1(CONFIG.weights.terrain * terrainW),
    cCommunity: round1(CONFIG.weights.community * wCommunity),
    communityCount: n,
    rain24,
    maxIntensity: maxI,
    level: classify(R),
  };
}

function activeRisk() {
  if (state.sim.on) {
    return computeRisk({
      rain24: state.sim.rain,
      maxIntensity: state.sim.intensity,
      terrainW: Number(state.sim.terrain) || currentTerrainW(),
    });
  }
  return computeRisk();
}

function countByStatus(status: string): number {
  return state.reports.filter((r) => r.status === status).length;
}

function pendingReports(): HazardReport[] {
  return state.reports
    .filter((r) => r.status === 'pending')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

async function logAudit(action: string, detail: string, entityId = '') {
  if (!state.user) return;
  try {
    await writeAuditLog({
      ts: new Date().toISOString(),
      action,
      detail,
      entityId,
      actor: isUserAdmin() ? 'admin' : (state.user.displayName || state.user.email || 'member'),
      actorUid: state.user.uid,
    });
  } catch {
    /* non-blocking */
  }
}

/* ================= 4. STATUS, AUTH UI & PROTECTED DASHBOARD ================= */
function renderDbStatus() {
  const chip = $('#dbChip');
  const text = $('#dbChipText');
  const fb = getFirebaseStatus();

  if (chip && text) {
    chip.classList.toggle('is-memory', state.firestoreStatus === 'error' || !fb.configured);
    if (!fb.configured) {
      text.textContent = 'Chưa cấu hình Firebase';
    } else if (state.firestoreStatus === 'connecting') {
      text.textContent = 'Đang kết nối Firestore…';
    } else if (state.firestoreStatus === 'error') {
      text.textContent = 'Lỗi Firestore Rules';
    } else {
      text.textContent = 'Firestore Live · ' + fb.projectId;
    }
    chip.title = fb.hasRecaptchaKey
      ? 'Cloud Firestore Realtime + Firebase App Check (reCAPTCHA v3)'
      : 'Cloud Firestore Realtime · App Check đang ở chế độ placeholder';
  }

  const mode = $('#reportStorageMode');
  if (mode) mode.textContent = 'Cloud Firestore';
  const note = $('#reportStorageNote');
  if (note) {
    note.textContent =
      'Báo cáo và ảnh nén được đồng bộ trực tiếp lên Cloud Firestore theo thời gian thực (onSnapshot), bảo vệ bởi Firebase Auth & Security Rules.';
  }
  const gate = $('#gateDbInfo');
  if (gate) {
    gate.innerHTML =
      icon('i-database') +
      '<span>Dự án: <b>' + esc(fb.projectId) + '</b> · Cloud Firestore · App Check: <b>' +
      (fb.appCheck === 'enabled' ? 'Đã bật' : 'Chưa gắn Site Key') + '</b></span>';
  }
}

function renderHeaderAuth() {
  // Admin tab must be hidden for guests too (previously it stayed visible after logout).
  const adminTab = $('#tab-admin');
  if (adminTab) adminTab.hidden = !isUserAdmin();
  const host = $('#headerAuth');
  if (!host) return;
  if (!state.authReady) {
    host.innerHTML = '<span class="status-chip">Đang kiểm tra tài khoản…</span>';
    return;
  }
  if (!state.user) {
    host.innerHTML =
      '<a class="btn btn-sm btn-header-ghost' + (state.tab === 'account' ? ' is-current' : '') + '" href="#/account">' +
      icon('i-lock') + '<span>Đăng nhập</span></a>';
    return;
  }
  const name = state.user.displayName || state.userProfile?.displayName || state.user.email || 'Thành viên';
  const initial = name.trim().charAt(0).toUpperCase() || 'U';
  host.innerHTML =
    '<a class="user-pill' + (state.tab === 'account' ? ' is-current' : '') + '" href="#/account" title="Mở hồ sơ thành viên được bảo vệ">' +
    '<span class="user-avatar">' + esc(initial) + '</span>' +
    '<span class="user-name">' + esc(name) + '</span></a>' +
    '<button type="button" class="btn btn-sm btn-header-ghost" id="headerLogoutBtn" title="Đăng xuất">' +
    icon('i-unlock') + '<span>Đăng xuất</span></button>';

  const logoutBtn = $('#headerLogoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleSignOut);
  }
}

async function handleSignOut() {
  try {
    await signOutUser();
    toast('Đã đăng xuất khỏi tài khoản Firebase.', 'ok');
  } catch (err) {
    toast('Không đăng xuất được: ' + esc((err as Error).message), 'err');
  }
}

function setAuthTab(mode: 'login' | 'signup') {
  state.authTab = mode;
  $$('.auth-tab').forEach((b) => {
    const active = b.getAttribute('data-authtab') === mode;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  const loginForm = $('#loginForm');
  const signupForm = $('#signupForm');
  if (loginForm) loginForm.hidden = mode !== 'login';
  if (signupForm) signupForm.hidden = mode !== 'signup';
  const msg = $('#authFormMsg');
  if (msg) { msg.textContent = ''; msg.className = 'inline-alert'; msg.hidden = true; }
}

function showInlineAlert(sel: string, text: string, tone: 'ok' | 'err' | 'warn' | '' = 'err') {
  const el = $(sel);
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.className = 'inline-alert' + (tone ? ' ' + tone : '');
  el.textContent = text;
}

function renderReportAuthGate() {
  const gate = $('#reportAuthBanner');
  const btn = $<HTMLButtonElement>('#submitBtn');
  if (gate) gate.hidden = !!state.user;
  if (btn) {
    btn.disabled = !state.user;
    btn.title = state.user ? 'Lưu báo cáo lên Cloud Firestore' : 'Đăng nhập để gửi báo cáo lên Cloud Firestore';
  }
}

function renderAccountView() {
  const guestView = $('#accountGuestView');
  const memberView = $('#accountMemberView');
  if (!guestView || !memberView) return;

  if (!state.user) {
    guestView.hidden = false;
    memberView.hidden = true;
    setAuthTab(state.authTab);
    return;
  }

  guestView.hidden = true;
  memberView.hidden = false;

  const u = state.user;
  const p = state.memberProfile;
  const up = state.userProfile;
  const name = p?.displayName || up?.displayName || u.displayName || 'Thành viên SafeMap';

  const set = (sel: string, val: string) => { const el = $(sel); if (el) el.textContent = val; };
  set('#dashAvatar', name.trim().charAt(0).toUpperCase() || 'M');
  set('#dashName', name);
  set('#dashEmail', u.email || '—');
  set('#dashUid', 'UID: ' + u.uid.slice(0, 10) + '…');
  set('#dashRolePill', isUserAdmin() ? 'Quản trị viên (Admin)' : 'Thành viên đã xác thực');
  set('#dashUpdatedAt', p?.updatedAt ? 'Lưu lúc ' + fmtDateTime(p.updatedAt) : 'Chưa lưu hồ sơ an toàn');

  const profileLoader = $('#memberProfileSkeleton');
  const profileForm = $('#memberProfileForm');
  if (profileLoader) profileLoader.hidden = !state.memberProfileLoading;
  if (profileForm) profileForm.hidden = state.memberProfileLoading;

  if (!state.memberProfileLoading) {
    const setVal = (sel: string, val: string) => {
      const el = $<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(sel);
      if (el && document.activeElement !== el) el.value = val;
    };
    setVal('#mpDisplayName', name);
    setVal('#mpZone', p?.communeZone || up?.homeArea || 'Thị trấn Anh Sơn, Nghệ An');
    setVal('#mpPlan', p?.preparednessLevel || 'co-ban');
    setVal('#mpTerrain', String(p?.terrainType || state.areaTerrain || 7));
    setVal('#mpGoal', p?.alertGoal || up?.safetyGoal || 'Theo dõi ngập lụt & điểm sạt lở gần nhà');
    setVal('#mpWindow', p?.preferredCheckWindow || '24/7 khi có cảnh báo mưa lớn');
    setVal('#mpHousehold', String(p?.householdCount || 4));
    setVal('#mpNotes', p?.notes || '');
  }

  renderMyContributions();
}

function renderMyContributions() {
  const host = $('#myContributionsList');
  if (!host || !state.user) return;
  const myReports = state.reports.filter((r) => r.authorUid === state.user?.uid);
  const myLive = state.liveFeed.filter((x) => x.authorUid === state.user?.uid);

  if (!myReports.length && !myLive.length) {
    host.innerHTML =
      '<div class="empty-box">' + icon('i-info') +
      '<b>Chưa có đóng góp nào</b>' +
      '<span>Hãy thử gửi một báo cáo hiện trường hoặc phát tin trên trang Bảng tin để thấy dữ liệu thuộc quyền sở hữu của bạn.</span></div>';
    return;
  }

  const rows: string[] = [];
  myLive.slice(0, 4).forEach((item) => {
    rows.push(
      '<div class="live-item is-mine">' +
      '<div class="live-item-head"><b>Tin trực tiếp · ' + esc(item.zone) + '</b>' +
      '<span class="pill ' + LIVE_LEVELS[item.level].badge + '">' + esc(LIVE_LEVELS[item.level].label) + '</span></div>' +
      '<p class="live-item-msg">' + esc(item.message) + '</p>' +
      '<div class="live-item-foot"><span>' + fmtDateTime(item.createdAt) + '</span><span>Firestore: liveAnnouncements</span></div></div>'
    );
  });
  myReports.slice(0, 4).forEach((r) => {
    const t = TYPES[r.type] || TYPES.khac;
    rows.push(
      '<div class="live-item is-mine">' +
      '<div class="live-item-head"><b>' + esc(r.locationName || t.label) + ' (' + esc(r.code) + ')</b>' +
      '<span class="status-badge ' + esc(r.status) + '">' + esc(STATUS[r.status] || r.status) + '</span></div>' +
      '<p class="live-item-msg">' + esc(r.desc) + '</p>' +
      '<div class="live-item-foot"><span>' + fmtDateTime(r.createdAt) + '</span><span>R = ' + num(r.R, 1) + '</span></div></div>'
    );
  });
  host.innerHTML = rows.join('');
}

/* ================= 5. REAL-TIME LIVE FEED (`liveAnnouncements`) ================= */
function renderLiveFeed() {
  const syncPill = $('#liveSyncStatus');
  if (syncPill) {
    if (state.liveFeedError) {
      syncPill.className = 'live-sync-pill is-error';
      syncPill.innerHTML = '<span class="dot off"></span>Lỗi đồng bộ Firestore';
    } else if (state.liveFeedLoading) {
      syncPill.className = 'live-sync-pill is-syncing';
      syncPill.innerHTML = '<span class="live-dot"></span>Đang kết nối Firestore…';
    } else {
      syncPill.className = 'live-sync-pill';
      syncPill.innerHTML =
        '<span class="live-dot"></span>LIVE · Đồng bộ lúc ' +
        (state.liveFeedSyncedAt ? fmtTime(state.liveFeedSyncedAt) : '--:--');
    }
  }

  const compose = $('#liveComposeForm');
  const locked = $('#liveComposeLocked');
  if (compose && locked) {
    compose.hidden = !state.user;
    locked.hidden = !!state.user;
  }

  const zoneInput = $<HTMLInputElement>('#liveZone');
  if (zoneInput && state.user && !zoneInput.value) {
    zoneInput.value = state.memberProfile?.communeZone || state.userProfile?.homeArea || '';
  }

  renderHomeFeed();
  $$('#feedFilter button').forEach((b) => b.classList.toggle('is-active', b.getAttribute('data-level') === state.feedFilter));

  const host = $('#liveFeedList');
  if (!host) return;

  if (state.liveFeedLoading) {
    host.innerHTML =
      '<div class="skeleton-stack"><div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div></div>';
    return;
  }

  if (state.liveFeedError) {
    host.innerHTML =
      '<div class="empty-box">' + icon('i-warning') +
      '<b>Không đọc được luồng tin thời gian thực</b>' +
      '<span>' + esc(state.liveFeedError) + '</span></div>';
    return;
  }

  if (!state.liveFeed.length) {
    host.innerHTML =
      '<div class="empty-box">' + icon('i-radar') +
      '<b>Chưa có tin hiện trường trực tiếp nào</b>' +
      '<span>Hãy đăng nhập và phát bản tin đầu tiên (ví dụ mực nước cầu tràn hoặc tình trạng đường) để kiểm chứng đồng bộ 2 tab theo thời gian thực.</span></div>';
    return;
  }

  const items = state.feedFilter === 'all' ? state.liveFeed : state.liveFeed.filter((x) => x.level === state.feedFilter);
  if (!items.length) {
    host.innerHTML = '<div class="empty-box">' + icon('i-filter') + '<b>Không có tin ở mức độ này</b><span>Chọn "Tất cả" để xem toàn bộ bảng tin.</span></div>';
    return;
  }
  host.innerHTML = items
    .map((item) => {
      const mine = !!(state.user && item.authorUid === state.user.uid);
      const canManage = mine || isUserAdmin();
      const lvl = LIVE_LEVELS[item.level] || LIVE_LEVELS.safe;
      return (
        '<article class="live-item' + (mine ? ' is-mine' : '') + '">' +
        '<div class="live-item-head">' +
        '<div class="live-item-author"><b>' + esc(item.authorName) + '</b>' +
        '<span class="live-item-zone">' + esc(item.zone) + '</span>' +
        (mine ? '<span class="pill pill-info">Của bạn</span>' : '') +
        '</div>' +
        '<span class="pill ' + lvl.badge + '">' + esc(lvl.label) + '</span>' +
        '</div>' +
        '<p class="live-item-msg">' + esc(item.message) + '</p>' +
        '<div class="live-item-foot">' +
        '<span>' + icon('i-clock') + ' ' + esc(timeAgo(item.createdAt)) + ' (' + esc(fmtDateTime(item.createdAt)) + ')</span>' +
        (canManage
          ? '<div class="live-item-actions">' +
            '<button type="button" class="btn btn-ghost btn-xs" data-live-edit="' + esc(item.id) + '">Sửa</button>' +
            '<button type="button" class="btn btn-ghost btn-xs" data-live-del="' + esc(item.id) + '">Xóa</button>' +
            '</div>'
          : '') +
        '</div></article>'
      );
    })
    .join('');
}

/** Compact, read-only preview of the latest live posts on the home page. */
function renderHomeFeed() {
  const host = $('#homeFeedList');
  if (!host) return;
  if (state.liveFeedLoading) {
    host.innerHTML = '<div class="skeleton-stack"><div class="skeleton-card"></div><div class="skeleton-card"></div></div>';
    return;
  }
  if (state.liveFeedError || !state.liveFeed.length) {
    host.innerHTML = '<div class="hotspot-empty">' + (state.liveFeedError ? 'Không đọc được bảng tin.' : 'Chưa có tin hiện trường nào.') +
      ' <a href="#/feed">Mở bảng tin</a></div>';
    return;
  }
  host.innerHTML = state.liveFeed.slice(0, 3).map((item) => {
    const lvl = LIVE_LEVELS[item.level] || LIVE_LEVELS.safe;
    return '<a class="home-feed-item" href="#/feed">' +
      '<span class="hf-dot ' + esc(item.level) + '" aria-hidden="true"></span>' +
      '<span class="hf-body"><b>' + esc(item.zone) + '</b><span>' + esc(item.message) + '</span>' +
      '<small>' + esc(item.authorName) + ' · ' + esc(timeAgo(item.createdAt)) + '</small></span>' +
      '<span class="pill ' + lvl.badge + '">' + esc(lvl.label.split(' / ')[0]) + '</span></a>';
  }).join('');
}

/* ---------- Danger notifications (browser Notification API, session only) ---------- */
function canNotify() {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted' && state.notify;
}

function pushAlert(title: string, body: string) {
  if (canNotify()) {
    try { new Notification(title, { body, tag: 'anhson-safemap', icon: '/icon.svg' }); } catch { /* some mobile browsers require SW */ }
  }
}

function renderNotifyToggle() {
  const btn = $('#notifyToggle');
  if (!btn) return;
  const supported = typeof Notification !== 'undefined';
  const on = supported && state.notify && Notification.permission === 'granted';
  btn.classList.toggle('btn-primary', on);
  btn.classList.toggle('btn-outline', !on);
  btn.innerHTML = icon('i-bell') + '<span>' + (!supported ? 'Trình duyệt không hỗ trợ thông báo' : on ? 'Đang bật thông báo nguy hiểm' : 'Bật thông báo nguy hiểm') + '</span>';
  btn.title = 'Nhận thông báo trên thiết bị khi có tin mức Nguy hiểm hoặc chỉ số R chuyển sang Nguy hiểm (khi trang đang mở).';
}

async function toggleNotify() {
  if (typeof Notification === 'undefined') { toast('Trình duyệt này không hỗ trợ thông báo.', 'warn'); return; }
  if (state.notify) { state.notify = false; renderNotifyToggle(); toast('Đã tắt thông báo.', 'ok'); return; }
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  state.notify = perm === 'granted';
  renderNotifyToggle();
  toast(state.notify ? 'Sẽ thông báo khi có tin Nguy hiểm (khi trang đang mở).' : 'Bạn chưa cấp quyền thông báo cho trang.', state.notify ? 'ok' : 'warn');
}

/** Called on every live-feed snapshot: alert on new "danger" posts from other people. */
function detectNewDangerPosts(items: LiveAnnouncement[]) {
  if (!state.feedPrimed) {
    items.forEach((x) => state.seenLiveIds.add(x.id));
    state.feedPrimed = true;
    return;
  }
  items.forEach((x) => {
    if (state.seenLiveIds.has(x.id)) return;
    state.seenLiveIds.add(x.id);
    const mine = !!(state.user && x.authorUid === state.user.uid);
    if (x.level === 'danger' && !mine) {
      toast('<b>Tin nguy hiểm mới</b> tại ' + esc(x.zone) + ': ' + esc(x.message.slice(0, 120)), 'err', 9000);
      pushAlert('⚠ Nguy hiểm tại ' + x.zone, x.message.slice(0, 180));
    }
  });
}

/* ================= 6. WEATHER, RISK GAUGE & CHART ================= */
function bangkokHourKey(date: Date) {
  const b = new Date(date.getTime() + 7 * 3600 * 1000);
  return b.getUTCFullYear() + '-' + pad2(b.getUTCMonth() + 1) + '-' + pad2(b.getUTCDate()) + 'T' + pad2(b.getUTCHours()) + ':00';
}

function buildFallbackWeather() {
  const now = new Date();
  const series: Array<{ t: string; mm: number; prob: number }> = [];
  const past: number[] = [];
  for (let i = -24; i < 24; i++) {
    const t = new Date(now.getTime() + i * 3600 * 1000);
    const peak = Math.exp(-Math.pow((i - 6) / 6.5, 2));
    const second = Math.exp(-Math.pow((i + 10) / 5, 2)) * 0.5;
    let mm = Math.max(0, (peak * 6.2 + second * 2.4) * (0.72 + 0.28 * Math.abs(Math.sin(i * 1.7))));
    mm = Math.round(mm * 10) / 10;
    const prob = Math.round(clamp(18 + peak * 76 + second * 30, 5, 98));
    if (i < 0) past.push(mm);
    else series.push({ t: t.toISOString(), mm, prob });
  }
  const rain24 = series.reduce((s, x) => s + x.mm, 0);
  const past24 = past.reduce((s, x) => s + x, 0);
  const maxI = series.reduce((m, x) => Math.max(m, x.mm), 0);
  const probMax = series.reduce((m, x) => Math.max(m, x.prob), 0);
  return {
    fetchedAt: now.toISOString(),
    source: 'fallback',
    data: {
      rain24: round1(rain24),
      past24: round1(past24),
      maxIntensity: round1(maxI),
      maxTime: (series.find((x) => x.mm === maxI) || series[0] || {}).t || now.toISOString(),
      probMax,
      series,
      current: { temp: 24.6, humidity: 88, wind: 12, precip: series[0] ? series[0].mm : 0, code: 61, time: now.toISOString() },
    },
  };
}

function normalizeWeather(payload: any) {
  const hourly = payload && payload.hourly;
  if (!hourly || !Array.isArray(hourly.time) || !hourly.time.length) throw new Error('Dữ liệu Open-Meteo không hợp lệ');
  const nowKey = bangkokHourKey(new Date());
  let idx = hourly.time.findIndex((t: string) => t.slice(0, 13) + ':00' >= nowKey);
  if (idx < 0) idx = Math.max(0, hourly.time.length - 25);
  if (idx > 0 && hourly.time[idx] > nowKey) idx = Math.max(0, idx - 1);

  const series: Array<{ t: string; mm: number; prob: number }> = [];
  let rain24 = 0, maxI = 0, maxTime = hourly.time[idx], probMax = 0;
  for (let i = idx; i < Math.min(hourly.time.length, idx + 24); i++) {
    const mm = Number(hourly.precipitation && hourly.precipitation[i]) || 0;
    const prob = Number(hourly.precipitation_probability && hourly.precipitation_probability[i]) || 0;
    series.push({ t: hourly.time[i], mm: round1(mm), prob });
    rain24 += mm;
    if (mm > maxI) { maxI = mm; maxTime = hourly.time[i]; }
    if (prob > probMax) probMax = prob;
  }
  let past24 = 0;
  for (let i = Math.max(0, idx - 24); i < idx; i++) {
    past24 += Number(hourly.precipitation && hourly.precipitation[i]) || 0;
  }
  const cur = payload.current || {};
  return {
    fetchedAt: new Date().toISOString(),
    source: 'open-meteo',
    data: {
      rain24: round1(rain24),
      past24: round1(past24),
      maxIntensity: round1(maxI),
      maxTime,
      probMax,
      series,
      current: {
        temp: cur.temperature_2m != null ? cur.temperature_2m : null,
        humidity: cur.relative_humidity_2m != null ? cur.relative_humidity_2m : null,
        wind: cur.wind_speed_10m != null ? cur.wind_speed_10m : null,
        precip: cur.precipitation != null ? cur.precipitation : null,
        code: cur.weather_code != null ? cur.weather_code : null,
        time: cur.time || new Date().toISOString(),
      },
    },
  };
}

async function fetchWeather() {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, 12000);
  try {
    const res = await fetch(CONFIG.weatherUrl, {
      signal: ctrl ? ctrl.signal : undefined,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const payload = await res.json();
    const normalized = normalizeWeather(payload);
    state.weather = normalized;
    state.weatherSource = 'open-meteo';
    return normalized;
  } finally {
    clearTimeout(timer);
  }
}

async function initWeather(force = false) {
  state.weatherLoading = true;
  if (!state.weather) {
    state.weather = buildFallbackWeather();
    state.weatherSource = 'fallback';
  }
  renderWeather();
  renderRiskViews();
  renderChart();

  const age = state.weather && state.weather.source === 'open-meteo'
    ? Date.now() - new Date(state.weather.fetchedAt).getTime()
    : Infinity;
  if (!force && age < CONFIG.weatherTtlMs) {
    state.weatherLoading = false;
    return;
  }
  try {
    await fetchWeather();
    renderWeather();
    renderRiskViews();
    renderChart();
    renderFormSummary();
    if (force) toast('Đã cập nhật dự báo mưa từ Open-Meteo.', 'ok');
  } catch {
    toast('Không tải được dự báo trực tuyến. Đang hiển thị dữ liệu thời tiết dự phòng.', 'warn', 5000);
    renderWeather();
    renderRiskViews();
    renderChart();
    renderFormSummary();
  } finally {
    state.weatherLoading = false;
  }
}

function weatherSourceLabel(src: string) {
  if (src === 'open-meteo') return 'Open-Meteo';
  if (src === 'fallback') return 'Dữ liệu minh họa';
  return 'Đang tải';
}

function renderWeather() {
  const w = state.weather && state.weather.data ? state.weather.data : null;
  const src = state.weather ? state.weather.source : 'none';
  const label = weatherSourceLabel(src);
  const updated = state.weather ? (src === 'fallback' ? 'Chưa có dữ liệu thật' : 'Cập nhật ' + fmtTime(state.weather.fetchedAt)) : 'Chưa cập nhật';

  const nowLabel = $('#weatherNowLabel');
  if (nowLabel) {
    nowLabel.textContent = w && w.current && w.current.code != null
      ? (WEATHER_CODES[w.current.code] || 'Thời tiết hiện tại')
      : (w ? 'Thời tiết hiện tại' : 'Đang kết nối…');
  }

  const srcPill = $('#weatherSourcePill');
  if (srcPill) srcPill.innerHTML = icon(src === 'fallback' ? 'i-info' : 'i-rain') + esc(label);
  const srcBadge = $('#alertSourceBadge');
  if (srcBadge) srcBadge.innerHTML = icon(src === 'fallback' ? 'i-info' : 'i-rain') + esc(label);
  const timeBadge = $('#alertTimeBadge');
  if (timeBadge) timeBadge.innerHTML = icon('i-clock') + esc(updated);

  const set = (sel: string, val: string) => { const el = $(sel); if (el) el.textContent = val; };
  set('#weatherTemp', w && w.current && w.current.temp != null ? String(Math.round(w.current.temp)) : '—');
  set('#weatherHumidity', w && w.current && w.current.humidity != null ? Math.round(w.current.humidity) + '%' : '—');
  set('#weatherWind', w && w.current && w.current.wind != null ? Math.round(w.current.wind) + ' km/h' : '—');
  set('#weatherProb', w ? w.probMax + '%' : '—');
  set('#weatherTotal', w ? num(w.rain24, 1) + ' mm' : '—');
  set('#weatherNowSub', w ? 'Mưa 24 giờ tới: ' + num(w.rain24, 1) + ' mm · xác suất cao nhất ' + w.probMax + '%' : 'Dự báo mưa 24 giờ tới tại trạm Anh Sơn');
  set('#weatherUpdated', updated);

  if ($('#kpiRain')) $('#kpiRain')!.innerHTML = esc(w ? num(w.rain24, 1) : '—') + ' <small>mm</small>';
  set('#kpiRainProb', w ? 'Xác suất cao nhất ' + w.probMax + '%' : 'Đang chờ dữ liệu');
  if ($('#kpiMax') && w) $('#kpiMax')!.innerHTML = esc(num(w.maxIntensity, 1)) + ' <small>mm/h</small>';
  set('#kpiMaxTime', w ? 'Đỉnh lúc ' + fmtTime(w.maxTime) : 'Cường độ mưa lớn nhất');
  if ($('#kpiPast') && w) $('#kpiPast')!.innerHTML = esc(num(w.past24, 1)) + ' <small>mm</small>';
  set('#chartRange', w ? '24 giờ tới · từ ' + fmtTime(w.series[0] && w.series[0].t) : '24 giờ tới');

  set('#homeWeatherTemp', w && w.current && w.current.temp != null ? Math.round(w.current.temp) + '°C' : '—°C');
  set('#homeWeatherLabel', w
    ? (WEATHER_CODES[w.current && w.current.code] || 'Thời tiết hiện tại') + ' · mưa 24h ' + num(w.rain24, 1) + ' mm' + (src === 'fallback' ? ' (minh họa)' : '')
    : 'Đang tải thời tiết…');
}

function gaugeMarkup(R: number, compact = false) {
  const level = classify(R);
  const color = level.key === 'safe' ? '#0f6b4f' : level.key === 'watch' ? '#c98513' : '#b4232a';
  const C = 326.73;
  const off = C * (1 - clamp(R, 0, 10) / 10);
  return '<svg viewBox="0 0 120 120" role="img" aria-label="Điểm rủi ro ' + num(R, 1) + ' trên 10">' +
    '<circle cx="60" cy="60" r="52" fill="none" stroke="#e3ece9" stroke-width="10"></circle>' +
    '<circle cx="60" cy="60" r="52" fill="none" stroke="' + color + '" stroke-width="10" stroke-linecap="round" ' +
    'stroke-dasharray="' + C + '" stroke-dashoffset="' + off + '" transform="rotate(-90 60 60)"></circle>' +
    (compact ? '' : '<text x="60" y="58" text-anchor="middle" font-size="26" font-weight="800" fill="#0d2730">' + num(R, 1) + '</text>' +
      '<text x="60" y="76" text-anchor="middle" font-size="9" font-weight="700" fill="#5a7179">TRÊN 10</text>') +
    '</svg>';
}

function pillClass(levelKey: string) {
  return levelKey === 'safe' ? 'pill pill-safe' : levelKey === 'watch' ? 'pill pill-watch' : 'pill pill-danger';
}

function renderRiskViews() {
  const risk = activeRisk();
  const lvl = risk.level;
  const sim = state.sim.on;

  const panel = $('#alertPanel');
  if (panel) {
    panel.setAttribute('data-level', lvl.key);
    panel.classList.toggle('is-sim', sim);
  }
  const set = (sel: string, val: string) => { const el = $(sel); if (el) el.textContent = val; };
  set('#levelLabel', lvl.label + (sim ? ' · MÔ PHỎNG' : ''));
  set('#alertTitle', lvl.title);
  set('#alertAdvice', levelAdvice(lvl.key));
  set('#alertScore', num(risk.R, 1));
  const simBadge = $('#simBadge');
  if (simBadge) simBadge.hidden = !sim;

  const ring = $<SVGCircleElement>('#scoreRingValue');
  if (ring) {
    const C = 326.73;
    ring.style.strokeDashoffset = String(C * (1 - clamp(risk.R, 0, 10) / 10));
  }

  const areaSel = $<HTMLSelectElement>('#areaTerrain');
  if (areaSel) areaSel.value = String(state.areaTerrain);

  const gauge = $('#riskGauge');
  if (gauge) gauge.innerHTML = gaugeMarkup(risk.R, false);
  set('#gaugeLabel', lvl.label + ' — ' + lvl.title);
  const riskPill = $('#riskLevelPill');
  if (riskPill) {
    riskPill.className = pillClass(lvl.key);
    riskPill.innerHTML = icon('i-shield') + esc(lvl.label);
  }

  set('#wRain', num(risk.wRain, 1));
  set('#cRain', num(risk.cRain, 1));
  set('#wTerrain', num(risk.wTerrain, 0));
  set('#cTerrain', num(risk.cTerrain, 1));
  set('#wCommunity', num(risk.wCommunity, 1));
  set('#cCommunity', num(risk.cCommunity, 1));
  set('#rainHint', 'Mưa 24h: ' + num(risk.rain24, 1) + ' mm');
  set('#terrainHint', (TERRAIN[Number(state.sim.on ? state.sim.terrain : state.areaTerrain)] || TERRAIN[7]).label);
  set('#cdHint', risk.communityCount + ' báo cáo / 24h');

  const setBar = (id: string, val: number) => {
    const el = $<HTMLElement>('#' + id);
    if (el) el.style.width = clamp(val * 10, 0, 100) + '%';
  };
  setBar('barRain', risk.wRain);
  setBar('barTerrain', risk.wTerrain);
  setBar('barCommunity', risk.wCommunity);

  set('#kpiVerified', String(verifiedWithinWindow().length));
  set('#kpiPending', countByStatus('pending') + ' báo cáo đang chờ');

  const mapGauge = $('#mapRiskGauge');
  if (mapGauge) mapGauge.innerHTML = gaugeMarkup(risk.R, true);
  set('#mapRiskScore', num(risk.R, 1) + ' / 10');
  set('#mapRiskLabel', lvl.label + (sim ? ' (mô phỏng)' : ''));
  const mapPill = $('#mapRiskPill');
  if (mapPill) {
    mapPill.className = pillClass(lvl.key);
    mapPill.innerHTML = icon('i-shield') + esc(lvl.label);
  }
  if (!sim && state.weather && state.weather.source === 'open-meteo') {
    if (state.lastRiskKey && state.lastRiskKey !== 'danger' && lvl.key === 'danger') {
      pushAlert('Chỉ số rủi ro R = ' + num(risk.R, 1) + ' — NGUY HIỂM', levelAdvice('danger'));
    }
    state.lastRiskKey = lvl.key;
  }

  set('#mapWrain', num(risk.wRain, 1));
  set('#mapWterrain', num(risk.wTerrain, 0));
  set('#mapWcommunity', num(risk.wCommunity, 1));
}

function drawRainChart() {
  const host = $('#rainChart');
  if (!host) return;
  const w = state.weather && state.weather.data ? state.weather.data : null;
  const series = w && Array.isArray(w.series) ? w.series : [];
  if (!series.length) {
    host.innerHTML = '<div class="chart-empty">Chưa có dữ liệu mưa theo giờ.</div>';
    return;
  }
  const W = 680, H = 220, padL = 34, padR = 14, padT = 16, padB = 28;
  const iw = W - padL - padR, ih = H - padT - padB;
  const maxMm = Math.max(8, ...series.map((x: any) => Number(x.mm) || 0));
  const bw = iw / series.length;
  let grid = '', bars = '', labels = '';
  for (let g = 0; g <= 4; g++) {
    const gy = padT + (ih * g) / 4;
    const gv = round1(maxMm * (1 - g / 4));
    grid += '<line class="grid-line" x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '"></line>' +
      '<text class="axis-text" x="' + (padL - 6) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end">' + (gv === 0 ? '0' : num(gv, 1)) + '</text>';
  }
  const probPoints: number[][] = [];
  series.forEach((x: any, i: number) => {
    const bh = Math.max(x.mm > 0 ? 1.5 : 0, (x.mm / maxMm) * ih);
    const bx = padL + i * bw + bw * 0.18;
    const bwid = Math.max(2, bw * 0.64);
    const by = padT + ih - bh;
    bars += '<rect class="rain-bar" x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bwid.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2.5">' +
      '<title>' + fmtTime(x.t) + ' · ' + num(x.mm, 1) + ' mm/giờ · xác suất ' + x.prob + '%</title></rect>';
    const py = padT + ih - (x.prob / 100) * ih;
    probPoints.push([padL + i * bw + bw / 2, py]);
    if (i % 3 === 0) {
      labels += '<text class="axis-text" x="' + (padL + i * bw + bw / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + fmtTime(x.t) + '</text>';
    }
  });
  const probs = '<polyline points="' + probPoints.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ') +
    '" fill="none" stroke="#0f6b4f" stroke-width="1.6" stroke-dasharray="4 3" opacity=".75"></polyline>';
  const last = probPoints[probPoints.length - 1];
  const first = probPoints[0];
  const area = '<path class="rain-area" d="M' + first[0].toFixed(1) + ',' + (padT + ih) + ' L' +
    probPoints.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L') +
    ' L' + last[0].toFixed(1) + ',' + (padT + ih) + ' Z" opacity=".18"></path>';

  host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
    '<defs><linearGradient id="rainBarGrad" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="#2f93b8"></stop><stop offset="100%" stop-color="#8ecad8"></stop></linearGradient>' +
    '<linearGradient id="rainAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="#0f6b4f"></stop><stop offset="100%" stop-color="#bfe6d7"></stop></linearGradient></defs>' +
    grid + area + bars + probs + labels + '</svg>';
}

function renderChart() { drawRainChart(); }

function renderHotspots() {
  const host = $('#hotspotList');
  const mapHost = $('#mapHotspotList');
  const list = state.reports
    .filter((r) => r.status !== 'rejected')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const recent = list.slice(0, 4);

  if (host) {
    if (state.reportsLoading) {
      host.innerHTML = '<div class="skeleton-stack"><div class="skeleton-card"></div><div class="skeleton-card"></div></div>';
    } else if (!recent.length) {
      host.innerHTML = '<div class="hotspot-empty">Chưa có báo cáo cộng đồng trên Firestore. Hãy gửi báo cáo đầu tiên từ tab <b>Gửi báo cáo</b>.</div>';
    } else {
      host.innerHTML = recent.map((r) => {
        const lvl = classify(Number(r.R) || 0);
        const t = TYPES[r.type] || TYPES.khac;
        return '<a class="hotspot-item" href="#/map" data-focus-report="' + esc(r.id) + '">' +
          '<span class="hs-ico ' + lvl.key + '">' + icon(t.icon) + '</span>' +
          '<span class="hs-body"><b>' + esc(r.locationName || t.label) + '</b>' +
          '<span>' + esc(t.short) + ' · ' + timeAgo(r.createdAt) + ' · ' + esc(STATUS[r.status] || r.status) + '</span></span>' +
          '<span class="hs-meta"><span class="hs-r">' + num(Number(r.R) || 0, 1) + '</span>' +
          '<span class="status-badge ' + esc(r.status) + '">' + esc(STATUS[r.status] || '') + '</span></span></a>';
      }).join('');
    }
  }

  if (mapHost) {
    const all = list.slice(0, 14);
    const count = $('#mapHotspotCount');
    if (count) count.textContent = String(all.length);
    if (!all.length) {
      mapHost.innerHTML = '<div class="mini-empty">Chưa có điểm cộng đồng.</div>';
    } else {
      mapHost.innerHTML = all.map((r) => {
        const lvl = classify(Number(r.R) || 0);
        const t = TYPES[r.type] || TYPES.khac;
        return '<button type="button" class="map-hotspot-item" data-fly-report="' + esc(r.id) + '">' +
          '<span class="mh-dot ' + lvl.key + '"></span>' +
          '<span class="mh-body"><b>' + esc(r.locationName || t.label) + '</b>' +
          '<span>' + esc(t.short) + ' · ' + timeAgo(r.createdAt) + '</span></span>' +
          '<span class="mh-r">R ' + num(Number(r.R) || 0, 1) + '</span></button>';
      }).join('');
    }
  }

  const mapDataPill = $('#mapDataPill');
  if (mapDataPill) {
    const visible = state.reports.filter((r) => r.status === 'verified' || r.status === 'pending').length;
    mapDataPill.innerHTML = icon('i-layers') + 'Hiển thị ' + visible + ' điểm';
  }
}

/* ================= 7. LEAFLET MAP & WINDY ================= */
const mapCore = {
  main: null as any,
  picker: null as any,
  base: null as any,
  draftMarker: null as any,
  pickerMarker: null as any,
  layers: null as Record<string, any> | null,
  reportMarkers: {} as Record<string, any>,
  initialized: false,
  pickerReady: false,
  currentBase: 'street',
};

function hasLeaflet() { return typeof window.L !== 'undefined' && window.L && window.L.map; }
function fmtCoord(lat: number, lng: number) {
  if (!isFinite(lat) || !isFinite(lng)) return '—';
  return num(lat, 5) + '°B · ' + num(lng, 5) + '°Đ';
}

function baseLayerDefs(): Record<string, { url: string; options: any }> {
  return {
    street: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', options: { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' } },
    topo: { url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', options: { maxZoom: 17, attribution: '&copy; OpenStreetMap, SRTM · OpenTopoMap' } },
    sat: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', options: { maxZoom: 18, attribution: 'Ảnh vệ tinh &copy; Esri' } },
  };
}

function makeTileLayer(key: string) {
  const def = baseLayerDefs()[key] || baseLayerDefs().street;
  return window.L.tileLayer(def.url, def.options);
}

function pinIcon(kind: string, label: string, anchor?: [number, number]) {
  return window.L.divIcon({
    className: 'pin-marker ' + kind,
    html: '<div class="pm"><span>' + esc(label || '') + '</span></div>',
    iconSize: [26, 26],
    iconAnchor: anchor || [13, 26],
    popupAnchor: [0, -22],
  });
}

function reportPopup(r: HazardReport) {
  const lvl = classify(Number(r.R) || 0);
  const type = TYPES[r.type] || TYPES.khac;
  return '<div class="lp-head"><b>' + esc(r.locationName || type.label) + '</b><span>' +
    esc(type.label) + ' · R ' + num(Number(r.R) || 0, 1) + ' (' + esc(lvl.label) + ')</span></div>' +
    '<div class="lp-body">' +
    (r.photoDataUrl ? '<img class="lp-photo" src="' + esc(r.photoDataUrl) + '" alt="Ảnh hiện trường" loading="lazy">' : '') +
    '<p>' + esc(r.desc || 'Không có mô tả.') + '</p>' +
    '<div class="lp-meta"><span>' + esc(STATUS[r.status]) + ' · ' + timeAgo(r.createdAt) + '</span>' +
    '<span>' + fmtCoord(Number(r.lat), Number(r.lng)) + '</span></div></div>';
}

function initMainMap() {
  if (!hasLeaflet() || mapCore.main) {
    if (mapCore.main) setTimeout(() => mapCore.main.invalidateSize(), 120);
    return;
  }
  const host = $('#map');
  if (!host) return;
  try {
    const map = window.L.map(host, { zoomControl: true, scrollWheelZoom: true, minZoom: 8, maxZoom: 19 }).setView([BASE.lat, BASE.lng], 13);
    mapCore.main = map;
    mapCore.base = makeTileLayer(mapCore.currentBase).addTo(map);
    mapCore.layers = {
      station: window.L.layerGroup().addTo(map),
      survey: window.L.layerGroup().addTo(map),
      verified: window.L.layerGroup().addTo(map),
      pending: window.L.layerGroup().addTo(map),
    };

    window.L.marker([BASE.lat, BASE.lng], {
      icon: pinIcon('station', 'T', [13, 13]),
      title: 'Trạm quan trắc Anh Sơn',
      zIndexOffset: 900,
    }).bindPopup('<div class="lp-head"><b>Trạm quan trắc Anh Sơn</b><span>Điểm tham chiếu dữ liệu mưa</span></div><div class="lp-body"><p>18,9325°B · 105,0764°Đ</p></div>').addTo(mapCore.layers.station);

    SURVEY_POINTS.forEach((p) => {
      window.L.marker([p.lat, p.lng], {
        icon: pinIcon(p.kind === 'shelter' ? 'shelter' : 'survey', p.kind === 'shelter' ? 'A' : '!', [13, 13]),
        title: p.name,
      }).bindPopup('<div class="lp-head"><b>' + esc(p.name) + '</b><span>' + (p.kind === 'shelter' ? 'Nơi an toàn' : 'Điểm nguy cơ') + '</span></div><div class="lp-body"><p>' + esc(p.note) + '</p></div>').addTo(mapCore.layers!.survey);
    });

    renderMapLayers(true);

    map.on('click', (e: any) => setDraft(e.latlng.lat, e.latlng.lng, 'map'));
    map.on('mousemove', (e: any) => {
      const el = $('#mapCoords');
      if (el) el.textContent = fmtCoord(e.latlng.lat, e.latlng.lng);
    });
    map.on('zoomend moveend', () => {
      const z = $('#mapZoom');
      if (z) z.textContent = String(map.getZoom());
    });
    setTimeout(() => map.invalidateSize(), 180);
    mapCore.initialized = true;
  } catch (err) {
    toast('Không khởi tạo được bản đồ Leaflet: ' + esc((err as Error).message), 'err');
  }
}

function renderMapLayers(first = false) {
  const map = mapCore.main;
  if (!map || !mapCore.layers) return;
  mapCore.layers.verified.clearLayers();
  mapCore.layers.pending.clearLayers();
  mapCore.reportMarkers = {};

  state.reports.forEach((r) => {
    if (r.status === 'rejected') return;
    const lat = Number(r.lat), lng = Number(r.lng);
    if (!isFinite(lat) || !isFinite(lng)) return;
    const lvl = classify(Number(r.R) || 0);
    const kind = r.status === 'pending' ? 'pending' : lvl.key;
    const type = TYPES[r.type] || TYPES.khac;
    const marker = window.L.marker([lat, lng], {
      icon: pinIcon(kind, type.short.charAt(0), [13, 26]),
      title: (r.locationName || type.label) + ' — ' + STATUS[r.status],
      zIndexOffset: r.status === 'pending' ? 300 : 500,
    });
    marker.bindPopup(reportPopup(r), { maxWidth: 260 });
    marker.addTo(mapCore.layers![r.status === 'pending' ? 'pending' : 'verified']);
    mapCore.reportMarkers[r.id] = marker;
  });

  if (first) {
    const zoom = $('#mapZoom');
    if (zoom) zoom.textContent = String(map.getZoom());
    const coords = $('#mapCoords');
    if (coords) coords.textContent = fmtCoord(BASE.lat, BASE.lng);
  }
}

function setDraft(lat: number, lng: number, from = 'map') {
  if (!isFinite(lat) || !isFinite(lng)) return;
  state.draft = { lat, lng, from };
  const banner = $('#mapDraftBanner');
  if (banner) banner.hidden = false;
  const coords = $('#mapDraftCoords');
  if (coords) coords.textContent = fmtCoord(lat, lng);
  if (mapCore.main) {
    updateDraftMarker(mapCore.main);
    const mc = $('#mapCoords');
    if (mc) mc.textContent = fmtCoord(lat, lng);
  }
  if (mapCore.picker) updatePickerMarker();
  syncDraftToForm();
  renderShelters();
  if (from === 'map') toast('Đã chọn vị trí. Bấm <b>Dùng vị trí này</b> để chuyển sang biểu mẫu.', 'ok', 3200);
}

function updateDraftMarker(map: any) {
  if (!map || !state.draft) return;
  if (!mapCore.draftMarker) {
    mapCore.draftMarker = window.L.marker([state.draft.lat, state.draft.lng], {
      icon: window.L.divIcon({ className: 'draft-pin', html: '<div class="dp"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
      zIndexOffset: 1200,
      interactive: false,
    }).addTo(map);
  } else {
    mapCore.draftMarker.setLatLng([state.draft.lat, state.draft.lng]);
  }
}

function clearDraft(keepForm = false) {
  state.draft = null;
  const banner = $('#mapDraftBanner');
  if (banner) banner.hidden = true;
  if (mapCore.draftMarker && mapCore.main) { mapCore.main.removeLayer(mapCore.draftMarker); mapCore.draftMarker = null; }
  if (mapCore.pickerMarker && mapCore.picker) { mapCore.picker.removeLayer(mapCore.pickerMarker); mapCore.pickerMarker = null; }
  renderShelters();
  if (!keepForm) {
    const lat = $<HTMLInputElement>('#rLat'), lng = $<HTMLInputElement>('#rLng');
    if (lat) lat.value = '';
    if (lng) lng.value = '';
    setGpsStatus('Đã xóa vị trí. Bấm bản đồ hoặc dùng GPS để chọn lại.', '');
    renderFormSummary();
  }
}

function syncDraftToForm() {
  if (!state.draft) return;
  const lat = $<HTMLInputElement>('#rLat'), lng = $<HTMLInputElement>('#rLng');
  if (lat) lat.value = String(state.draft.lat).replace('.', ',');
  if (lng) lng.value = String(state.draft.lng).replace('.', ',');
  setGpsStatus('Đã chọn vị trí ' + fmtCoord(state.draft.lat, state.draft.lng) + (state.draft.from === 'gps' ? ' từ GPS.' : state.draft.from === 'manual' ? ' (nhập tay).' : ' trên bản đồ.'), 'ok');
  renderFormSummary();
}

function setGpsStatus(text: string, tone: string) {
  const el = $('#gpsStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-ok', tone === 'ok');
  el.classList.toggle('is-warn', tone === 'warn');
}

function initPickerMap() {
  if (!hasLeaflet() || mapCore.picker) {
    if (mapCore.picker) setTimeout(() => mapCore.picker.invalidateSize(), 120);
    return;
  }
  const host = $('#pickerMap');
  if (!host) return;
  try {
    const center = state.draft ? [state.draft.lat, state.draft.lng] : [BASE.lat, BASE.lng];
    const map = window.L.map(host, { zoomControl: true, scrollWheelZoom: false, minZoom: 8, maxZoom: 19 }).setView(center, 14);
    mapCore.picker = map;
    makeTileLayer('street').addTo(map);
    map.on('click', (e: any) => {
      setDraft(e.latlng.lat, e.latlng.lng, 'picker');
      map.setView([e.latlng.lat, e.latlng.lng], Math.max(map.getZoom(), 14));
    });
    updatePickerMarker();
    setTimeout(() => map.invalidateSize(), 180);
    mapCore.pickerReady = true;
  } catch (err) {
    toast('Không tải được bản đồ chọn vị trí: ' + esc((err as Error).message), 'err');
  }
}

function updatePickerMarker() {
  const map = mapCore.picker;
  if (!map || !state.draft) return;
  if (!mapCore.pickerMarker) {
    mapCore.pickerMarker = window.L.marker([state.draft.lat, state.draft.lng], {
      icon: window.L.divIcon({ className: 'draft-pin', html: '<div class="dp"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
      zIndexOffset: 900,
    }).addTo(map);
  } else {
    mapCore.pickerMarker.setLatLng([state.draft.lat, state.draft.lng]);
  }
}

function switchBase(key: string) {
  mapCore.currentBase = key;
  $$('#baseSwitcher button').forEach((b) => b.classList.toggle('is-active', b.getAttribute('data-base') === key));
  if (mapCore.main) {
    if (mapCore.base) mapCore.main.removeLayer(mapCore.base);
    mapCore.base = makeTileLayer(key).addTo(mapCore.main);
  }
}

function toggleLayer(name: string, on: boolean) {
  const map = mapCore.main;
  if (!map || !mapCore.layers || !mapCore.layers[name]) return;
  if (on && !map.hasLayer(mapCore.layers[name])) map.addLayer(mapCore.layers[name]);
  if (!on && map.hasLayer(mapCore.layers[name])) map.removeLayer(mapCore.layers[name]);
}

function fitMap() {
  const map = mapCore.main;
  if (!map || !mapCore.layers) return;
  const bounds = window.L.latLngBounds([]);
  let added = 0;
  Object.keys(mapCore.layers).forEach((k) => {
    if (!map.hasLayer(mapCore.layers![k])) return;
    mapCore.layers![k].eachLayer((m: any) => { if (m.getLatLng) { bounds.extend(m.getLatLng()); added++; } });
  });
  if (added >= 2 && bounds.isValid()) map.fitBounds(bounds.pad(0.18), { maxZoom: 15 });
  else map.setView([BASE.lat, BASE.lng], 13);
}

function focusReportOnMap(id: string) {
  const r = state.reports.find((x) => x.id === id);
  if (!r) return;
  navigateTo('map');
  setMapView('field');
  setTimeout(() => {
    initMainMap();
    const map = mapCore.main;
    if (!map) return;
    map.invalidateSize();
    map.setView([Number(r.lat), Number(r.lng)], 16);
    const marker = mapCore.reportMarkers[id];
    if (marker) setTimeout(() => marker.openPopup(), 260);
  }, 180);
}

function toggleFullscreenMap() {
  const card = $('#mapCard');
  if (!card) return;
  const on = card.classList.toggle('is-fullscreen');
  document.body.classList.toggle('has-fullscreen-map', on);
  const btn = $('#mapFullscreenBtn');
  if (btn) btn.innerHTML = icon('i-fullscreen') + (on ? 'Thoát toàn màn hình' : 'Toàn màn hình');
  setTimeout(() => {
    if (mapCore.main) mapCore.main.invalidateSize();
    if (mapCore.picker) mapCore.picker.invalidateSize();
  }, 160);
}

/* ---------- Nearest safe place finder ---------- */
function shelterOrigin(): { lat: number; lng: number; label: string } {
  if (state.shelterOrigin) return state.shelterOrigin;
  if (state.draft) return { lat: state.draft.lat, lng: state.draft.lng, label: 'Tính từ điểm bạn đã chọn trên bản đồ' };
  return { lat: BASE.lat, lng: BASE.lng, label: 'Tính từ trạm Anh Sơn · bấm "Vị trí của tôi" để dùng GPS' };
}

function renderShelters() {
  const host = $('#shelterList');
  if (!host) return;
  const o = shelterOrigin();
  const sub = $('#shelterOrigin');
  if (sub) sub.textContent = o.label;
  const rows = SURVEY_POINTS
    .map((p) => ({ ...p, d: distanceM(o.lat, o.lng, p.lat, p.lng) }))
    .sort((a, b) => a.d - b.d);
  const shelters = rows.filter((p) => p.kind === 'shelter');
  const risks = rows.filter((p) => p.kind === 'risk' && p.d < 600);
  const html: string[] = [];
  if (risks.length) {
    html.push('<div class="shelter-warn">' + icon('i-warning') + '<span>Gần <b>' + esc(risks[0].name) + '</b> (' + fmtDistance(risks[0].d) +
      '). ' + esc(risks[0].note) + '</span></div>');
  }
  shelters.forEach((p, i) => {
    const dir = 'https://www.google.com/maps/dir/?api=1&origin=' + o.lat.toFixed(6) + ',' + o.lng.toFixed(6) +
      '&destination=' + p.lat + ',' + p.lng + '&travelmode=walking';
    html.push('<div class="shelter-item' + (i === 0 ? ' is-nearest' : '') + '">' +
      '<span class="sh-rank">' + (i + 1) + '</span>' +
      '<span class="sh-body"><b>' + esc(p.name) + '</b><span>' + esc(p.note) + '</span></span>' +
      '<span class="sh-side"><b>' + fmtDistance(p.d) + '</b>' +
      '<span class="sh-actions"><button type="button" class="btn btn-ghost btn-xs" data-fly-point="' + esc(p.id) + '">Xem</button>' +
      '<a class="btn btn-outline btn-xs" href="' + esc(dir) + '" target="_blank" rel="noopener">' + icon('i-nav') + 'Chỉ đường</a></span></span></div>');
  });
  host.innerHTML = html.join('');
}

function locateForShelters() {
  const btn = $<HTMLButtonElement>('#shelterGpsBtn');
  if (!navigator.geolocation) { toast('Trình duyệt không hỗ trợ GPS.', 'warn'); return; }
  if (btn) { btn.disabled = true; btn.innerHTML = icon('i-gps', 'spin') + 'Đang định vị…'; }
  const restore = () => { if (btn) { btn.disabled = false; btn.innerHTML = icon('i-gps') + 'Vị trí của tôi'; } };
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.shelterOrigin = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: 'Tính từ vị trí GPS của bạn (±' + Math.round(pos.coords.accuracy || 0) + ' m)' };
      renderShelters();
      if (mapCore.main) mapCore.main.setView([pos.coords.latitude, pos.coords.longitude], 14);
      restore();
    },
    (err) => {
      toast(err?.code === 1 ? 'Bạn đã từ chối quyền vị trí.' : 'Không xác định được vị trí GPS.', 'warn');
      restore();
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
  );
}

function flyToSurveyPoint(id: string) {
  const p = SURVEY_POINTS.find((x) => x.id === id);
  if (!p || !mapCore.main) return;
  setMapView('field');
  mapCore.main.setView([p.lat, p.lng], 16);
  if (mapCore.layers) {
    mapCore.layers.survey.eachLayer((m: any) => {
      const ll = m.getLatLng && m.getLatLng();
      if (ll && Math.abs(ll.lat - p.lat) < 1e-6 && Math.abs(ll.lng - p.lng) < 1e-6) setTimeout(() => m.openPopup(), 250);
    });
  }
}

/* ---------- Windy ---------- */
function buildWindyUrl() {
  const params = [
    'lat=' + BASE.lat, 'lon=' + BASE.lng, 'detailLat=' + BASE.lat, 'detailLon=' + BASE.lng,
    'zoom=10', 'level=surface', 'overlay=' + encodeURIComponent(state.windyOverlay),
    'product=' + encodeURIComponent(state.windyProduct), 'menu=', 'message=', 'marker=true',
    'calendar=now', 'pressure=', 'type=map', 'location=coordinates', 'detail=',
    'metricWind=km%2Fh', 'metricTemp=%C2%B0C',
  ];
  if (state.windyOverlay === 'radar') params.push('radarRange=-1');
  return 'https://embed.windy.com/embed2.html?' + params.join('&');
}

function ensureWindy() {
  const frame = $<HTMLIFrameElement>('#windyFrame');
  if (!frame) return;
  const src = buildWindyUrl();
  if (frame.getAttribute('data-src') !== src) {
    frame.setAttribute('data-src', src);
    frame.src = src;
  }
  const open = $<HTMLAnchorElement>('#windyOpen');
  if (open) open.href = 'https://www.windy.com/' + BASE.lat + '/' + BASE.lng + '?rain,location,' + BASE.lat + ',' + BASE.lng + ',10';
}

function setMapView(view: string) {
  state.mapView = view === 'windy' ? 'windy' : 'field';
  const windy = state.mapView === 'windy';
  $$('.map-switch-btn').forEach((b) => {
    const active = b.getAttribute('data-mapview') === state.mapView;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if ($('#windyWrap')) $('#windyWrap')!.hidden = !windy;
  if ($('#windyToolbar')) $('#windyToolbar')!.hidden = !windy;
  if ($('#layerDock')) $('#layerDock')!.hidden = windy;
  if ($('#mapHint')) $('#mapHint')!.hidden = windy;
  const live = $('#mapLiveLabel');
  if (live) live.textContent = windy ? 'Windy.com · thời tiết động' : 'Bản đồ Firestore Live';
  if (windy) ensureWindy();
  else { initMainMap(); setTimeout(() => { if (mapCore.main) mapCore.main.invalidateSize(); }, 140); }
}

/* ================= 8. NAVIGATION (hash routes) & REPORT FORM ================= */
/** Every page of the app, addressed as #/<route>. */
const ROUTES = ['overview', 'forecast', 'map', 'feed', 'reports', 'report', 'guide', 'method', 'account', 'admin'];
/** Main navigation buttons (Alt+1…6). Sub-pages highlight their parent. */
const NAV_TABS = ['overview', 'forecast', 'map', 'feed', 'reports', 'guide', 'admin'];
const NAV_PARENT: Record<string, string> = { report: 'reports', method: 'guide' };
const ROUTE_TITLES: Record<string, string> = {
  overview: 'Tổng quan', forecast: 'Dự báo & rủi ro', map: 'Bản đồ', feed: 'Bảng tin', reports: 'Danh sách báo cáo',
  report: 'Gửi báo cáo', guide: 'Hướng dẫn', method: 'Phương pháp', account: 'Tài khoản', admin: 'Quản trị',
};

function parseHash(): { route: string | null; params: URLSearchParams } {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  if (!path) return { route: 'overview', params: new URLSearchParams(query || '') };
  return { route: ROUTES.indexOf(path) >= 0 ? path : null, params: new URLSearchParams(query || '') };
}

function tabFromHash(): string {
  return parseHash().route || state.tab || 'overview';
}

function navigateTo(tab: string) {
  if (ROUTES.indexOf(tab) < 0) tab = 'overview';
  if (tab === 'admin' && state.authReady && !isUserAdmin()) {
    toast('Khu vực quản trị chỉ dành cho tài khoản Admin.', 'warn');
    tab = 'account';
  }
  if (parseHash().route === tab) activateTab(tab);
  else location.hash = '#/' + tab;
}

function activateTab(tab: string, skipScroll = false) {
  if (ROUTES.indexOf(tab) < 0) tab = 'overview';
  if (tab === 'admin' && !isUserAdmin()) {
    // Before Firebase Auth has answered we cannot know the role yet: show the
    // gate and re-check once auth is ready (deep links to #/admin used to
    // fall back to the overview forever).
    if (state.authReady) {
      tab = 'account';
      history.replaceState(null, '', '#/account');
    }
  }
  state.tab = tab;
  const navActive = NAV_PARENT[tab] || tab;
  ROUTES.forEach((t) => {
    const panel = $('#panel-' + t);
    if (panel) { const active = t === tab; panel.hidden = !active; panel.classList.toggle('is-active', active); }
  });
  NAV_TABS.forEach((t) => {
    const btn = $('#tab-' + t);
    if (!btn) return;
    const active = t === navActive;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.tabIndex = active ? 0 : -1;
  });
  document.title = (ROUTE_TITLES[tab] || 'Tổng quan') + ' · Anh Sơn SafeMap';
  renderHeaderAuth();

  if (tab === 'map') {
    initMainMap();
    setMapView(state.mapView);
    renderShelters();
    setTimeout(() => { if (mapCore.main) mapCore.main.invalidateSize(); }, 180);
  } else if (tab === 'report') {
    initPickerMap();
    if (state.draft) {
      syncDraftToForm();
      updatePickerMarker();
      if (mapCore.picker) mapCore.picker.setView([state.draft.lat, state.draft.lng], 14);
    }
    setTimeout(() => { if (mapCore.picker) mapCore.picker.invalidateSize(); }, 180);
    renderReportAuthGate();
    renderFormSummary();
  } else if (tab === 'reports') {
    const q = parseHash().params.get('q');
    if (q != null) {
      state.filters = { status: 'all', type: 'all', q };
      const input = $<HTMLInputElement>('#reportSearch');
      if (input) input.value = q;
      const typeSel = $<HTMLSelectElement>('#typeFilter');
      if (typeSel) typeSel.value = 'all';
    }
    renderReportList();
  } else if (tab === 'account') {
    renderAccountView();
  } else if (tab === 'admin') {
    renderAdmin();
  } else if (tab === 'forecast') {
    renderRiskViews();
    renderChart();
    renderSimControls();
  } else if (tab === 'feed') {
    renderLiveFeed();
    renderNotifyToggle();
  } else if (tab === 'guide') {
    renderKit();
  } else if (tab === 'overview') {
    renderRiskViews();
    renderHotspots();
    renderHomeFeed();
  }
  if (!skipScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function initTabs() {
  const tablist = $('.tablist');
  if (tablist) {
    tablist.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest('.tabbtn');
      if (btn) navigateTo(btn.getAttribute('data-tab') || 'overview');
    });
    // Arrow-key navigation between tabs (WAI-ARIA tabs pattern)
    tablist.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key !== 'ArrowRight' && ke.key !== 'ArrowLeft') return;
      const btns = $$<HTMLButtonElement>('.tabbtn').filter((b) => !b.hidden);
      const idx = btns.indexOf(document.activeElement as HTMLButtonElement);
      if (idx < 0) return;
      const next = btns[(idx + (ke.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length];
      next.focus();
      navigateTo(next.getAttribute('data-tab') || 'overview');
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-7]$/.test(e.key)) {
      const visible = NAV_TABS.filter((t) => { const b = $('#tab-' + t); return b && !b.hidden; });
      const target = visible[parseInt(e.key, 10) - 1];
      if (target) { e.preventDefault(); navigateTo(target); }
    }
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (e.key === '/' && !e.altKey && !e.ctrlKey && !e.metaKey && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      e.preventDefault();
      navigateTo('reports');
      setTimeout(() => { const s = $<HTMLInputElement>('#reportSearch'); if (s) s.focus(); }, 160);
    }
  });
  window.addEventListener('hashchange', () => {
    // Non-route anchors such as the skip link (#main) must not change the page.
    const { route } = parseHash();
    if (route) activateTab(route);
  });
}

function tickClock() {
  const now = new Date();
  const timeEl = $('#clockTime'), dateEl = $('#clockDate');
  try {
    if (timeEl) timeEl.textContent = now.toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    if (dateEl) dateEl.textContent = now.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' });
  } catch {
    if (timeEl) timeEl.textContent = now.toLocaleTimeString('vi-VN');
    if (dateEl) dateEl.textContent = now.toLocaleDateString('vi-VN');
  }
}

function updateOnlineStatus() {
  const online = navigator.onLine !== false;
  const dot = $('#onlineDot'), text = $('#onlineText');
  if (dot) dot.className = 'dot ' + (online ? 'on' : 'off');
  if (text) text.textContent = online ? 'Trực tuyến' : 'Ngoại tuyến';
}

function renderPendingBadges() {
  const n = countByStatus('pending');
  ['headerPending', 'navPending'].forEach((id) => {
    const el = $('#' + id);
    if (el) { el.textContent = String(n); el.hidden = n === 0; }
  });
  const pill = $('#formPendingPill');
  if (pill) pill.innerHTML = icon('i-clock') + n + ' chờ duyệt';
  const statPending = $('#statPending');
  if (statPending) statPending.textContent = String(n);
}

/* ---------- Report Form ---------- */
function selectedType() { const el = $<HTMLInputElement>('input[name="incident"]:checked'); return el ? el.value : ''; }
function selectedSeverity() { const el = $<HTMLInputElement>('input[name="severity"]:checked'); return (el ? el.value : 'medium') as 'low' | 'medium' | 'high'; }
function formTerrain() { const sel = $<HTMLSelectElement>('#terrainSelect'); const v = sel ? Number(sel.value) : NaN; return TERRAIN[v] ? v : 4; }

function renderFormSummary() {
  const terrainKey = formTerrain();
  const risk = computeRisk({ terrainW: (TERRAIN[terrainKey] || TERRAIN[4]).w });
  const lvl = risk.level;
  const set = (sel: string, val: string) => { const el = $(sel); if (el) el.textContent = val; };
  set('#formRiskR', num(risk.R, 1));
  set('#formRiskLabel', lvl.label);
  set('#formRiskHint', 'Mưa 24h ' + num(risk.rain24, 1) + ' mm · địa hình ' + (TERRAIN[terrainKey] || TERRAIN[4]).label);
  const type = selectedType();
  set('#formSummaryType', type ? (TYPES[type] || TYPES.khac).label : 'Chưa chọn');
  set('#formSummarySeverity', SEVERITY[selectedSeverity()] || 'Trung bình');
  set('#formSummaryTerrain', (TERRAIN[terrainKey] || TERRAIN[4]).label + ' (W=' + (TERRAIN[terrainKey] || TERRAIN[4]).w + ')');
  const lat = $<HTMLInputElement>('#rLat'), lng = $<HTMLInputElement>('#rLng');
  const latV = lat ? parseCoord(lat.value) : NaN, lngV = lng ? parseCoord(lng.value) : NaN;
  if (isFinite(latV) && isFinite(lngV)) set('#formSummaryCoords', fmtCoord(latV, lngV));
  else if (state.draft) set('#formSummaryCoords', fmtCoord(state.draft.lat, state.draft.lng));
  else set('#formSummaryCoords', 'Chưa chọn — dùng trạm');
  const draftState = $('#reportDraftState');
  if (draftState) {
    const hasPoint = !!(state.draft || (isFinite(latV) && isFinite(lngV)));
    draftState.innerHTML = icon('i-pin') + (hasPoint ? 'Đã chọn vị trí' : 'Chưa chọn vị trí');
  }
}

/** Typed coordinates override any earlier map/GPS selection (previously ignored). */
function handleManualCoords() {
  const latV = parseCoord($<HTMLInputElement>('#rLat')?.value);
  const lngV = parseCoord($<HTMLInputElement>('#rLng')?.value);
  if (isFinite(latV) && isFinite(lngV) && Math.abs(latV) <= 90 && Math.abs(lngV) <= 180) {
    state.draft = { lat: latV, lng: lngV, from: 'manual' };
    if (mapCore.picker) { updatePickerMarker(); mapCore.picker.setView([latV, lngV], Math.max(mapCore.picker.getZoom(), 14)); }
    if (mapCore.main) updateDraftMarker(mapCore.main);
    setGpsStatus('Dùng tọa độ nhập tay ' + fmtCoord(latV, lngV) + '.', 'ok');
  } else if (state.draft && state.draft.from === 'manual') {
    state.draft = null;
    setGpsStatus('Tọa độ chưa hợp lệ (ví dụ 18,93250 và 105,07640).', 'warn');
  }
  renderFormSummary();
}

function getGps() {
  const btn = $<HTMLButtonElement>('#gpsBtn');
  if (!navigator.geolocation) {
    setGpsStatus('Trình duyệt không hỗ trợ GPS. Hãy chọn vị trí trên bản đồ.', 'warn');
    return;
  }
  const restore = () => {
    if (!btn) return;
    btn.disabled = false;
    btn.classList.remove('is-loading');
    btn.innerHTML = icon('i-gps') + 'Lấy vị trí GPS';
  };
  if (btn) { btn.disabled = true; btn.classList.add('is-loading'); btn.innerHTML = icon('i-gps', 'spin') + 'Đang định vị…'; }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude, lng = pos.coords.longitude;
      setDraft(lat, lng, 'gps');
      if (mapCore.picker) mapCore.picker.setView([lat, lng], 16);
      if (mapCore.main) { mapCore.main.setView([lat, lng], 15); updateDraftMarker(mapCore.main); }
      setGpsStatus('Đã lấy vị trí GPS ' + fmtCoord(lat, lng) + ' (sai số ±' + Math.round(pos.coords.accuracy || 0) + ' m).', 'ok');
      toast('Đã lấy vị trí GPS thành công.', 'ok');
      restore();
    },
    (err) => {
      const msg = err?.code === 1 ? 'Bạn đã từ chối quyền vị trí.' : 'Không xác định được vị trí GPS.';
      setGpsStatus(msg + ' Hãy chọn trực tiếp trên bản đồ.', 'warn');
      toast(msg, 'warn', 4800);
      restore();
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 20000 }
  );
}

function compressImageToDataUrl(file: File): Promise<{ dataUrl: string; width: number; height: number; bytes: number }> {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) { reject(new Error('Tệp không phải ảnh hợp lệ.')); return; }
    if (file.size > 15 * 1024 * 1024) { reject(new Error('Ảnh quá lớn (trên 15 MB).')); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        const scale = Math.min(1, CONFIG.photoMax / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw; canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, tw, th);
        ctx.drawImage(img, 0, 0, tw, th);
        URL.revokeObjectURL(url);
        const dataUrl = canvas.toDataURL('image/jpeg', CONFIG.photoQuality);
        const bytes = Math.round((dataUrl.length * 3) / 4);
        resolve({ dataUrl, width: tw, height: th, bytes });
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Không đọc được tệp ảnh.')); };
    img.src = url;
  });
}

function setPhotoPreview(dataUrl: string | null, meta?: { width: number; height: number; bytes: number } | null) {
  const img = $<HTMLImageElement>('#photoPreview');
  const remove = $('#removePhoto');
  state.photoDataUrl = dataUrl;
  state.photoMeta = meta || null;
  if (!dataUrl) {
    if (img) { img.removeAttribute('src'); img.classList.remove('has-photo'); }
    if (remove) remove.hidden = true;
    return;
  }
  if (img) { img.src = dataUrl; img.classList.add('has-photo'); }
  if (remove) remove.hidden = false;
}

async function handlePhotoFile(file: File) {
  try {
    toast('Đang nén ảnh…', 'ok', 1800);
    const out = await compressImageToDataUrl(file);
    setPhotoPreview(out.dataUrl, { width: out.width, height: out.height, bytes: out.bytes });
    toast('Đã nén ảnh còn ~' + Math.round(out.bytes / 1024) + ' KB (' + out.width + '×' + out.height + ').', 'ok');
  } catch (err) {
    toast((err as Error).message || 'Không xử lý được ảnh.', 'err');
  } finally {
    const input = $<HTMLInputElement>('#photoInput');
    if (input) input.value = '';
  }
}

function formMessage(text: string, ok = false) {
  const el = $('#formMsg');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('ok', ok);
}

function resetReportForm(keepSuccess = false, skipNativeReset = false) {
  const form = $<HTMLFormElement>('#reportForm');
  if (form && !skipNativeReset) form.reset();
  setPhotoPreview(null);
  clearDraft(false);
  state.draft = null;
  const count = $('#descCount');
  if (count) count.textContent = '0';
  formMessage('');
  if (!keepSuccess && $('#formSuccess')) $('#formSuccess')!.hidden = true;
  const terrain = $<HTMLSelectElement>('#terrainSelect');
  if (terrain) terrain.value = '4';
  setGpsStatus('Bấm trên bản đồ nhỏ hoặc dùng GPS. Nếu bỏ trống, hệ thống dùng vị trí trạm quan trắc.', '');
  if (mapCore.picker) mapCore.picker.setView([BASE.lat, BASE.lng], 14);
  renderFormSummary();
}

async function submitReport(e: Event) {
  e.preventDefault();
  if (!state.user) {
    formMessage('Vui lòng đăng nhập trong tab Tài khoản trước khi gửi báo cáo lên Cloud Firestore.');
    navigateTo('account');
    return;
  }
  const btn = $<HTMLButtonElement>('#submitBtn');
  if (btn && btn.disabled) return;
  formMessage('');
  if ($('#formSuccess')) $('#formSuccess')!.hidden = true;

  const type = selectedType();
  if (!type) { formMessage('Vui lòng chọn loại sự cố ở bước 2.'); return; }
  const desc = ($<HTMLTextAreaElement>('#descInput')?.value || '').trim();
  if (desc.length < 10) { formMessage('Vui lòng mô tả hiện trường ít nhất 10 ký tự.'); return; }
  const consent = $<HTMLInputElement>('#consentCheck');
  if (consent && !consent.checked) { formMessage('Vui lòng đánh dấu xác nhận thông tin trung thực.'); return; }

  const latInput = parseCoord($<HTMLInputElement>('#rLat')?.value);
  const lngInput = parseCoord($<HTMLInputElement>('#rLng')?.value);
  let lat: number, lng: number, usedDefault = false;
  if (state.draft && isFinite(state.draft.lat) && isFinite(state.draft.lng)) {
    lat = state.draft.lat; lng = state.draft.lng;
  } else if (isFinite(latInput) && isFinite(lngInput)) {
    lat = latInput; lng = lngInput;
  } else {
    lat = BASE.lat; lng = BASE.lng; usedDefault = true;
  }

  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) { formMessage('Tọa độ không hợp lệ.'); return; }

  // Duplicate warning: same incident type within ~200 m during the last 24 h.
  const cutoff = Date.now() - CONFIG.communityWindowMs;
  const dup = state.reports.find((r) => r.status !== 'rejected' && r.type === type &&
    new Date(r.createdAt).getTime() >= cutoff &&
    distanceM(lat, lng, Number(r.lat), Number(r.lng)) <= CONFIG.duplicateRadiusM);
  if (dup) {
    const go = await confirmDialog({
      title: 'Có thể trùng báo cáo đã có',
      text: 'Đã có báo cáo "' + (dup.locationName || TYPES[dup.type]?.label || '') + '" (' + dup.code + ', ' + timeAgo(dup.createdAt) +
        ') cùng loại, cách khoảng ' + fmtDistance(distanceM(lat, lng, Number(dup.lat), Number(dup.lng))) + '. Vẫn gửi báo cáo mới?',
      okLabel: 'Vẫn gửi',
      safe: true,
    });
    if (!go) return;
  }

  const terrainKey = formTerrain();
  const phone = ($<HTMLInputElement>('#reporterPhone')?.value || '').trim().slice(0, 20);
  if (btn) { btn.disabled = true; btn.innerHTML = icon('i-refresh', 'spin') + 'Đang lưu lên Firestore…'; }

  try {
    const now = new Date();
    const risk = computeRisk({ terrainW: (TERRAIN[terrainKey] || TERRAIN[4]).w });
    const report: HazardReport = {
      id: uid('rep'),
      code: makeCode(now),
      authorUid: state.user.uid,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      locationName: ($<HTMLInputElement>('#locationName')?.value || '').trim().slice(0, 80),
      type,
      terrain: Number(terrainKey) || 4,
      severity: selectedSeverity(),
      desc: desc.slice(0, 500),
      reporterName: ($<HTMLInputElement>('#reporterName')?.value || state.user.displayName || '').trim().slice(0, 60),
      reporterPhone: '', // stored privately in reportContacts/{id}
      status: 'pending',
      R: risk.R,
      wRain: risk.wRain,
      wTerrain: risk.wTerrain,
      wCommunity: risk.wCommunity,
      rainTotal: risk.rain24,
      rainMax: risk.maxIntensity,
      weatherAt: state.weather ? state.weather.fetchedAt : null,
      weatherSource: state.weather ? state.weather.source : 'none',
      photoDataUrl: state.photoDataUrl,
      photoBytes: state.photoMeta?.bytes || null,
      photoWidth: state.photoMeta?.width || null,
      photoHeight: state.photoMeta?.height || null,
      demo: false,
      source: 'community',
      usedDefaultPoint: usedDefault,
      verifiedAt: null,
      verifiedBy: null,
      rejectedAt: null,
      rejectReason: '',
    };

    await saveReportToFirestore(report);
    if (phone) {
      await saveReportContact(report.id, state.user.uid, phone).catch(() => {
        toast('Báo cáo đã lưu nhưng chưa lưu được số điện thoại (kiểm tra Firestore Rules).', 'warn');
      });
    }
    await logAudit('submit', 'Gửi báo cáo ' + report.code + ' · ' + (report.locationName || fmtCoord(lat, lng)), report.id);

    if ($('#formSuccess')) {
      $('#formSuccess')!.hidden = false;
      $('#successTitle')!.textContent = 'Đã lưu báo cáo ' + report.code + ' lên Cloud Firestore';
      $('#successText')!.textContent = 'Dữ liệu đã đồng bộ thời gian thực trên mọi tab. Trạng thái: Chờ xác thực.';
    }
    toast('Đã lưu báo cáo <b>' + esc(report.code) + '</b> lên Cloud Firestore.', 'ok', 5000);
    resetReportForm(true);
  } catch (err) {
    formMessage('Không lưu được báo cáo: ' + (err as Error).message);
    toast('Lỗi lưu Firestore: ' + esc((err as Error).message), 'err');
  } finally {
    if (btn) {
      btn.disabled = !state.user;
      btn.innerHTML = icon('i-pin') + 'Gửi báo cáo &amp; ghim lên bản đồ';
    }
  }
}

/* ================= 9. REPORT LIST ================= */
function filteredReports() {
  const f = state.filters;
  const q = (f.q || '').trim().toLowerCase();
  return state.reports.filter((r) => {
    if (f.status !== 'all' && r.status !== f.status) return false;
    if (f.type !== 'all' && r.type !== f.type) return false;
    if (q) {
      const hay = [r.code, r.locationName, r.desc, r.reporterName, (TYPES[r.type] || TYPES.khac).label, STATUS[r.status]].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  });
}

function statusBadge(status: string) {
  const ico = status === 'verified' ? 'i-check-circle' : status === 'rejected' ? 'i-x' : 'i-clock';
  return '<span class="status-badge ' + esc(status) + '">' + icon(ico) + esc(STATUS[status] || status) + '</span>';
}

function reportItemHtml(r: HazardReport) {
  const type = TYPES[r.type] || TYPES.khac;
  const isOwner = !!(state.user && r.authorUid === state.user.uid);
  const canDelete = isUserAdmin() || isOwner;
  let mainActions = '';
  if (r.photoDataUrl) {
    mainActions += '<button type="button" class="icon-btn" data-act="photo" data-id="' + esc(r.id) + '" title="Xem ảnh">' + icon('i-camera') + '</button>';
  }
  mainActions += '<button type="button" class="icon-btn" data-act="locate" data-id="' + esc(r.id) + '" title="Xem trên bản đồ">' + icon('i-pin') + '</button>';
  mainActions += '<button type="button" class="icon-btn" data-act="copy" data-id="' + esc(r.id) + '" title="Sao chép liên kết báo cáo">' + icon('i-copy') + '</button>';
  if (isUserAdmin()) {
    mainActions += '<button type="button" class="icon-btn" data-act="phone" data-id="' + esc(r.id) + '" title="Xem số điện thoại người gửi">' + icon('i-phone') + '</button>';
  }
  if (isUserAdmin() && r.status === 'pending') {
    mainActions += '<button type="button" class="icon-btn" data-act="verify" data-id="' + esc(r.id) + '" title="Xác thực">' + icon('i-check') + '</button>' +
      '<button type="button" class="icon-btn danger" data-act="reject" data-id="' + esc(r.id) + '" title="Từ chối">' + icon('i-x') + '</button>';
  }
  if (canDelete) {
    mainActions += '<button type="button" class="icon-btn danger" data-act="delete" data-id="' + esc(r.id) + '" title="Xóa báo cáo">' + icon('i-trash') + '</button>';
  }

  return '<article class="report-item ' + (r.status === 'rejected' ? 'is-rejected' : '') + '">' +
    '<div class="report-thumb">' +
    (r.photoDataUrl ? '<img src="' + esc(r.photoDataUrl) + '" alt="Ảnh hiện trường" loading="lazy">' : icon(type.icon)) +
    '<span class="rt-r">' + num(Number(r.R) || 0, 1) + '</span></div>' +
    '<div class="report-main">' +
    '<div class="report-title"><b>' + esc(r.locationName || type.label) + '</b><span class="code">' + esc(r.code || '') + '</span>' +
    (r.demo ? '<span class="pill pill-demo">Mẫu</span>' : '') +
    (isOwner ? '<span class="pill pill-info">Của bạn</span>' : '') + '</div>' +
    '<p class="report-desc">' + esc(r.desc || 'Không có mô tả.') + '</p>' +
    '<div class="report-meta">' +
    '<span>' + icon(type.icon) + esc(type.short) + '</span>' +
    '<span>' + icon('i-mountain') + esc((TERRAIN[Number(r.terrain)] || TERRAIN[4]).label) + '</span>' +
    '<span>' + icon('i-warning') + esc(SEVERITY[r.severity] || 'Trung bình') + '</span>' +
    '<span>' + icon('i-pin') + esc(fmtCoord(Number(r.lat), Number(r.lng))) + '</span>' +
    '<span>' + icon('i-clock') + esc(timeAgo(r.createdAt)) + '</span>' +
    '</div></div>' +
    '<div class="report-side">' + statusBadge(r.status) +
    '<div class="report-actions">' + mainActions + '</div></div></article>';
}

function renderReportList() {
  const list = filteredReports();
  const total = state.reports.length;
  const pending = countByStatus('pending');
  const verified = countByStatus('verified');
  const rejected = countByStatus('rejected');

  const set = (sel: string, val: string | number) => { const el = $(sel); if (el) el.textContent = String(val); };
  set('#statTotal', total);
  set('#statPending', pending);
  set('#statVerified', verifiedWithinWindow().length);
  set('#statRejected', rejected);
  set('#countAll', total);
  set('#countPending', pending);
  set('#countVerified', verified);
  set('#countRejected', rejected);
  if ($('#printDate')) $('#printDate')!.textContent = new Date().toLocaleDateString('vi-VN');

  $$('.status-tab').forEach((b) => {
    const active = b.getAttribute('data-status') === state.filters.status;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  const host = $('#reportList');
  if (!host) return;
  if (state.reportsLoading) {
    host.innerHTML = '<div style="padding:16px" class="skeleton-stack"><div class="skeleton-card"></div><div class="skeleton-card"></div></div>';
    return;
  }

  const shown = list.slice(0, state.listLimit);
  if (!list.length) {
    host.innerHTML = '<div class="report-empty"><span class="re-ico">' + icon('i-search') + '</span>' +
      '<b>Chưa có báo cáo phù hợp</b><span>Thử đổi bộ lọc hoặc gửi báo cáo mới lên Cloud Firestore.</span></div>';
  } else {
    host.innerHTML = shown.map(reportItemHtml).join('');
  }
  set('#listCount', 'Đang hiển thị ' + shown.length + ' / ' + list.length + ' báo cáo');
  const more = $('#loadMore');
  if (more) more.hidden = shown.length >= list.length;
}

async function handleReportAction(btn: Element) {
  const act = btn.getAttribute('data-act');
  const id = btn.getAttribute('data-id');
  const r = state.reports.find((x) => x.id === id);
  if (!r) return;
  if (act === 'photo') {
    if (r.photoDataUrl) openPhotoDialog(r.photoDataUrl, r.locationName + ' · ' + fmtDateTime(r.createdAt));
  } else if (act === 'locate') {
    focusReportOnMap(r.id);
  } else if (act === 'copy') {
    const link = location.origin + location.pathname + '#/reports?q=' + encodeURIComponent(r.code);
    try {
      await navigator.clipboard.writeText(link);
      toast('Đã sao chép liên kết báo cáo <b>' + esc(r.code) + '</b>.', 'ok');
    } catch {
      window.prompt('Sao chép liên kết báo cáo:', link);
    }
  } else if (act === 'phone') {
    try {
      const phone = (await getReportContact(r.id)) || r.reporterPhone;
      if (phone) toast('SĐT người gửi ' + esc(r.code) + ': <a href="tel:' + esc(phone) + '"><b>' + esc(phone) + '</b></a>', 'ok', 9000);
      else toast('Người gửi không để lại số điện thoại.', 'warn');
    } catch (err) {
      toast('Không đọc được số điện thoại: ' + esc((err as Error).message), 'err');
    }
  } else if (act === 'verify') {
    await verifyReport(r);
  } else if (act === 'reject') {
    openRejectDialog(r);
  } else if (act === 'delete') {
    await deleteReport(r);
  }
}

/* ================= 10. ADMIN & DATA TOOLS ================= */
const AUDIT_LABELS: Record<string, string> = {
  submit: 'Gửi báo cáo', verify: 'Xác thực', reject: 'Từ chối', delete: 'Xóa báo cáo',
  export: 'Xuất dữ liệu', 'demo-seed': 'Tạo dữ liệu mẫu', 'demo-clear': 'Xóa dữ liệu mẫu',
  'live-post': 'Phát tin trực tiếp', 'profile-save': 'Cập nhật hồ sơ an toàn', 'kit-save': 'Cập nhật túi sơ tán',
};

function renderAdmin() {
  const gate = $('#adminGate');
  const panel = $('#adminPanel');
  const admin = isUserAdmin();

  if (gate) gate.hidden = admin;
  if (panel) panel.hidden = !admin;

  const pill = $('#adminStatusPill');
  if (pill) {
    pill.className = 'pill ' + (admin ? 'pill-safe' : 'pill-watch');
    pill.innerHTML = icon(admin ? 'i-unlock' : 'i-lock') + (admin ? 'Quyền Quản trị (Admin)' : 'Chỉ dành cho Quản trị viên');
  }
  const verifyAllBtn = $<HTMLButtonElement>('#verifyAllBtn');
  if (verifyAllBtn) verifyAllBtn.disabled = !admin;

  renderDbStatus();
  if (admin) {
    renderAdminStats();
    renderPendingList();
    renderAdminAudit();
    renderDbHealth();
  }
}

function renderAdminStats() {
  const set = (sel: string, val: number) => { const el = $(sel); if (el) el.textContent = String(val); };
  set('#adminStatPending', countByStatus('pending'));
  set('#adminStatVerified', countByStatus('verified'));
  set('#adminStatRejected', countByStatus('rejected'));
  set('#adminStatPhotos', state.reports.filter((r) => !!r.photoDataUrl).length);
}

function renderPendingList() {
  const host = $('#pendingList');
  if (!host) return;
  const list = pendingReports();
  const admin = isUserAdmin();
  if (!list.length) {
    host.innerHTML = '<div class="pending-empty">' + icon('i-check-circle') + '<div>Hàng đợi kiểm duyệt đang trống.</div></div>';
    return;
  }
  host.innerHTML = list.map((r) => {
    const type = TYPES[r.type] || TYPES.khac;
    const isOwner = !!(state.user && r.authorUid === state.user.uid);
    return '<div class="pending-item">' +
      '<div class="pi-main">' +
      '<div class="pi-head"><b>' + esc(r.locationName || type.label) + '</b><span class="code">' + esc(r.code) + '</span>' +
      (r.demo ? '<span class="pill pill-demo">Mẫu</span>' : '') + '</div>' +
      '<p class="pi-desc">' + esc(r.desc) + '</p>' +
      '<div class="pi-meta"><span>' + icon(type.icon) + esc(type.label) + '</span><span>' + icon('i-clock') + esc(timeAgo(r.createdAt)) + '</span></div></div>' +
      '<div class="pi-actions">' +
      (r.photoDataUrl ? '<button class="btn btn-ghost btn-xs" type="button" data-act="photo" data-id="' + esc(r.id) + '">Xem ảnh</button>' : '') +
      (admin ? '<button class="btn btn-ghost btn-xs" type="button" data-act="locate" data-id="' + esc(r.id) + '">Bản đồ</button>' : '') +
      (admin ? '<button class="btn btn-ghost btn-xs" type="button" data-act="phone" data-id="' + esc(r.id) + '">SĐT</button>' : '') +
      (admin ? '<button class="btn btn-primary btn-xs" type="button" data-act="verify" data-id="' + esc(r.id) + '">Xác thực</button>' : '') +
      (admin ? '<button class="btn btn-outline btn-xs" type="button" data-act="reject" data-id="' + esc(r.id) + '">Từ chối</button>' : '') +
      ((admin || isOwner) ? '<button class="btn btn-ghost btn-xs" type="button" data-act="delete" data-id="' + esc(r.id) + '">Xóa</button>' : '') +
      '</div></div>';
  }).join('');
}

function renderAdminAudit() {
  const host = $('#adminAuditList');
  if (!host) return;
  if (!state.audit.length) {
    host.innerHTML = '<div class="audit-empty">Chưa có nhật ký Firestore nào.</div>';
    return;
  }
  host.innerHTML = '<ul class="audit-list">' + state.audit.slice(0, 10).map((a) => {
    const cls = a.action === 'verify' ? 'verify' : a.action === 'reject' || a.action === 'delete' ? 'reject' : '';
    return '<li class="audit-item"><span class="audit-dot ' + cls + '"></span>' +
      '<span class="audit-body"><b>' + esc(AUDIT_LABELS[a.action] || a.action) + '</b>' +
      '<span>' + esc(a.detail) + '</span>' +
      '<span>' + esc(fmtDateTime(a.ts)) + ' · ' + esc(a.actor) + '</span></span></li>';
  }).join('') + '</ul>';
}

function renderDbHealth() {
  const fb = getFirebaseStatus();
  const set = (sel: string, val: string) => { const el = $(sel); if (el) el.textContent = val; };
  set('#dbName', fb.projectId);
  set('#dbMode', 'Cloud Firestore');
  set('#dbReports', String(state.reports.length));
  set('#dbPhotos', String(state.reports.filter((r) => !!r.photoDataUrl).length));
  set('#dbBytes', String(state.liveFeed.length) + ' tin live');
  set('#dbPersist', fb.appCheck === 'enabled' ? 'App Check: Bật' : 'App Check: Chờ key');
  const pill = $('#dbModePill');
  if (pill) pill.textContent = state.firestoreStatus === 'live' ? 'Realtime Live' : 'Kiểm tra';
}

async function verifyReport(r: HazardReport) {
  if (!isUserAdmin()) { toast('Chỉ tài khoản có role "admin" trong Firestore mới được xác thực báo cáo.', 'warn'); return; }
  const now = new Date().toISOString();
  try {
    await updateReportStatusInFirestore(r.id, {
      status: 'verified',
      verifiedAt: now,
      verifiedBy: state.user?.uid || 'admin',
      rejectedAt: null,
      rejectReason: '',
      updatedAt: now,
    });
    await logAudit('verify', 'Xác thực báo cáo ' + r.code, r.id);
    toast('Đã xác thực báo cáo <b>' + esc(r.code) + '</b>.', 'ok');
  } catch (err) {
    toast('Lỗi xác thực (kiểm tra Firestore Rules): ' + esc((err as Error).message), 'err');
  }
}

function openRejectDialog(r: HazardReport) {
  if (!isUserAdmin()) { toast('Chỉ tài khoản admin mới được từ chối báo cáo.', 'warn'); return; }
  state.rejectTarget = r;
  const reason = $<HTMLTextAreaElement>('#rejectReason');
  if (reason) reason.value = '';
  const dlg = $<HTMLDialogElement>('#rejectDialog');
  if (dlg && typeof dlg.showModal === 'function') dlg.showModal();
}

async function submitReject(e: Event) {
  e.preventDefault();
  const r = state.rejectTarget;
  const reason = ($<HTMLTextAreaElement>('#rejectReason')?.value || '').trim();
  if (!r) return;
  if (reason.length < 8) {
    if ($('#rejectMsg')) $('#rejectMsg')!.textContent = 'Vui lòng nhập lý do từ chối (ít nhất 8 ký tự).';
    return;
  }
  const dlg = $<HTMLDialogElement>('#rejectDialog');
  if (dlg && dlg.open) dlg.close();
  state.rejectTarget = null;
  const now = new Date().toISOString();
  try {
    await updateReportStatusInFirestore(r.id, {
      status: 'rejected',
      rejectedAt: now,
      rejectReason: reason.slice(0, 240),
      verifiedAt: null,
      updatedAt: now,
    });
    await logAudit('reject', 'Từ chối ' + r.code + ': ' + reason, r.id);
    toast('Đã từ chối báo cáo.', 'ok');
  } catch (err) {
    toast('Không từ chối được: ' + esc((err as Error).message), 'err');
  }
}

async function verifyAllPending() {
  if (!isUserAdmin()) { toast('Cần quyền Admin trong Firestore để xác thực hàng loạt.', 'warn'); return; }
  const list = pendingReports();
  if (!list.length) { toast('Không có báo cáo chờ xác thực.', 'warn'); return; }
  const ok = await confirmDialog({ title: 'Xác thực tất cả', text: 'Xác thực ' + list.length + ' báo cáo đang chờ?', okLabel: 'Xác thực', safe: true });
  if (!ok) return;
  const now = new Date().toISOString();
  let done = 0;
  try {
    for (const r of list) {
      await updateReportStatusInFirestore(r.id, { status: 'verified', verifiedAt: now, verifiedBy: state.user?.uid || 'admin', rejectedAt: null, rejectReason: '', updatedAt: now });
      done++;
    }
    toast('Đã xác thực ' + done + ' báo cáo.', 'ok');
  } catch (err) {
    toast('Đã xác thực ' + done + '/' + list.length + ' báo cáo, lỗi: ' + esc((err as Error).message), 'err');
  }
  if (done) await logAudit('verify', 'Xác thực hàng loạt ' + done + ' báo cáo', 'batch');
}

async function deleteReport(r: HazardReport) {
  const isOwner = !!(state.user && r.authorUid === state.user.uid);
  if (!isOwner && !isUserAdmin()) { toast('Bạn chỉ có thể xóa báo cáo do chính bạn tạo.', 'warn'); return; }
  const ok = await confirmDialog({ title: 'Xóa báo cáo khỏi Firestore', text: 'Xóa vĩnh viễn báo cáo ' + r.code + '?', okLabel: 'Xóa vĩnh viễn' });
  if (!ok) return;
  try {
    await deleteReportFromFirestore(r.id);
    await deleteReportContact(r.id);
    await logAudit('delete', 'Xóa báo cáo ' + r.code, r.id);
    toast('Đã xóa báo cáo khỏi Firestore.', 'ok');
  } catch (err) {
    toast('Không xóa được: ' + esc((err as Error).message), 'err');
  }
}

async function seedDemo() {
  if (!state.user || !isUserAdmin()) { toast('Chỉ Admin mới được tạo dữ liệu mẫu.', 'warn'); return; }
  const existing = new Set(state.reports.filter((r) => r.demo).map((r) => r.type + '|' + r.locationName));
  let added = 0;
  try {
    for (const d of DEMO_REPORTS) {
      if (existing.has(d.type + '|' + d.locationName)) continue;
      const created = new Date(Date.now() - d.hoursAgo * 3600 * 1000);
      const risk = computeRisk({ terrainW: (TERRAIN[d.terrain] || TERRAIN[4]).w });
      const report: HazardReport = {
        id: uid('demo'),
        code: makeCode(created),
        authorUid: state.user.uid,
        createdAt: created.toISOString(),
        updatedAt: created.toISOString(),
        lat: d.lat,
        lng: d.lng,
        locationName: d.locationName,
        type: d.type,
        terrain: d.terrain,
        severity: d.severity,
        desc: d.desc,
        reporterName: 'Dữ liệu khảo sát mẫu',
        reporterPhone: '',
        status: d.status,
        R: risk.R,
        wRain: risk.wRain,
        wTerrain: risk.wTerrain,
        wCommunity: risk.wCommunity,
        rainTotal: risk.rain24,
        rainMax: risk.maxIntensity,
        weatherAt: state.weather ? state.weather.fetchedAt : null,
        weatherSource: state.weather ? state.weather.source : 'fallback',
        photoDataUrl: null,
        demo: true,
        source: 'demo',
        usedDefaultPoint: false,
        verifiedAt: d.status === 'verified' ? created.toISOString() : null,
        verifiedBy: d.status === 'verified' ? 'demo' : null,
        rejectedAt: d.status === 'rejected' ? created.toISOString() : null,
        rejectReason: d.status === 'rejected' ? 'Dữ liệu mẫu minh họa.' : '',
      };
      await saveReportToFirestore(report);
      added++;
    }
    await logAudit('demo-seed', 'Tạo ' + added + ' báo cáo mẫu trên Firestore', 'demo');
    toast(added ? 'Đã thêm ' + added + ' báo cáo mẫu vào Cloud Firestore.' : 'Dữ liệu mẫu đã tồn tại.', 'ok');
  } catch (err) {
    toast('Không tạo được dữ liệu mẫu: ' + esc((err as Error).message), 'err');
  }
}

async function clearDemoData() {
  if (!isUserAdmin()) { toast('Chỉ Admin mới được xóa dữ liệu mẫu.', 'warn'); return; }
  const demos = state.reports.filter((r) => r.demo && (isUserAdmin() || r.authorUid === state.user?.uid));
  if (!demos.length) { toast('Không có dữ liệu mẫu thuộc quyền xóa của bạn.', 'warn'); return; }
  const ok = await confirmDialog({ title: 'Xóa dữ liệu mẫu', text: 'Xóa ' + demos.length + ' báo cáo mẫu khỏi Firestore?', okLabel: 'Xóa dữ liệu mẫu' });
  if (!ok) return;
  let done = 0;
  try {
    for (const r of demos) { await deleteReportFromFirestore(r.id); done++; }
    toast('Đã xóa ' + done + ' báo cáo mẫu.', 'ok');
  } catch (err) {
    toast('Đã xóa ' + done + '/' + demos.length + ', lỗi: ' + esc((err as Error).message), 'err');
  }
  if (done) await logAudit('demo-clear', 'Xóa ' + done + ' báo cáo mẫu', 'demo');
}

function downloadText(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function exportJson() {
  if (!isUserAdmin()) { toast('Chỉ Admin mới được xuất dữ liệu.', 'warn'); return; }
  const payload = {
    format: 'anhson-safemap-firestore-export',
    exportedAt: new Date().toISOString(),
    reports: state.reports,
    liveAnnouncements: state.liveFeed,
  };
  downloadText(JSON.stringify(payload, null, 2), 'anhson-safemap-' + new Date().toISOString().slice(0, 10) + '.json', 'application/json;charset=utf-8');
  logAudit('export', 'Xuất JSON ' + state.reports.length + ' báo cáo', 'backup');
  toast('Đã xuất JSON dữ liệu Firestore.', 'ok');
}

function exportCsv() {
  if (!isUserAdmin()) { toast('Chỉ Admin mới được xuất dữ liệu.', 'warn'); return; }
  const csvCell = (v: unknown) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const head = ['Mã', 'Thời gian', 'Vĩ độ', 'Kinh độ', 'Địa điểm', 'Loại', 'Mức độ', 'Địa hình', 'R', 'Mưa 24h (mm)', 'Trạng thái', 'Lý do từ chối', 'Người gửi', 'Mô tả'];
  const lines = [head.map(csvCell).join(',')];
  state.reports.forEach((r) => {
    lines.push([r.code, fmtDateTime(r.createdAt), r.lat, r.lng, r.locationName, (TYPES[r.type] || TYPES.khac).label,
      SEVERITY[r.severity] || r.severity, (TERRAIN[Number(r.terrain)] || TERRAIN[4]).label, r.R, r.rainTotal,
      STATUS[r.status] || r.status, r.rejectReason, r.reporterName, r.desc].map(csvCell).join(','));
  });
  downloadText('\ufeff' + lines.join('\r\n'), 'anhson-bao-cao-' + new Date().toISOString().slice(0, 10) + '.csv', 'text/csv;charset=utf-8');
  logAudit('export', 'Xuất CSV ' + state.reports.length + ' báo cáo', 'backup');
  toast('Đã xuất CSV.', 'ok');
}

/* ================= 10b. EVACUATION KIT CHECKLIST ================= */
function renderKit() {
  const host = $('#kitList');
  if (!host) return;
  const done = new Set(state.kit);
  host.innerHTML = KIT_ITEMS.map((it) =>
    '<label class="kit-item' + (done.has(it.key) ? ' is-done' : '') + '"><input type="checkbox" data-kit="' + esc(it.key) + '"' +
    (done.has(it.key) ? ' checked' : '') + '><span>' + esc(it.label) + '</span></label>'
  ).join('');
  const n = KIT_ITEMS.filter((it) => done.has(it.key)).length;
  const prog = $('#kitProgress');
  if (prog) {
    prog.textContent = n + '/' + KIT_ITEMS.length;
    prog.className = 'pill ' + (n === KIT_ITEMS.length ? 'pill-safe' : n >= KIT_ITEMS.length / 2 ? 'pill-watch' : 'pill-danger');
  }
  const bar = $<HTMLElement>('#kitBar');
  if (bar) bar.style.width = Math.round((n / KIT_ITEMS.length) * 100) + '%';
  const hint = $('#kitHint');
  if (hint) {
    hint.textContent = !state.user
      ? 'Đánh dấu những thứ đã chuẩn bị. Đăng nhập và lưu hồ sơ an toàn để giữ lại tiến độ trên mọi thiết bị.'
      : !state.memberProfile
        ? 'Hãy lưu "Hồ sơ an toàn" trong trang Tài khoản một lần để tiến độ này được lưu lại.'
        : 'Tiến độ được lưu tự động vào hồ sơ an toàn riêng tư của bạn.';
  }
}

function toggleKitItem(key: string, on: boolean) {
  const set = new Set(state.kit);
  if (on) set.add(key); else set.delete(key);
  state.kit = KIT_ITEMS.map((x) => x.key).filter((k) => set.has(k));
  renderKit();
  if (!state.user || !state.memberProfile) return;
  if (kitSaveTimer) clearTimeout(kitSaveTimer);
  const uidNow = state.user.uid;
  kitSaveTimer = setTimeout(() => {
    saveEvacuationChecklist(uidNow, state.kit)
      .then(() => logAudit('kit-save', 'Túi sơ tán ' + state.kit.length + '/' + KIT_ITEMS.length, uidNow))
      .catch((err) => toast('Không lưu được tiến độ túi sơ tán: ' + esc((err as Error).message), 'err'));
  }, 700);
}

/* ================= 11. EVENT BINDINGS & REAL-TIME BOOT ================= */
function renderSimControls() {
  const rain = $<HTMLInputElement>('#simRain'), intensity = $<HTMLInputElement>('#simIntensity'), terrain = $<HTMLSelectElement>('#simTerrain');
  if (rain) rain.value = String(state.sim.rain);
  if (intensity) intensity.value = String(state.sim.intensity);
  if (terrain) terrain.value = String(state.sim.terrain);
  if ($('#simRainOut')) $('#simRainOut')!.textContent = state.sim.rain + ' mm';
  if ($('#simIntensityOut')) $('#simIntensityOut')!.textContent = state.sim.intensity + ' mm/h';
  const enable = $<HTMLInputElement>('#simEnable');
  if (enable) enable.checked = state.sim.on;
  const statePill = $('#simState');
  if (statePill) statePill.textContent = state.sim.on ? 'Đang mô phỏng' : 'Đang dùng dự báo';
  if ($('.sim-card')) $('.sim-card')!.classList.toggle('is-active', state.sim.on);
  if ($('#simBadge')) $('#simBadge')!.hidden = !state.sim.on;
}

function attachEvents() {
  $('#refreshWeather')?.addEventListener('click', () => initWeather(true));
  $('#areaTerrain')?.addEventListener('change', (e) => {
    const v = Number((e.target as HTMLSelectElement).value);
    state.areaTerrain = TERRAIN[v] ? v : 7;
    renderRiskViews();
  });
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  window.addEventListener('resize', () => { if (mapCore.main) mapCore.main.invalidateSize(); if (mapCore.picker) mapCore.picker.invalidateSize(); });

  /* Auth tabs & forms */
  $$('.auth-tab').forEach((b) => {
    b.addEventListener('click', () => setAuthTab((b.getAttribute('data-authtab') as 'login' | 'signup') || 'login'));
  });

  $('#loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $<HTMLButtonElement>('#loginSubmitBtn');
    const email = $<HTMLInputElement>('#loginEmail')?.value || '';
    const password = $<HTMLInputElement>('#loginPassword')?.value || '';
    showInlineAlert('#authFormMsg', '');
    if (btn) { btn.disabled = true; btn.innerHTML = icon('i-refresh', 'spin') + 'Đang đăng nhập…'; }
    try {
      await signInWithEmail({ email, password });
      toast('Đăng nhập thành công!', 'ok');
    } catch (err) {
      showInlineAlert('#authFormMsg', (err as Error).message, 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = icon('i-unlock') + 'Đăng nhập'; }
    }
  });

  $('#signupForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $<HTMLButtonElement>('#signupSubmitBtn');
    const displayName = $<HTMLInputElement>('#signupName')?.value || '';
    const email = $<HTMLInputElement>('#signupEmail')?.value || '';
    const password = $<HTMLInputElement>('#signupPassword')?.value || '';
    const safetyGoal = $<HTMLInputElement>('#signupGoal')?.value || '';
    const homeArea = $<HTMLInputElement>('#signupArea')?.value || '';
    showInlineAlert('#authFormMsg', '');
    if (btn) { btn.disabled = true; btn.innerHTML = icon('i-refresh', 'spin') + 'Đang tạo tài khoản…'; }
    try {
      await signUpWithEmail({ email, password, displayName, safetyGoal, homeArea });
      toast('Đăng ký thành công! Hồ sơ users/{uid} đã được tạo trên Firestore.', 'ok', 5000);
    } catch (err) {
      showInlineAlert('#authFormMsg', (err as Error).message, 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = icon('i-shield') + 'Tạo tài khoản &amp; Bắt đầu'; }
    }
  });

  $('#dashLogoutBtn')?.addEventListener('click', handleSignOut);

  /* Protected Member Safety Profile Form */
  $('#memberProfileForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const btn = $<HTMLButtonElement>('#mpSaveBtn');
    const displayName = $<HTMLInputElement>('#mpDisplayName')?.value || '';
    const communeZone = $<HTMLInputElement>('#mpZone')?.value || '';
    const preparednessLevel = ($<HTMLSelectElement>('#mpPlan')?.value || 'co-ban') as MemberSafetyProfile['preparednessLevel'];
    const terrainType = (Number($<HTMLSelectElement>('#mpTerrain')?.value) || 7) as 2 | 4 | 7 | 9;
    const alertGoal = $<HTMLInputElement>('#mpGoal')?.value || '';
    const preferredCheckWindow = $<HTMLInputElement>('#mpWindow')?.value || '';
    const householdCount = Number($<HTMLInputElement>('#mpHousehold')?.value) || 1;
    const notes = $<HTMLTextAreaElement>('#mpNotes')?.value || '';

    showInlineAlert('#memberProfileMsg', '');
    if (displayName.trim().length < 2 || communeZone.trim().length < 2) {
      showInlineAlert('#memberProfileMsg', 'Vui lòng nhập đầy đủ Tên hiển thị và Khu vực sinh sống.', 'err');
      return;
    }
    if (btn) { btn.disabled = true; btn.innerHTML = icon('i-refresh', 'spin') + 'Đang lưu Firestore…'; }
    try {
      await saveMemberSafetyProfile(
        state.user.uid,
        { displayName, communeZone, preparednessLevel, terrainType, alertGoal, preferredCheckWindow, householdCount, notes },
        !state.memberProfile
      );
      state.areaTerrain = terrainType;
      renderRiskViews();
      await logAudit('profile-save', 'Cập nhật hồ sơ an toàn tại ' + communeZone, state.user.uid);
      showInlineAlert('#memberProfileMsg', 'Đã lưu hồ sơ vào Cloud Firestore (memberSafetyProfiles/' + state.user.uid.slice(0, 8) + '…). Hãy thử tải lại trang (F5) để kiểm chứng dữ liệu bền vững!', 'ok');
      toast('Đã lưu hồ sơ an toàn lên Firestore.', 'ok');
    } catch (err) {
      showInlineAlert('#memberProfileMsg', 'Lỗi khi lưu: ' + (err as Error).message, 'err');
      toast('Không lưu được hồ sơ.', 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = icon('i-check') + 'Lưu hồ sơ lên Firestore'; }
    }
  });

  /* Real-time Live Feed Form & Actions */
  $('#liveComposeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) { navigateTo('account'); return; }
    const btn = $<HTMLButtonElement>('#liveSubmitBtn');
    const zone = ($<HTMLInputElement>('#liveZone')?.value || '').trim() || 'Anh Sơn';
    const level = ($<HTMLSelectElement>('#liveLevel')?.value || 'watch') as 'safe' | 'watch' | 'danger';
    const msgEl = $<HTMLTextAreaElement>('#liveMessage');
    const message = (msgEl?.value || '').trim();
    if (message.length < 5) {
      showInlineAlert('#liveFormMsg', 'Nội dung tin trực tiếp cần ít nhất 5 ký tự.', 'err');
      return;
    }
    showInlineAlert('#liveFormMsg', '');
    if (btn) { btn.disabled = true; btn.innerHTML = icon('i-refresh', 'spin') + 'Đang phát tin…'; }
    try {
      if (state.editingLiveId) {
        await updateLiveAnnouncement(state.editingLiveId, { message, level });
        state.editingLiveId = null;
        toast('Đã cập nhật tin trực tiếp theo thời gian thực.', 'ok');
      } else {
        await publishLiveAnnouncement({
          authorUid: state.user.uid,
          authorName: state.memberProfile?.displayName || state.user.displayName || state.user.email || 'Thành viên',
          zone,
          level,
          message,
        });
        await logAudit('live-post', 'Phát tin trực tiếp tại ' + zone, 'live');
        toast('Đã phát tin trực tiếp lên Firestore!', 'ok');
      }
      if (msgEl) msgEl.value = '';
      if ($('#liveCancelEditBtn')) $('#liveCancelEditBtn')!.hidden = true;
    } catch (err) {
      showInlineAlert('#liveFormMsg', 'Lỗi Firestore: ' + (err as Error).message, 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = icon('i-send') + (state.editingLiveId ? 'Cập nhật tin' : 'Phát tin trực tiếp'); }
    }
  });

  $('#liveCancelEditBtn')?.addEventListener('click', () => {
    state.editingLiveId = null;
    if ($<HTMLTextAreaElement>('#liveMessage')) $<HTMLTextAreaElement>('#liveMessage')!.value = '';
    if ($('#liveCancelEditBtn')) $('#liveCancelEditBtn')!.hidden = true;
    if ($('#liveSubmitBtn')) $('#liveSubmitBtn')!.innerHTML = icon('i-send') + 'Phát tin trực tiếp';
  });

  $('#liveFeedList')?.addEventListener('click', async (e) => {
    const editBtn = (e.target as Element).closest('[data-live-edit]');
    if (editBtn) {
      const id = editBtn.getAttribute('data-live-edit');
      const item = state.liveFeed.find((x) => x.id === id);
      if (!item) return;
      state.editingLiveId = item.id;
      if ($<HTMLInputElement>('#liveZone')) $<HTMLInputElement>('#liveZone')!.value = item.zone;
      if ($<HTMLSelectElement>('#liveLevel')) $<HTMLSelectElement>('#liveLevel')!.value = item.level;
      if ($<HTMLTextAreaElement>('#liveMessage')) { $<HTMLTextAreaElement>('#liveMessage')!.value = item.message; $<HTMLTextAreaElement>('#liveMessage')!.focus(); }
      if ($('#liveCancelEditBtn')) $('#liveCancelEditBtn')!.hidden = false;
      if ($('#liveSubmitBtn')) $('#liveSubmitBtn')!.innerHTML = icon('i-check') + 'Cập nhật tin';
      return;
    }
    const delBtn = (e.target as Element).closest('[data-live-del]');
    if (delBtn) {
      const id = delBtn.getAttribute('data-live-del');
      if (!id) return;
      const ok = await confirmDialog({ title: 'Xóa tin trực tiếp', text: 'Xóa bản tin này khỏi luồng Firestore Live?', okLabel: 'Xóa' });
      if (!ok) return;
      try {
        await deleteLiveAnnouncement(id);
        toast('Đã xóa tin trực tiếp.', 'ok');
      } catch (err) {
        toast('Không xóa được: ' + esc((err as Error).message), 'err');
      }
    }
  });

  /* Live feed filter & notifications */
  $('#feedFilter')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('[data-level]');
    if (!b) return;
    state.feedFilter = (b.getAttribute('data-level') || 'all') as typeof state.feedFilter;
    renderLiveFeed();
  });
  $('#notifyToggle')?.addEventListener('click', toggleNotify);

  /* Home hotspots → focus on map */
  $('#hotspotList')?.addEventListener('click', (e) => {
    const a = (e.target as Element).closest('[data-focus-report]');
    if (!a) return;
    e.preventDefault();
    focusReportOnMap(a.getAttribute('data-focus-report') || '');
  });

  /* Shelters */
  $('#shelterGpsBtn')?.addEventListener('click', locateForShelters);
  $('#shelterList')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('[data-fly-point]');
    if (b) flyToSurveyPoint(b.getAttribute('data-fly-point') || '');
  });

  /* Evacuation kit */
  $('#kitList')?.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (input && input.matches('[data-kit]')) toggleKitItem(input.getAttribute('data-kit') || '', input.checked);
  });

  /* Back to top (was a link to the overview page) */
  $('#toTop')?.addEventListener('click', (e) => {
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    $<HTMLElement>('#main')?.focus({ preventScroll: true });
  });

  /* Simulation */
  $('#simEnable')?.addEventListener('change', (e) => {
    state.sim.on = (e.target as HTMLInputElement).checked;
    renderSimControls(); renderRiskViews();
  });
  $('#simRain')?.addEventListener('input', (e) => {
    state.sim.rain = Number((e.target as HTMLInputElement).value);
    renderSimControls(); renderRiskViews();
  });
  $('#simIntensity')?.addEventListener('input', (e) => {
    state.sim.intensity = Number((e.target as HTMLInputElement).value);
    renderSimControls(); renderRiskViews();
  });
  $('#simTerrain')?.addEventListener('change', (e) => {
    state.sim.terrain = Number((e.target as HTMLSelectElement).value) || 7;
    renderSimControls(); renderRiskViews();
  });
  $('.sim-presets')?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest('[data-preset]');
    if (!btn) return;
    const map: Record<string, [number, number]> = { light: [20, 3], medium: [120, 25], heavy: [180, 40], extreme: [280, 58] };
    const vals = map[btn.getAttribute('data-preset') || 'medium'] || map.medium;
    state.sim.rain = vals[0]; state.sim.intensity = vals[1]; state.sim.on = true;
    $$('.sim-presets button').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderSimControls(); renderRiskViews();
  });
  $('#simReset')?.addEventListener('click', () => {
    state.sim = { on: false, rain: 120, intensity: 25, terrain: 7 };
    renderSimControls(); renderRiskViews();
  });

  /* Map & Windy */
  $$('.map-switch-btn').forEach((b) => b.addEventListener('click', () => setMapView(b.getAttribute('data-mapview') || 'field')));
  $$('#baseSwitcher button').forEach((b) => b.addEventListener('click', () => switchBase(b.getAttribute('data-base') || 'street')));
  $$('#windyLayers button').forEach((b) => b.addEventListener('click', () => {
    state.windyOverlay = b.getAttribute('data-overlay') || 'rain';
    $$('#windyLayers button').forEach((x) => x.classList.toggle('is-active', x === b));
    if (state.mapView === 'windy') ensureWindy();
  }));
  $('#windyProduct')?.addEventListener('change', (e) => {
    state.windyProduct = (e.target as HTMLSelectElement).value || 'ecmwf';
    if (state.mapView === 'windy') ensureWindy();
  });
  $('#mapFitBtn')?.addEventListener('click', fitMap);
  $('#mapFullscreenBtn')?.addEventListener('click', toggleFullscreenMap);
  $('#layerDock')?.addEventListener('change', (e) => {
    const input = (e.target as Element).closest('input[data-layer]') as HTMLInputElement | null;
    if (input) toggleLayer(input.getAttribute('data-layer') || '', input.checked);
  });
  $('#useDraftBtn')?.addEventListener('click', syncDraftToForm);
  $('#clearDraftBtn')?.addEventListener('click', () => clearDraft(false));
  $('#mapHotspotList')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('[data-fly-report]');
    if (b) focusReportOnMap(b.getAttribute('data-fly-report') || '');
  });

  /* Report Form */
  const form = $('#reportForm');
  if (form) {
    form.addEventListener('submit', submitReport);
    form.addEventListener('reset', () => setTimeout(() => resetReportForm(true, true), 0));
    form.addEventListener('change', (e) => {
      if ((e.target as Element).matches('input[name="incident"],input[name="severity"],#terrainSelect')) renderFormSummary();
    });
    form.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' && (ke.ctrlKey || ke.metaKey)) {
        e.preventDefault();
        (form as HTMLFormElement).requestSubmit();
      }
    });
  }
  ['#rLat', '#rLng'].forEach((sel) => $(sel)?.addEventListener('input', handleManualCoords));
  $('#gpsBtn')?.addEventListener('click', getGps);
  $('#clearPointBtn')?.addEventListener('click', () => clearDraft(false));
  $('#photoInput')?.addEventListener('change', (e) => {
    const inp = e.target as HTMLInputElement;
    if (inp.files && inp.files[0]) handlePhotoFile(inp.files[0]);
  });
  $('#removePhoto')?.addEventListener('click', () => setPhotoPreview(null));
  $('#descInput')?.addEventListener('input', (e) => {
    if ($('#descCount')) $('#descCount')!.textContent = String((e.target as HTMLTextAreaElement).value.length);
  });
  $('#successMapBtn')?.addEventListener('click', () => navigateTo('map'));
  $('#successNewBtn')?.addEventListener('click', () => resetReportForm(false));

  /* Reports List */
  $('.status-tabs')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('[data-status]');
    if (!b) return;
    state.filters.status = b.getAttribute('data-status') || 'all';
    state.listLimit = CONFIG.pageSize;
    renderReportList();
  });
  $('#typeFilter')?.addEventListener('change', (e) => {
    state.filters.type = (e.target as HTMLSelectElement).value;
    state.listLimit = CONFIG.pageSize;
    renderReportList();
  });
  $('#reportSearch')?.addEventListener('input', (e) => {
    state.filters.q = (e.target as HTMLInputElement).value;
    state.listLimit = CONFIG.pageSize;
    renderReportList();
  });
  $('#loadMore')?.addEventListener('click', () => { state.listLimit += CONFIG.pageSize; renderReportList(); });
  $('#reportList')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('[data-act]');
    if (b) handleReportAction(b);
  });
  ['#printBtn', '#printBtn2'].forEach((sel) => $(sel)?.addEventListener('click', () => window.print()));

  /* Admin & Data Tools */
  $('#verifyAllBtn')?.addEventListener('click', verifyAllPending);
  $('#pendingList')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('[data-act]');
    if (b) handleReportAction(b);
  });
  $('#rejectForm')?.addEventListener('submit', submitReject);
  $('.reject-quick')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('[data-reason]');
    if (b && $<HTMLTextAreaElement>('#rejectReason')) $<HTMLTextAreaElement>('#rejectReason')!.value = b.getAttribute('data-reason') || '';
  });
  $('#exportJson')?.addEventListener('click', exportJson);
  $('#exportCsv')?.addEventListener('click', exportCsv);
  $('#seedDemo')?.addEventListener('click', seedDemo);
  $('#clearDemo')?.addEventListener('click', clearDemoData);
  $('#refreshWeatherCache')?.addEventListener('click', () => initWeather(true));

  /* Dialogs */
  $('#confirmCancel')?.addEventListener('click', () => settleConfirm(false));
  $('#confirmOk')?.addEventListener('click', () => settleConfirm(true));
  $$('[data-close]').forEach((b) => {
    b.addEventListener('click', () => {
      const dlg = b.closest('dialog') as HTMLDialogElement | null;
      if (dlg && dlg.open) dlg.close();
      if (dlg && dlg.id === 'rejectDialog') state.rejectTarget = null;
    });
  });
}

function startFirestoreStreams() {
  if (!isFirebaseConfigured) {
    state.firestoreStatus = 'unconfigured';
    state.reportsLoading = false;
    state.liveFeedLoading = false;
    state.liveFeedError = 'Chưa cấu hình biến môi trường VITE_FIREBASE_* trong .env.local.';
    state.authReady = true; // nothing to wait for: show the login button instead of a spinner forever
    renderHeaderAuth();
    renderReportAuthGate();
    renderAccountView();
    renderDbStatus();
    renderLiveFeed();
    renderReportList();
    renderHotspots();
    return;
  }

  // 1. Real-time community reports stream
  subscribeReports(
    (reports) => {
      state.reports = reports;
      state.reportsLoading = false;
      state.firestoreStatus = 'live';
      renderDbStatus();
      renderMapLayers();
      renderHotspots();
      renderRiskViews();
      renderReportList();
      renderPendingBadges();
      renderAdminStats();
      renderPendingList();
      renderDbHealth();
      renderMyContributions();
    },
    (err) => {
      state.reportsLoading = false;
      state.firestoreStatus = 'error';
      renderDbStatus();
      toast('Lỗi đồng bộ báo cáo Firestore: ' + esc(err.message), 'err');
    }
  );

  // 2. Real-time Live Announcements / Field Check-ins stream (YouTube 2-tab demo feature)
  subscribeLiveAnnouncements(
    (items) => {
      state.liveFeed = items;
      state.liveFeedLoading = false;
      state.liveFeedError = '';
      state.liveFeedSyncedAt = new Date().toISOString();
      state.firestoreStatus = 'live';
      detectNewDangerPosts(items);
      renderDbStatus();
      renderLiveFeed();
      renderMyContributions();
      renderDbHealth();
    },
    (err) => {
      state.liveFeedLoading = false;
      state.liveFeedError = err.message;
      renderLiveFeed();
    }
  );

  // 3. Firebase Auth persistence listener
  subscribeAuthState((user) => {
    state.authReady = true;
    state.user = user;

    if (unsubMemberProfile) { unsubMemberProfile(); unsubMemberProfile = null; }
    if (unsubUserProfile) { unsubUserProfile(); unsubUserProfile = null; }
    if (unsubAudit) { unsubAudit(); unsubAudit = null; }
    if (ensureProfileTimer) { clearTimeout(ensureProfileTimer); ensureProfileTimer = null; }
    state.userProfile = null;
    state.memberProfile = null;
    state.audit = [];

    if (!user) {
      state.memberProfileLoading = false;
      renderAfterAuthChange();
      return;
    }

    state.memberProfileLoading = true;
    renderAfterAuthChange();

    // users/{uid} — realtime, so the role shows up as soon as sign-up finishes writing it.
    let firstUserSnap = true;
    unsubUserProfile = subscribeUserProfile(
      user.uid,
      (profile) => {
        const wasAdmin = isUserAdmin();
        state.userProfile = profile;
        if (profile && isBootstrapAdminEmail(user.email) && profile.role !== 'admin') {
          ensureUserProfile(user).catch(() => { /* rules may forbid; stays member */ });
        }
        if (!profile && firstUserSnap) {
          // Give sign-up a moment to create the document, then create it ourselves if still missing.
          ensureProfileTimer = setTimeout(() => {
            if (state.user && state.user.uid === user.uid && !state.userProfile) {
              ensureUserProfile(user).catch((err) => console.warn('[SafeMap] ensureUserProfile:', err));
            }
          }, 4000);
        }
        firstUserSnap = false;
        if (isUserAdmin() && !unsubAudit) {
          startAuditStream();
        } else if (!isUserAdmin() && unsubAudit) {
          unsubAudit(); unsubAudit = null; state.audit = [];
        }
        if (wasAdmin !== isUserAdmin()) renderMapLayers();
        renderAfterAuthChange();
      },
      (err) => console.warn('[SafeMap] users/{uid} listener:', err.message)
    );

    unsubMemberProfile = subscribeMemberSafetyProfile(
      user.uid,
      (profile) => {
        state.memberProfile = profile;
        state.memberProfileLoading = false;
        if (profile && TERRAIN[profile.terrainType]) {
          state.areaTerrain = profile.terrainType;
          renderRiskViews();
        }
        if (profile && profile.checklist) state.kit = profile.checklist.slice();
        renderHeaderAuth();
        renderAccountView();
        renderLiveFeed();
        renderKit();
      },
      () => {
        state.memberProfileLoading = false;
        renderAccountView();
      }
    );
  });
}

/**
 * Admin-only audit stream. The role can appear first from the local cache
 * (pending write right after sign-up) before the server has committed it, so
 * the first attempt may be rejected by the rules: retry a few times.
 */
function startAuditStream(attempt = 0) {
  if (unsubAudit || !isUserAdmin()) return;
  unsubAudit = subscribeAuditLogs(
    (logs) => { state.audit = logs; renderAdminAudit(); },
    (err) => {
      unsubAudit = null;
      if (attempt < 5) setTimeout(() => startAuditStream(attempt + 1), 1500 * (attempt + 1));
      else console.warn('[SafeMap] audit stream:', err.message);
    }
  );
}

/** Re-render everything that depends on who is signed in. */
function renderAfterAuthChange() {
  renderHeaderAuth();
  renderReportAuthGate();
  renderAccountView();
  renderLiveFeed();
  renderReportList();
  renderAdmin();
  renderKit();
  // A deep link such as #/admin is resolved once the role is known.
  const route = parseHash().route;
  if (route && (route === 'admin' || state.tab === 'admin')) activateTab(route, true);
}

async function boot() {
  renderDbStatus();
  renderHeaderAuth();
  initTabs();
  attachEvents();
  updateOnlineStatus();
  tickClock();
  setInterval(tickClock, 1000);
  if ($('#footYear')) $('#footYear')!.textContent = String(new Date().getFullYear());
  if ($('#footUpdated')) $('#footUpdated')!.textContent = CONFIG.version + ' · bản dựng ' + (typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '—');
  renderKit();
  renderShelters();
  renderNotifyToggle();

  activateTab(tabFromHash(), true);
  startFirestoreStreams();
  await initWeather(false);
  renderSimControls();
  renderRiskViews();
  renderChart();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
