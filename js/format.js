// 畫面共用的小工具：日期、數字格式、HTML 跳脫（成就頁、迷霧地圖、播放動畫、卡片渲染器）

export const pad = n => String(n).padStart(2, '0');
// 紀錄的 time 是「當地時鐘時間當成 UTC」，一律用 getUTC*
export const fmtDate = t => { if (!t) return '—'; const d = new Date(t * 1000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
export const fmtInt = n => Math.round(n).toLocaleString();
export const fmtPct = r => (r * 100).toFixed(r < 0.1 ? 2 : 1) + '%';
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
