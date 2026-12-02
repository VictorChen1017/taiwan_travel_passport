// 集點卡：縣市制霸（依進度排序）；百岳、小百岳、鐵道各線車站（依編號／行車順序，點卡片看明細與地圖）

import { TIER_LABEL } from '../shared.js';
import { POINT_STAMPS } from '../consts.js';
import { fmtDate, esc, badgeSvg, progressText } from './common.js';

// 捷運、輕軌格子的路線色：一條線單色、兩條線（轉乘站）斜線雙色、三條以上灰色
function lineStyle(c) {
    if (!c.colors) return '';
    const [c1, c2] = c.colors.length > 2 ? ['#8e9aa8', '#8e9aa8'] : [c.colors[0], c.colors[1] || c.colors[0]];
    return ` style="--lc1:${c1};--lc2:${c2}"`;
}

export function stampCard(a) {
    const ps = POINT_STAMPS[a.group], peak = !!ps;
    const cells = peak ? a.cells : [...a.cells].sort((x, y) => (y.done - x.done) || (y.progress / y.target - x.progress / x.target));
    const cellHtml = c => peak
        ? `<span class="ex-stamp-cell${c.done ? ' on' : ''}${c.tier ? ' g-' + c.tier : ''}${c.colors ? ' lined' : ''}"${lineStyle(c)} data-lat="${c.lat}" data-lng="${c.lng}" data-code="${c.code}" title="${c.ele != null ? `#${c.code} ${esc(c.name)}（${Number(c.ele).toLocaleString()} m）` : esc(c.name) + (c.grade ? `（${c.grade}站）` : '') + (c.lines ? `（${c.lines.join('、')}）` : '')}：${c.done ? (c.date ? fmtDate(c.date) + ' ' + ps.verb : `已${ps.verb}（時間不明）`) : '尚未' + ps.verb}">
                <b>${esc(c.name)}</b><small>${c.done ? '✓' : '#' + c.code}</small></span>`
        : `<span class="ex-stamp-cell${c.done ? ' on' : ''}"
                title="${esc(c.name)}：${c.done ? fmtDate(c.date) + ' 制霸' : `${c.progress} / ${c.target} 鄉鎮`}">
                <b>${esc(c.name)}</b><small>${c.done ? '✓' : `${c.progress}/${c.target}`}</small></span>`;
    return `<div class="ex-badge ex-stamp${a.done ? ' done' : ''}${peak ? ' ex-stamp-peak clickable' : ''}"${peak ? ` data-id="${esc(a.id)}" role="button" tabindex="0" title="點擊看已${ps.verb}的${a.group === 'peak' ? '山' : '車站'}與地圖"` : ''}>
            <div class="ex-stamp-head">${badgeSvg({ ...a, done: a.progress > 0 })}
                <div><div class="ex-badge-name">${esc(a.name)}${a.tier ? `<span class="ex-tier t-${a.tier}">${TIER_LABEL[a.tier]}</span>` : ''}</div>
                <div class="ex-badge-desc">${esc(a.desc)}</div>
                <div class="ex-badge-prog"><span>${peak ? '已' + ps.verb : '已制霸'} ${progressText(a)}</span></div>
                ${peak ? '<div class="ex-badge-more">📋 看明細與地圖</div>' : ''}</div>
            </div>
            <div class="ex-stamp-grid">${cells.map(cellHtml).join('')}</div>
        </div>`;
}
