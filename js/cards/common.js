// 成就卡片渲染器共用：日期、跳脫、徽章圖形、進度文字（js/cards/*.js）
// 渲染器只讀計算結果（stats.achievements 的一筆），回傳 HTML 字串；不知道資料從哪裡來，手搓迷霧可整份複製

import { ICONS, shapeOf, badgeColors } from '../shared.js';
import { POINT_STAMPS } from '../consts.js';

const pad = n => String(n).padStart(2, '0');
// 紀錄的 time 是「當地時鐘時間當成 UTC」，一律用 getUTC*
export const fmtDate = t => { if (!t) return '—'; const d = new Date(t * 1000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 明細 id 是集點卡（百岳、鐵道）的 */
export const isPointDetail = id => Object.values(POINT_STAMPS).some(p => id.startsWith(p.prefix));
/** 明細 id 對應的集點卡說法（單位、動詞）；不是集點卡時 undefined */
export const pointStampOf = id => Object.values(POINT_STAMPS).find(p => id && id.startsWith(p.prefix));

export function badgeSvg(a) {
    // 未達成用主題色（CSS 變數，SVG 以 style 套用才吃得到 var()）
    const [color, ring] = badgeColors(a) || ['var(--c-badge-off)', 'var(--c-badge-off-ring)'];
    const [outer, inner] = shapeOf(a.group);
    const icon = ICONS[a.icon] || ICONS.star;
    return `<svg viewBox="0 0 80 80" class="ex-badge-svg" aria-hidden="true">
            <path d="${outer}" style="fill:${ring}"/><path d="${inner}" style="fill:${color}"/>
            <g transform="translate(24 24) scale(1.333)"><path d="${icon}" fill="#fff" fill-rule="evenodd" opacity="${a.done ? 1 : 0.85}"/></g>
        </svg>`;
}

export function progressText(a) {
    const p = Number.isInteger(a.progress) ? a.progress.toLocaleString() : a.progress;
    return `${p} / ${a.target.toLocaleString()}`;
}
