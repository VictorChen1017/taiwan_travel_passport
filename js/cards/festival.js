// 節慶與民俗活動集章卡：像素場景（依 a.scene）＋蓋到的戳章（新到舊；年份型或地點型，戳章上中下的字由計算給）

import { sceneSvg, sceneEmoji, stampTilt } from '../scenes.js';
import { fmtDate, esc } from './common.js';

export function festivalCard(a) {
    const other = a.kind === 'places' ? '其他地點' : '其他年份';
    const stamps = a.cells.map(c => `<span class="ex-fest-stamp" style="--tilt:${stampTilt(c.label)}deg"
            title="${esc(c.name || c.label + ' 年')}：${c.date ? fmtDate(c.date) : '時間不明'}${c.bottom === '✋ 手動' ? '（手動加入）' : ''}">
            ${c.top ? `<small>${esc(c.top)}</small>` : ''}<b>${esc(c.label)}</b>${c.bottom ? `<small>${esc(c.bottom)}</small>` : ''}</span>`).join('');
    return `<div class="ex-badge ex-fest done clickable" data-id="${esc(a.id)}" role="button" tabindex="0" title="${esc(a.desc)}
（點擊看明細、手動加入${other}）">
            <div class="ex-fest-scene">${sceneSvg(a.scene, 'ex-fest-svg')}
                <div class="ex-fest-title"><b>${sceneEmoji(a.scene)} ${esc(a.name)}</b><span>${esc(a.summary)}</span></div>
                <div class="ex-fest-stamps">${stamps}</div></div>
            <div class="ex-badge-desc">${esc(a.desc)}</div>
            <div class="ex-badge-more">📋 看明細・手動加入${other}</div>
        </div>`;
}
