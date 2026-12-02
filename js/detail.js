// 成就明細彈窗：表格（可依日期／數量排序）、小地圖（Leaflet）、手動紀錄的加入與刪除（移植說明 §7-1 第三階段）
//
// 用法：
//   const detail = createDetail({
//       loadDetail: id => Promise<明細>,          // 護照：Worker 的 detail；手搓迷霧：explore_stats.php?type=detail
//       manual,                                  // { list, item, add, remove }，沒有時不顯示手動加入／刪除
//       getAchievement: id => 成就,              // 目前計算結果裡的那一筆（標題、說明）
//       otherModalOpen: () => bool,              // 關閉時，另一個彈窗還開著就不解除捲動鎖定
//   });
//   detail.open(id, focus, pick)   focus：[緯度, 經度]（地圖以該點為中心）；pick：集點卡格子編號（手動加入直接帶入）
//   detail.reset()                 重新計算後清掉快取
//   detail.reopen()                明細開著時用新結果重開（保留捲動位置）
//   detail.redrawMap()             切換主題時重畫地圖標記
// 所需套件：Leaflet（沒有載入時不顯示地圖）

import { TILE } from './tiles.js';
import { POINT_STAMPS } from './consts.js';
import { esc, isPointDetail, pointStampOf } from './cards/common.js';
import { openAddForm, openPicker, submitAddForm, deleteManual } from './manual-form.js';

const themeColor = name => window.photoTheme ? window.photoTheme.color(name) : '';
// focus：有的話以該點為中心、縮放到 FOCUS_ZOOM，並打開該點的提示
const FOCUS_ZOOM = 10;

export function createDetail({ loadDetail, manual = null, getAchievement, otherModalOpen = () => false }) {
    let dmodal = null;
    const detailCache = new Map();
    // 地點類成就的小地圖：地點範圍（圓圈或界線）＋在此的紀錄位置（最多 500 筆）
    let dmap = null, dmapLayer = null;

    function build() {
        dmodal = document.createElement('div');
        dmodal.className = 'ex-modal ex-dmodal';
        dmodal.hidden = true;
        dmodal.innerHTML = `
            <div class="ex-modal-box ex-dmodal-box" role="dialog" aria-modal="true" aria-labelledby="ex-dmodal-title">
                <div class="ex-modal-head">
                    <span id="ex-dmodal-title" class="ex-modal-title"></span>
                    <span class="ex-modal-hint ex-dmodal-desc"></span>
                    <span class="ex-modal-tools">
                        <span class="ex-seg ex-dmodal-sort">
                            <button type="button" data-sort="date">依日期</button>
                            <button type="button" data-sort="value">依數量</button>
                        </span>
                        <button type="button" data-act="close" class="ex-modal-x" title="關閉（Esc）">✕</button>
                    </span>
                </div>
                <div class="ex-dmodal-note"></div>
                <div class="ex-dmap" hidden></div>
                <div class="ex-dmodal-body"></div>
            </div>`;
        document.body.appendChild(dmodal);
        dmodal.addEventListener('click', e => {
            const t = e.target;
            if (t === dmodal || t.dataset.act === 'close') close();
            else if (t.dataset.sort && dmodal._data) { dmodal._sort = t.dataset.sort; draw(); }
            else if (t.dataset.madd && dmodal._addInfo) openAddForm(dmodal, t.closest('.ex-madd'), dmodal._addInfo);
            else if (t.dataset.mpick !== undefined) openPicker(dmodal, t.closest('.ex-madd'), dmodal._rows, (dmodal._data.id || '').startsWith(POINT_STAMPS.peak.prefix));
            else if (t.dataset.mrow !== undefined) {
                const r = dmodal._rows[+t.dataset.mrow];
                // 從搜尋選單或最上方帶入的按鈕選的：表單接在加入鈕那一列（選單本身會被 openAddForm 收掉）
                const anchor = t.closest('.ex-mpick, .ex-mpick-box') ? dmodal.querySelector('.ex-mpick-box') : t.closest('.ex-drow');
                if (r && r.add) openAddForm(dmodal, anchor, r.add);
            }
            else if (t.dataset.mdel !== undefined) deleteManual(+t.dataset.mdel, manual);
            else if (t.dataset.mok !== undefined) submitAddForm(t.closest('.ex-mform'), manual);
            else if (t.dataset.mcancel !== undefined) t.closest('.ex-mform').remove();
        });
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && !dmodal.hidden) close(); });
    }

    // pick：集點卡上點的格子編號（車站、山），「手動加入」直接帶入這一站，不用再搜尋
    async function open(id, focus = null, pick = null) {
        if (!dmodal) build();
        dmodal._pick = pick;
        const a = getAchievement(id);
        dmodal.querySelector('.ex-modal-title').textContent = `📋 ${a ? a.name : ''}`;
        dmodal.querySelector('.ex-dmodal-desc').textContent = a ? a.desc : '';
        dmodal.querySelector('.ex-dmodal-note').textContent = '';
        dmodal.querySelector('.ex-dmodal-body').innerHTML = '<div class="ex-empty">計算明細中…</div>';
        dmodal.querySelectorAll('.ex-dmodal-sort button').forEach(b => b.classList.remove('active'));
        dmodal._data = null;
        dmodal._id = id;
        dmodal.querySelector('.ex-dmap').hidden = true;
        dmodal.hidden = false;
        document.body.classList.add('ex-modal-open');
        let d = detailCache.get(id);
        if (!d) {
            try {
                d = await loadDetail(id);
            } catch (e) {
                d = { ok: false, error: '明細計算失敗' };
            }
            if (d.ok) detailCache.set(id, d);
        }
        if (dmodal._id !== id) return; // 計算期間又點了別張
        if (!d.ok) { dmodal.querySelector('.ex-dmodal-body').innerHTML = `<div class="ex-empty">❌ ${esc(d.error || '計算失敗')}</div>`; return; }
        dmodal._data = d;
        dmodal._sort = d.sort || 'date';
        draw();
        drawMap(d.geo, focus);
    }

    function draw() {
        const d = dmodal._data, key = dmodal._sort;
        dmodal.querySelectorAll('.ex-dmodal-sort button').forEach(b => b.classList.toggle('active', b.dataset.sort === key));
        // 依數量排序只對旅行類有意義（單日縣市數、單年村里數、照片數）
        dmodal.querySelector('.ex-dmodal-sort').hidden = !['road_trip', 'multi_town', 'annual', 'regular'].includes(d.id);
        dmodal.querySelector('.ex-dmodal-note').textContent = d.note || `${d.rows.length} 筆`;
        const rows = [...d.rows].sort((x, y) => y[key] - x[key] || y.date - x.date);
        const body = dmodal.querySelector('.ex-dmodal-body');
        body.classList.toggle('name-first', d.id === 'regular' || isPointDetail(d.id) || !!d.nameFirst); // 第一欄是較長的名稱（村里、山名、站名）
        body.classList.toggle('two-col', d.columns.length === 2);
        const ps = pointStampOf(d.id);
        // 手動紀錄：地點類在最下方「我有去過，手動加入！」；集點卡在未到的列旁「＋ 我去過」；手動紀錄的列可刪除
        const canManual = !!manual;
        const addBox = canManual && d.add && !(d.add.years && !d.add.years.length) ? `<div class="ex-madd">
            <button type="button" class="ex-mbtn primary" data-madd="main">✋ ${d.add.years ? '手動加入其他年份' : rows.some(r => r.hit) ? '再加一筆手動紀錄' : '我有去過，手動加入！'}</button></div>` : '';
        dmodal._addInfo = d.add || null;
        const withAct = canManual && rows.some(r => r.add || r.manual !== undefined);
        body.classList.toggle('with-act', withAct);
        if (!rows.length) { body.innerHTML = `<div class="ex-empty">${ps ? `還沒有${ps.verb}任何一${ps.unit}` : d.geo ? '還沒有在這裡的足跡' : '沒有資料'}</div>${addBox}`; return; }
        const act = (r, i) => !withAct ? '' : r.manual !== undefined
            ? `<span class="ex-dact"><button type="button" class="ex-mbtn" data-mdel="${r.manual}" title="刪除這筆手動紀錄">🗑 刪除</button></span>`
            : r.add ? `<span class="ex-dact"><button type="button" class="ex-mbtn" data-mrow="${i}">＋ 我去過</button></span>` : '<span class="ex-dact"></span>';
        dmodal._rows = rows;
        // 集點卡（車站、山）：明細最上方放「手動加入」，可搜尋未到的項目（未到的列排在最下面，不好找）
        // 從集點卡或地圖點了某個未到的站：直接帶入那一站，按下去只要選日期
        const what = ps && ps.unit === '座' ? '山' : '車站';
        const picked = dmodal._pick != null ? rows.findIndex(r => r.add && r.add.target === `${d.id}#${dmodal._pick}`) : -1;
        const pickBox = !(canManual && ps && rows.some(r => r.add)) ? ''
            : picked >= 0 ? `<div class="ex-madd ex-mpick-box">
                <button type="button" class="ex-mbtn primary" data-mrow="${picked}">✋ 手動加入「${esc(rows[picked].add.label)}」</button>
                <button type="button" class="ex-mbtn" data-mpick>選其他${what === '山' ? '山' : '站'}</button></div>`
            : `<div class="ex-madd ex-mpick-box">
                <button type="button" class="ex-mbtn primary" data-mpick>✋ 手動加入${what}</button></div>`;
        const head = `<div class="ex-drow ex-dhead">${d.columns.map(c => `<span>${esc(c)}</span>`).join('')}${withAct ? '<span class="ex-dact"></span>' : ''}</div>`;
        body.innerHTML = pickBox + head + rows.map((r, i) => {
            const cells = r.cells.map(c => `<span>${esc(c)}</span>`).join('') + act(r, i);
            if (!r.items || !r.items.length) return `<div class="ex-drow${r.hit ? '' : ' miss'}${r.manual !== undefined ? ' manual' : ''}">${cells}</div>`;
            return `<details class="ex-dfold${r.hit ? '' : ' miss'}"><summary class="ex-drow">${cells}</summary>
                <div class="ex-ditems"><small>${esc(r.items_label || '')}</small>
                ${r.items.map(x => `<span class="ex-chip on">${esc(x)}</span>`).join('')}</div></details>`;
        }).join('') + addBox;
        body.scrollTop = 0;
    }

    function drawMap(geo, focus = null) {
        const box = dmodal.querySelector('.ex-dmap');
        const L = window.L;
        if (!geo || !L) { box.hidden = true; return; }
        box.hidden = false;
        if (!dmap) {
            dmap = L.map(box, { preferCanvas: true, scrollWheelZoom: true, attributionControl: true });
            L.tileLayer(TILE.url, TILE.options).addTo(dmap);   // 圖磚設定在 js/tiles.js
            dmapLayer = L.layerGroup().addTo(dmap);
        }
        dmapLayer.clearLayers();
        const style = { color: '#ff4d1a', weight: 2, fillColor: '#ff4d1a', fillOpacity: 0.12 };
        let bounds = null, focusMarker = null;
        const extend = b => { bounds = bounds ? bounds.extend(b) : L.latLngBounds(b.getSouthWest(), b.getNorthEast()); };
        (geo.points || []).forEach(([lat, lng]) => {
            L.circle([lat, lng], { ...style, radius: geo.radius }).addTo(dmapLayer);
            L.circleMarker([lat, lng], { radius: 3, color: '#ff4d1a', weight: 2, fillOpacity: 1 }).addTo(dmapLayer);
            extend(L.latLng(lat, lng).toBounds(geo.radius * 2));
        });
        if (geo.shape) {
            const g = L.geoJSON(geo.shape, { style }).addTo(dmapLayer);
            extend(g.getBounds());
        }
        // 集點卡（百岳、鐵道）：每個點一個標記，已達成紅色、未達成灰色，滑鼠移上顯示名稱
        if (geo.marks && geo.marks.length) {
            const pts = [];
            const ps = pointStampOf(dmodal._id);
            [...geo.marks].sort((x, y) => x[3] - y[3]).forEach(([lat, lng, label, done, code]) => {
                const isFocus = focus && Math.abs(focus[0] - lat) < 1e-6 && Math.abs(focus[1] - lng) < 1e-6;
                const mk = L.circleMarker([lat, lng], isFocus
                    ? { radius: 9, color: themeColor('--c-text-strong'), weight: 2.5, fillColor: done ? '#ff4d1a' : '#9ca3af', fillOpacity: 1 }
                    : done
                    ? { radius: 6, color: '#fff', weight: 1.5, fillColor: '#ff4d1a', fillOpacity: 1 }
                    : { radius: 4, color: '#6b7280', weight: 1, fillColor: '#9ca3af', fillOpacity: 0.7 })
                    .bindTooltip(`${esc(label)}${done ? `（已${ps ? ps.verb : '達成'}）` : ''}`).addTo(dmapLayer);
                if (isFocus) focusMarker = mk;
                // 點地圖上未到的點：最上方的「手動加入」改成帶入這一站
                if (!done && code != null && manual) mk.on('click', () => { dmodal._pick = code; draw(); });
                // 對焦以本島與澎湖為準（金門、馬祖在更西邊，會把地圖拉得太遠；點位仍有畫出）
                if (lng >= 119.3) pts.push([lat, lng]);
            });
            if (pts.length) extend(L.latLngBounds(pts));
        }
        (geo.photos || []).forEach(p => {
            L.circleMarker(p, { radius: 4, color: '#fff', weight: 1, fillColor: '#2563eb', fillOpacity: 0.9 }).addTo(dmapLayer);
        });
        // 彈窗剛顯示時容器大小才確定，先更新尺寸再對焦
        dmap.invalidateSize();
        if (focus) {
            dmap.setView(focus, FOCUS_ZOOM);
            if (focusMarker) { focusMarker.bringToFront(); focusMarker.openTooltip(); }
        } else if (bounds) dmap.fitBounds(bounds, { padding: [24, 24], maxZoom: 17 });
    }

    function close() {
        dmodal.hidden = true;
        dmodal._id = null;
        // 另一個彈窗（迷霧地圖）沒開著才解除捲動鎖定
        if (!otherModalOpen()) document.body.classList.remove('ex-modal-open');
    }

    const isOpen = () => !!dmodal && !dmodal.hidden;

    return {
        open,
        reset() { detailCache.clear(); },
        /** 明細開著（例如剛手動加入或刪除）：用新結果重開同一個明細，保留捲動位置 */
        reopen() {
            if (!isOpen() || !dmodal._id) return;
            const keepScroll = dmodal.querySelector('.ex-dmodal-body').scrollTop;
            open(dmodal._id).then(() => { dmodal.querySelector('.ex-dmodal-body').scrollTop = keepScroll; });
        },
        redrawMap() { if (isOpen() && dmodal._data) drawMap(dmodal._data.geo); },
    };
}
