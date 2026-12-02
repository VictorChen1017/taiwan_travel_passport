// 成就區的畫面：依卡片樣式（display）選渲染器，組成各大類的段落與摺疊時的進度環總覽（移植說明 §7-1 第三階段）
//
// 只讀計算結果（stats.achievements），回傳 HTML 字串；事件綁定由呼叫端（js/explore.js）負責
//   badgesHtml(list, openIds)  各大類一段（<details id="ach-{group}">）；openIds＝要保持展開的段落 id
//   overviewHtml(list)         摺疊時的各大類進度環
//   groupProgress(list, g)     各大類的進度（登山、鐵道以格子計，其餘以成就數計）
// 新的卡片樣式：在 RENDERERS 加一個渲染器、在 displayOf 決定哪些成就用它

import { GROUP_LABEL, POINT_STAMPS } from '../consts.js';
import { esc } from './common.js';
import { badgeCard } from './badge.js';
import { stampCard } from './stamp.js';
import { festivalCard } from './festival.js';

const COMPACT_GROUPS = new Set(['island', 'landmark', 'bspot', 'nature']);   // 數量多的類別用小卡片

/** 卡片樣式 → 渲染器 */
export const RENDERERS = {
    badge: a => badgeCard(a),
    compact: a => badgeCard(a, true),
    stamp: stampCard,         // 集點卡（縣市制霸、百岳、鐵道）
    festival: festivalCard,   // 集章卡（節慶與民俗活動）
};

/** 一個成就用哪種卡片 */
export function displayOf(a) {
    if (a.group === 'festival') return 'festival';
    if (a.cells) return 'stamp';
    return COMPACT_GROUPS.has(a.group) ? 'compact' : 'badge';
}

const card = a => RENDERERS[displayOf(a)](a);

/** 各大類的進度（登山、鐵道以格子計，其餘以成就數計） */
export function groupProgress(list, g) {
    const items = list.filter(a => a.group === g);
    if (!items.length) return null;
    const ps = POINT_STAMPS[g];
    if (ps) {
        const cells = items.flatMap(a => a.cells || []);
        return { done: cells.filter(x => x.done).length, total: cells.length, unit: ps.unit };
    }
    return { done: items.filter(a => a.done).length, total: items.length, unit: null };
}

/** 成就徽章摺疊時的總覽：每個大類一個進度環 */
export function overviewHtml(list) {
    const r = 30, c = 2 * Math.PI * r;
    return Object.keys(GROUP_LABEL).map(g => {
        const p = groupProgress(list, g);
        if (!p) return '';
        const { done, total, unit } = p;
        const ratio = total ? done / total : 0;
        return `<span class="ex-ach-ring" data-group="${g}" title="${GROUP_LABEL[g]}：${done} / ${total}${unit ? ' ' + unit : ''}（點擊展開到這一類）">
                <svg viewBox="0 0 80 80">
                    <circle cx="40" cy="40" r="${r}" class="ex-donut-bg"/>
                    <circle cx="40" cy="40" r="${r}" class="ex-donut-fg" stroke-dasharray="${(c * ratio).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 40 40)"/>
                    <text x="40" y="45" class="ex-ach-ring-pct">${Math.round(ratio * 100)}%</text>
                </svg>
                <span class="ex-ach-ring-text"><b>${GROUP_LABEL[g]}</b>
                    <span>${done} / ${total}${unit ? ' ' + unit : ''}</span>
                    ${done >= total ? '<small class="full">✓ 全部達成</small>' : `<small>還差 ${total - done} ${unit || '個'}</small>`}</span></span>`;
    }).join('');
}

/**
 * 每個類別一段（可收合）：大標題＋達成數；有分區（section）的再分小標題；
 * 縣市制霸集點卡單獨一整列，其餘徽章置中排列；鐵道三類的路線制霸徽章放在集點卡上方
 */
export function badgesHtml(list, openIds = new Set()) {
    return Object.keys(GROUP_LABEL).map(g => {
        const items = list.filter(a => a.group === g);
        if (!items.length) return '';
        const open = openIds.has(`ach-${g}`) ? ' open' : '';
        // 段落標題（ind＝第二行的縮排，和舊版的 HTML 一字不差）
        const title = ind => `<summary class="ex-badge-group-title g-${g}">${GROUP_LABEL[g]}
${' '.repeat(ind)}<span>${items.filter(a => a.done).length} / ${items.length}</span></summary>`;
        if (items.every(a => displayOf(a) === 'festival')) {
            return `<details class="ex-badge-group" id="ach-${g}"${open}>
                    ${title(24)}
                    ${items.map(card).join('')}</details>`;
        }
        const stamps = items.filter(a => displayOf(a) === 'stamp'), cards = items.filter(a => displayOf(a) !== 'stamp');
        const sections = [...new Set(cards.map(a => a.section || ''))];
        const grids = sections.map(s => {
            const sc = cards.filter(a => (a.section || '') === s);
            const grid = `<div class="ex-badge-grid${COMPACT_GROUPS.has(g) ? ' compact' : ''}">${sc.map(card).join('')}</div>`;
            // 鐵道的「路線制霸」預設收起（常看的是下方的車站集點卡），點標題展開
            if (s === '路線制霸') {
                return `<details class="ex-route-fold"><summary class="ex-badge-sub">${esc(s)}<span>${sc.filter(a => a.done).length} / ${sc.length}</span>
                        <span class="ex-route-hint">展開</span></summary>${grid}</details>`;
            }
            return `${s ? `<div class="ex-badge-sub">${esc(s)}<span>${sc.filter(a => a.done).length} / ${sc.length}</span></div>` : ''}${grid}`;
        }).join('');
        return `<details class="ex-badge-group" id="ach-${g}"${open}>
                ${title(20)}
                ${POINT_STAMPS[g] && g !== 'peak' ? grids + stampGroups(stamps) : stampGroups(stamps) + grids}</details>`;
    }).join('');
}

// 集點卡依分區（section）加小標題（鐵道：臺鐵／阿里山林業鐵路／高鐵／捷運），標題右側是格子達成數
function stampGroups(stamps) {
    const sections = [...new Set(stamps.map(a => a.section || ''))];
    return sections.map(s => {
        const sc = stamps.filter(a => (a.section || '') === s);
        if (!s) return sc.map(card).join('');
        const cells = sc.flatMap(a => a.cells);
        const unit = POINT_STAMPS[sc[0].group]?.unit || '格';
        // 有站級的（臺鐵）加圖例：格子顏色依站級反過來，大站銅、小站金
        const legend = cells.some(c => c.tier) ? `<small class="ex-grade-legend">格子顏色：<i class="g-bronze"></i>特等／一等站
                <i class="g-silver"></i>二等站 <i class="g-gold"></i>三等／簡易／招呼站</small>` : '';
        return `<div class="ex-badge-sub">${esc(s)}<span>${cells.filter(c => c.done).length} / ${cells.length} ${unit}</span>${legend}</div>
                ${sc.map(card).join('')}`;
    }).join('');
}
