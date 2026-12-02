// 計算核心共用的小工具：日期、數字格式、文案模板（js/core/compute.js、js/core/judges.js）

export const DAY = 86400;

export const pad = n => String(n).padStart(2, '0');
// time 是「當地時鐘時間當成 UTC」：一律用 UTC 解讀
export const ymd = t => { const d = new Date(t * 1000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
export const md = t => { const d = new Date(t * 1000); return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
export const hm = t => { const d = new Date(t * 1000); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
export const year = t => new Date(t * 1000).getUTCFullYear();
export const fmtInt = n => n.toLocaleString('en-US');
export const fmtNum = n => Number.isInteger(n) ? fmtInt(n) : n.toLocaleString('en-US', { maximumFractionDigits: 1 });
export const minNull = (a, b) => a === null ? b : b === null ? a : Math.min(a, b);
export const maxOrNull = arr => arr.length && !arr.includes(null) ? Math.max(...arr) : null;

/** 文案模板（tools/config/achievements.php）：{代號} 換成值，數字加千分位；沒給的代號原樣保留 */
export const fill = (tpl, v) => tpl.replace(/\{(\w+)\}/g, (m, k) => v[k] === undefined ? m : typeof v[k] === 'number' ? fmtInt(v[k]) : v[k]);
