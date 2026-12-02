// 徽章卡片：一般成就（里程碑、制霸、極點、旅行……）；compact＝地點類小卡片（沒有進度條，只顯示已造訪／未造訪）

import { TIER_LABEL } from '../shared.js';
import { POINT_STAMPS } from '../consts.js';
import { fmtDate, esc, badgeSvg, progressText } from './common.js';

const PLACE_GROUPS = new Set(['pole', 'island', 'landmark', 'bspot', 'nature']);   // 有小地圖的地點類

export function badgeCard(a, compact) {
    const pct = Math.min(100, a.progress / a.target * 100);
    // 有明細的卡片可點開：旅行類、已達成的，以及地點類（未造訪也能看小地圖上的位置）
    const place = PLACE_GROUPS.has(a.group);
    // 鐵道的路線制霸未達成也能點開（看該線哪些站還沒到）
    const clickable = a.detail && (a.group === 'travel' || a.done || place || !!POINT_STAMPS[a.group]);
    const status = compact
        ? (a.done ? `<div class="ex-badge-date">🗓 ${a.date ? fmtDate(a.date) : '時間不明'}</div>` : '<div class="ex-badge-prog"><span>尚未造訪</span></div>')
        : a.done
            ? `<div class="ex-badge-date">🗓 ${a.date ? fmtDate(a.date) + ' 達成' : '已達成（時間不明）'}</div>`
            : `<div class="ex-badge-prog"><div class="ex-bar"><div class="ex-bar-fill" style="width:${pct.toFixed(1)}%"></div></div><span>${progressText(a)}</span></div>`;
    return `<div class="ex-badge${a.done ? ' done' : ''}${compact ? ' compact' : ''}${clickable ? ' clickable' : ''}"
            ${clickable ? `data-id="${esc(a.id)}" role="button" tabindex="0"` : ''}
            title="${esc(a.desc)}${a.note ? '\n' + esc(a.note) : ''}${clickable ? '\n（點擊看明細）' : ''}">
            ${badgeSvg(a)}
            <div class="ex-badge-name">${esc(a.name)}${a.tier ? `<span class="ex-tier t-${a.tier}">${TIER_LABEL[a.tier]}</span>` : ''}</div>
            <div class="ex-badge-desc">${esc(a.desc)}</div>
            ${status}
            ${a.note && !compact ? `<div class="ex-badge-note">${esc(a.note)}</div>` : ''}
            ${clickable ? `<div class="ex-badge-more">${place && !a.done ? '🗺 看地點' : '📋 看明細'}</div>` : ''}
        </div>`;
}
