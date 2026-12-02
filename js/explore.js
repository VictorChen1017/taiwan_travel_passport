// 迷霧探索成就頁：探索率、每年新解鎖、最近解鎖（完整解鎖順序）、縣市鄉鎮村里明細、成就徽章區的組合與事件
// 改寫自原專案 dashboard/explore.js；資料改由計算 Worker 提供（js/core/client.js）
// 其他部分各自成檔（移植說明 §7-1 第三階段）：迷霧地圖 js/fogmap.js、播放動畫與匯出影片 js/playback.js、
// 成就卡片 js/cards/、成就明細彈窗 js/detail.js、「我去過」表單 js/manual-form.js
//
// 用法：
//   const ex = createExplore(document.getElementById('explore'), {
//       loadMap: level => Promise<{ viewBox, paths }>,   // data/map_<level>.json
//       loadDetail: id => Promise<明細>,                  // Worker 的 detail
//   });
//   ex.setData(stats);   // 計算結果（重算後再呼叫一次即可）
//   ex.jumpToGroup('peak');
//
// 與原專案的差異：不顯示照片數；每年新解鎖改為自繪 SVG（不用 Plotly）
// 所需套件：Leaflet（成就明細的小地圖；沒有載入時不顯示地圖）

import { EARLY_YEAR } from './shared.js';
import { GROUP_LABEL, UNIT_LABEL } from './consts.js';
import { fmtDate, fmtInt, fmtPct, esc } from './format.js';
import { badgesHtml, overviewHtml, groupProgress } from './cards/index.js';
import { createDetail } from './detail.js';
import { createFogMap } from './fogmap.js';

export function createExplore(root, { loadMap, loadDetail, manual: manualApi = null }) {
    // color：地圖上色 year＝首次解鎖年份、count＝制霸五色（照片張數；只在照片模式的鄉鎮、村里）
    const state = { unit: 'town', metric: 'count', color: 'year', data: null, maps: {}, idx: null };
    let built = false;
    // 迷霧地圖（小地圖、放大彈窗、播放動畫）
    const fm = createFogMap({ root, state, loadMap, manual: manualApi, fullName });

    // ---------- 資料整理 ----------

    function buildIndex(d) {
        const county = new Map(d.counties.map(c => [c.code, c]));
        const town = new Map(d.towns.map(t => [t.code, t]));
        const village = new Map(d.villages.map(v => [v.code, v]));
        return { county, town, village };
    }

    function fullName(unit, item) {
        const { county, town } = state.idx;
        if (unit === 'county') return item.name;
        if (unit === 'town') return `${county.get(item.county)?.name || ''} ${item.name}`;
        const t = town.get(item.town);
        return `${t ? county.get(t.county)?.name + ' ' + t.name : ''} ${item.name || '（無名稱）'}`;
    }

    /** 目前單位的「已解鎖項目」：[{code, name, first, area}] */
    function unlockedItems(unit) {
        const d = state.data;
        const list = unit === 'county' ? d.counties.filter(c => c.unlocked)
            : unit === 'town' ? d.towns.filter(t => t.unlocked)
                : d.villages;
        return list.map(x => ({ code: x.code, name: fullName(unit, x), first: x.first, area: x.area }));
    }

    // ---------- 版面 ----------

    function render() {
        root.innerHTML = `
            <div class="ex-start" id="ex-start" hidden>
                <div class="ex-start-text"><b>👋 還沒有任何足跡</b>
                    沒有照片或時間軸也沒關係：點下方的成就徽章或集點卡，按「<b>我有去過，手動加入！</b>」或「<b>＋ 我去過</b>」，就能記下去過的地方。</div>
                <button type="button" class="ex-start-btn" id="ex-start-go">看全部成就 ↓</button>
            </div>
            <div class="ex-head" id="ex-overview">
                <h3 class="ex-title">🌫️ 迷霧探索</h3>
                <div class="ex-seg" data-group="unit">
                    <button type="button" data-v="county">縣市</button>
                    <button type="button" data-v="town">鄉鎮</button>
                    <button type="button" data-v="village">村里</button>
                </div>
                <div class="ex-seg" data-group="metric">
                    <button type="button" data-v="count">個數</button>
                    <button type="button" data-v="area">面積</button>
                </div>
                <span class="ex-hint">有 1 筆足跡就算解鎖；首次解鎖時間取最早一筆時間正常的紀錄</span>
            </div>
            <div class="ex-grid">
                <div class="ex-card ex-mapcard" id="ex-mapcard">
                    <div class="ex-card-title">迷霧小地圖 <small id="ex-map-note"></small></div>
                    <div id="ex-legend" class="ex-legend"></div>
                    <div class="ex-mapwrap" id="ex-mapwrap" role="button" tabindex="0" aria-label="點擊放大迷霧地圖">
                        <svg id="ex-map" class="ex-map" preserveAspectRatio="xMidYMid meet"></svg>
                        <div id="ex-map-loading" class="ex-map-loading">載入地圖中…</div>
                        <div id="ex-village-open" class="ex-village-open" hidden>
                            <div class="ex-village-icon">🗺️</div>
                            <div class="ex-village-text">村里迷霧地圖</div>
                            <div class="ex-village-sub">7,975 個村里，點擊開啟大圖（可縮放、拖曳）</div>
                        </div>
                        <div id="ex-tip" class="ex-tip" hidden></div>
                        <span class="ex-zoom-hint">🔍 點擊放大</span>
                    </div>
                </div>
                <div class="ex-card ex-progress ex-card-link" id="ex-progress-card" role="button" tabindex="0" aria-label="探索率，點擊看明細">
                    <div class="ex-card-title">探索率 <small>點擊看明細 ›</small></div>
                    <div id="ex-donut" class="ex-donut"></div>
                    <div id="ex-progress-sub" class="ex-progress-sub"></div>
                </div>
                <div class="ex-card ex-recent ex-card-link" id="ex-recent-card" role="button" tabindex="0" aria-label="最近解鎖，點擊看完整解鎖順序">
                    <div class="ex-card-title">最近解鎖 <small id="ex-recent-more">點擊看完整順序 ›</small></div>
                    <ol id="ex-recent" class="ex-recent-list"></ol>
                </div>
                <div class="ex-card ex-yearly ex-card-link" id="ex-yearly-card" role="button" tabindex="0" aria-label="每年新解鎖，點擊看足跡擴張的動畫">
                    <div class="ex-card-title"><span id="ex-yearly-title">每年新解鎖</span> <small>點擊看今年的地圖動畫，點長條看那一年 ›</small></div>
                    <div id="ex-yearly" class="ex-yearly-chart"></div>
                </div>
            </div>
            <details class="ex-section" id="ex-detail-sec">
                <summary><span class="ex-section-title">📋 <span id="ex-detail-title">明細</span></span>
                    <span class="ex-section-hint">點擊展開</span></summary>
                <div id="ex-detail" class="ex-detail"></div>
                <div id="ex-dtip" class="ex-tip" hidden></div>
            </details>
            <details class="ex-section ex-badges-sec" id="ex-badges-sec">
                <summary><span class="ex-section-title">🏅 成就徽章</span>
                    <span id="ex-badge-count" class="ex-badge-count"></span>
                    <span class="ex-section-hint">點擊展開</span>
                    <!-- 摺疊時顯示各大類的解鎖進度環（展開後隱藏） -->
                    <span id="ex-ach-overview" class="ex-ach-overview"></span></summary>
                <div id="ex-badges" class="ex-badges"></div>
            </details>`;

        root.querySelectorAll('.ex-seg').forEach(seg => {
            seg.addEventListener('click', e => {
                const v = e.target.dataset && e.target.dataset.v;
                if (!v) return;
                state[seg.dataset.group] = v;
                update();
            });
        });
        root.querySelector('#ex-start-go').addEventListener('click', showBadgeOverview);
        // 探索率 → 捲到下方明細並展開（村里明細很長，不放彈窗）
        // 最近解鎖 → 完整解鎖順序彈窗；整張卡片可點（鍵盤 Enter／空白鍵也可）
        const cardLink = (id, fn) => {
            const card = root.querySelector(id);
            card.addEventListener('click', fn);
            card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
        };
        cardLink('#ex-progress-card', () => {
            const sec = root.querySelector('#ex-detail-sec');
            sec.open = true;
            sec.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
        });
        cardLink('#ex-recent-card', openOrder);
        // 每年新解鎖：點長條 → 放大地圖播放動畫（村里單位用村里，其他用鄉鎮）停在那一年；點卡片其他地方 → 停在今年（資料沒到今年就停在最後一年）
        cardLink('#ex-yearly-card', e => {
            const col = e && e.target.closest && e.target.closest('.ex-ychart-col');
            const at = col ? (col.dataset.k === 'early' ? 'early' : +col.dataset.k) : new Date().getFullYear();
            fm.openModal(false, { level: state.unit === 'village' ? 'village' : 'town', playAt: at });   // 縣市沒有動畫，改用鄉鎮
        });
        fm.bindDetailTip();
        let rt = null;
        window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => state.data && renderYearly(), 150); });
        fm.bindInline();
    }

    function update() {
        // 什麼都還沒解鎖（沒有匯入、也沒有手動紀錄）：頂端提示可以手動加入
        const d = state.data;
        root.querySelector('#ex-start').hidden = d.summary.village.unlocked > 0 || d.achievements.some(a => a.done);
        root.querySelectorAll('.ex-seg').forEach(seg => {
            seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.v === state[seg.dataset.group]));
        });
        renderProgress();
        renderRecent();
        renderYearly();
        renderDetail();
        fm.refreshDetailTip();
        fm.renderMap();
    }

    // ---------- 探索率（環形圖） ----------

    function renderProgress() {
        const s = state.data.summary[state.unit];
        const unit = UNIT_LABEL[state.unit];
        const byArea = state.metric === 'area';
        const ratio = byArea ? s.area_unlocked / s.area : s.unlocked / s.total;
        const other = byArea ? s.unlocked / s.total : s.area_unlocked / s.area;
        const r = 52, c = 2 * Math.PI * r;
        root.querySelector('#ex-donut').innerHTML = `
            <svg viewBox="0 0 140 140" class="ex-donut-svg">
                <circle cx="70" cy="70" r="${r}" class="ex-donut-bg"/>
                <circle cx="70" cy="70" r="${r}" class="ex-donut-fg"
                    stroke-dasharray="${(c * ratio).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 70 70)"/>
                <text x="70" y="68" class="ex-donut-pct">${fmtPct(ratio)}</text>
                <text x="70" y="90" class="ex-donut-label">${byArea ? '面積' : '個數'}・${unit}</text>
            </svg>`;
        root.querySelector('#ex-progress-sub').innerHTML = byArea
            ? `<b>${fmtInt(s.area_unlocked)}</b> / ${fmtInt(s.area)} km²<br><span>個數：${s.unlocked.toLocaleString()} / ${s.total.toLocaleString()} 個${unit}（${fmtPct(other)}）</span>`
            : `<b>${s.unlocked.toLocaleString()}</b> / ${s.total.toLocaleString()} 個${unit}<br><span>面積：${fmtInt(s.area_unlocked)} / ${fmtInt(s.area)} km²（${fmtPct(other)}）</span>`;
    }

    // ---------- 最近解鎖 ----------

    function renderRecent() {
        const items = unlockedItems(state.unit).filter(x => x.first).sort((a, b) => a.first - b.first);
        const recent = items.map((x, i) => ({ ...x, n: i + 1 })).reverse().slice(0, 10);
        root.querySelector('#ex-recent').innerHTML = recent.length
            ? recent.map(x => `<li><span class="ex-recent-date">${fmtDate(x.first)}</span>
                                  <span class="ex-recent-name" title="${esc(x.name)}">${esc(x.name)}</span>
                                  <span class="ex-recent-n">第 ${x.n.toLocaleString()} 個</span></li>`).join('')
            : '<li class="ex-empty">尚無資料</li>';
        const more = root.querySelector('#ex-recent-more');
        more.hidden = !items.length;
        more.textContent = `點擊看完整順序（${items.length.toLocaleString()} 個）›`;
        if (omodal && !omodal.hidden) drawOrder();
    }

    // ---------- 完整解鎖順序彈窗（最近解鎖卡片點進去；跟著縣市／鄉鎮／村里切換） ----------

    let omodal = null;

    function openOrder() {
        if (!state.data) return;
        if (!omodal) {
            omodal = document.createElement('div');
            omodal.className = 'ex-modal ex-dmodal ex-omodal';
            omodal.hidden = true;
            omodal.innerHTML = `
                <div class="ex-modal-box ex-dmodal-box" role="dialog" aria-modal="true" aria-labelledby="ex-omodal-title">
                    <div class="ex-modal-head">
                        <span id="ex-omodal-title" class="ex-modal-title"></span>
                        <span class="ex-modal-tools">
                            <button type="button" data-act="close" class="ex-modal-x" title="關閉（Esc）">✕</button>
                        </span>
                    </div>
                    <div class="ex-omodal-bar">
                        <span class="ex-seg ex-dmodal-sort" role="group" aria-label="層級">
                            <button type="button" data-unit="county">縣市</button>
                            <button type="button" data-unit="town">鄉鎮</button>
                            <button type="button" data-unit="village">村里</button>
                        </span>
                        <span class="ex-seg ex-dmodal-sort" role="group" aria-label="排序">
                            <button type="button" data-order="new">最新在上</button>
                            <button type="button" data-order="old">最早在上</button>
                        </span>
                    </div>
                    <div class="ex-dmodal-note"></div>
                    <div class="ex-dmodal-body ex-order"></div>
                </div>`;
            document.body.appendChild(omodal);
            omodal._order = 'new';
            omodal.addEventListener('click', e => {
                const t = e.target;
                if (t === omodal || t.dataset.act === 'close') closeOrder();
                else if (t.dataset.unit && t.dataset.unit !== state.unit) {
                    state.unit = t.dataset.unit;   // 和頁面上方的切換同步（update 會經 renderRecent 重畫這個彈窗）
                    update();
                    omodal.querySelector('.ex-order').scrollTop = 0;
                }
                else if (t.dataset.order && t.dataset.order !== omodal._order) {
                    omodal._order = t.dataset.order;
                    drawOrder();
                    omodal.querySelector('.ex-order').scrollTop = 0;
                }
            });
            document.addEventListener('keydown', e => { if (e.key === 'Escape' && !omodal.hidden) closeOrder(); });
        }
        omodal._order = 'new';
        drawOrder();
        omodal.hidden = false;
        document.body.classList.add('ex-modal-open');
        omodal.querySelector('.ex-order').scrollTop = 0;
        omodal.querySelector('.ex-modal-x').focus({ preventScroll: true });
    }

    function closeOrder() {
        omodal.hidden = true;
        document.body.classList.remove('ex-modal-open');
        root.querySelector('#ex-recent-card').focus({ preventScroll: true });
    }

    function drawOrder() {
        const unit = UNIT_LABEL[state.unit];
        const items = unlockedItems(state.unit).filter(x => x.first).sort((a, b) => a.first - b.first)
            .map((x, i) => ({ ...x, n: i + 1 }));
        if (omodal._order === 'new') items.reverse();
        omodal.querySelector('.ex-modal-title').textContent = `🔓 ${unit}解鎖順序`;
        omodal.querySelectorAll('[data-order]').forEach(b => b.classList.toggle('active', b.dataset.order === omodal._order));
        omodal.querySelectorAll('[data-unit]').forEach(b => b.classList.toggle('active', b.dataset.unit === state.unit));
        omodal.querySelector('.ex-dmodal-note').textContent = items.length
            ? `共 ${items.length.toLocaleString()} 個${unit}，依首次解鎖時間排列` : '';
        // 依年份分段（標題列固定在上方），每列：日期、名稱、第 N 個
        const yearOf = x => new Date(x.first * 1000).getUTCFullYear();
        const perYear = new Map();
        for (const x of items) perYear.set(yearOf(x), (perYear.get(yearOf(x)) || 0) + 1);
        let html = '', year = null;
        for (const x of items) {
            const y = yearOf(x);
            if (y !== year) {
                html += `<li class="ex-order-year">${y} 年<span>${perYear.get(y).toLocaleString()} 個</span></li>`;
                year = y;
            }
            html += `<li><span class="ex-recent-date">${fmtDate(x.first)}</span>
                <span class="ex-recent-name" title="${esc(x.name)}">${esc(x.name)}</span>
                <span class="ex-recent-n">第 ${x.n.toLocaleString()} 個</span></li>`;
        }
        omodal.querySelector('.ex-order').innerHTML = items.length
            ? `<ol class="ex-recent-list">${html}</ol>` : '<div class="ex-empty">尚無資料</div>';
    }

    // ---------- 每年新解鎖（SVG 長條＋累積折線） ----------

    function renderYearly() {
        const byArea = state.metric === 'area';
        const box = root.querySelector('#ex-yearly');
        const items = unlockedItems(state.unit).filter(x => x.first);
        const byYear = new Map();
        for (const x of items) {
            const y = new Date(x.first * 1000).getUTCFullYear();
            byYear.set(y, (byYear.get(y) || 0) + (byArea ? x.area : 1));
        }
        const years = [...byYear.keys()].sort((a, b) => a - b);
        const unitText = byArea ? 'km²' : `個${UNIT_LABEL[state.unit]}`;
        root.querySelector('#ex-yearly-title').textContent = `每年新解鎖（${unitText}）`;
        if (!years.length) { box.innerHTML = '<div class="ex-empty">尚無資料</div>'; return; }
        // 2015 年以前的零星紀錄合併成一欄，避免拉出一長串空白年份
        const early = years.filter(y => y < EARLY_YEAR).reduce((s, y) => s + byYear.get(y), 0);
        const labels = [], vals = [], keys = [];   // keys：點長條時要停的年份（early＝2015 前合併欄）
        if (early) { labels.push(`${EARLY_YEAR} 前`); vals.push(early); keys.push('early'); }
        for (let y = Math.max(years[0], EARLY_YEAR); y <= years[years.length - 1]; y++) { labels.push(String(y)); vals.push(byYear.get(y) || 0); keys.push(y); }
        let acc = 0;
        const cum = vals.map(v => (acc += v));
        const fmtV = v => v.toLocaleString(undefined, { maximumFractionDigits: byArea ? 1 : 0 });

        // 字級倍率（css/app.css 的 --fs，寬螢幕放大）：留白、高度、圖例間距一起放大
        const fs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs')) || 1;
        const W = Math.max(280, box.clientWidth || 600), H = Math.round(240 * fs);
        const m = { t: 30 * fs, r: 52 * fs, b: 28 * fs, l: 52 * fs };
        const lg = 12 * fs;   // 圖例字級
        const iw = W - m.l - m.r, ih = H - m.t - m.b;
        const nice = v => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
        const yMax = nice(Math.max(...vals)), cMax = nice(cum[cum.length - 1]);
        const bw = iw / labels.length;
        const x = i => m.l + bw * i + bw / 2;
        const yL = v => m.t + ih - v / yMax * ih, yR = v => m.t + ih - v / cMax * ih;
        const ticks = [0, 0.25, 0.5, 0.75, 1];
        const step = Math.ceil(labels.length / Math.max(1, Math.floor(iw / 44)));   // x 軸標籤太擠就隔幾個顯示
        const cFmt = v => v >= 10000 ? (v / 1000).toLocaleString() + 'k' : v.toLocaleString();
        box.innerHTML = `<svg class="ex-ychart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="每年新解鎖">
            <g class="ex-ychart-legend" transform="translate(${m.l} ${lg + 2})">
                <rect width="${lg}" height="${lg * 0.8}" y="${-lg * 0.7}" style="fill:#ff8a5c"/><text x="${lg * 1.4}">當年新解鎖</text>
                <line x1="${lg * 9}" x2="${lg * 10.5}" y1="${-lg * 0.3}" y2="${-lg * 0.3}" class="ex-ychart-line"/><text x="${lg * 10.9}">累積</text>
            </g>
            ${ticks.map(t => `<line x1="${m.l}" x2="${W - m.r}" y1="${m.t + ih - t * ih}" y2="${m.t + ih - t * ih}" class="ex-ychart-grid"/>
                <text x="${m.l - 6}" y="${m.t + ih - t * ih + 4}" text-anchor="end" class="ex-ychart-tick">${cFmt(+(yMax * t).toFixed(2))}</text>
                <text x="${W - m.r + 6}" y="${m.t + ih - t * ih + 4}" class="ex-ychart-tick">${cFmt(+(cMax * t).toFixed(2))}</text>`).join('')}
            ${vals.map((v, i) => `<g class="ex-ychart-col" data-k="${keys[i]}"><title>${labels[i]}：${fmtV(v)} ${unitText}（累積 ${fmtV(cum[i])}）・點擊看那一年的地圖動畫</title>
                <rect x="${m.l + bw * i}" y="${m.t}" width="${bw}" height="${ih}" class="ex-ychart-hit"/>
                <rect x="${(x(i) - bw * 0.36).toFixed(1)}" y="${yL(v).toFixed(1)}" width="${(bw * 0.72).toFixed(1)}" height="${(m.t + ih - yL(v)).toFixed(1)}" style="fill:#ff8a5c" rx="2"/></g>`).join('')}
            <polyline points="${cum.map((v, i) => `${x(i).toFixed(1)},${yR(v).toFixed(1)}`).join(' ')}" class="ex-ychart-line"/>
            ${cum.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${yR(v).toFixed(1)}" r="2.5" class="ex-ychart-dot"/>`).join('')}
            ${labels.map((l, i) => (i % step === 0 || i === labels.length - 1) ? `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="ex-ychart-tick">${l}</text>` : '').join('')}
        </svg>`;
    }

    // ---------- 明細 ----------

    function bar(done, total, label) {
        const r = total ? done / total : 0;
        return `<div class="ex-bar" title="${esc(label)}"><div class="ex-bar-fill${r >= 1 ? ' full' : ''}" style="width:${(r * 100).toFixed(1)}%"></div></div>
                <span class="ex-bar-text">${label}</span>`;
    }

    function renderDetail() {
        const d = state.data, byArea = state.metric === 'area';
        const el = root.querySelector('#ex-detail');
        const title = root.querySelector('#ex-detail-title');
        const countyProgress = c => byArea ? [c.town_area_unlocked, c.area] : [c.towns_unlocked, c.towns];
        const sortedCounties = [...d.counties].sort((a, b) => {
            const [x1, y1] = countyProgress(a), [x2, y2] = countyProgress(b);
            return x2 / y2 - x1 / y1 || a.code.localeCompare(b.code);
        });

        if (state.unit === 'county') {
            title.textContent = '縣市集點卡';
            el.innerHTML = `<div class="ex-table">${sortedCounties.map(c => {
                const [x, y] = countyProgress(c);
                const label = byArea ? `${fmtInt(x)} / ${fmtInt(y)} km²` : `${x} / ${y} 鄉鎮`;
                return `<div class="ex-row${c.unlocked ? '' : ' locked'}">
                    <span class="ex-row-name">${esc(c.name)}${c.towns_unlocked === c.towns ? ' <span class="ex-tag">制霸</span>' : ''}</span>
                    <span class="ex-row-date">${c.unlocked ? '首次 ' + fmtDate(c.first) : '未解鎖'}</span>
                    ${bar(x, y, label)}
                </div>`;
            }).join('')}</div>`;
            return;
        }

        if (state.unit === 'town') {
            // 點一下開泡泡（首次解鎖日期＋手動補點，同迷霧地圖放大彈窗；bindDetailTip）
            title.textContent = '鄉鎮集點卡';
            el.innerHTML = sortedCounties.map(c => {
                const towns = d.towns.filter(t => t.county === c.code);
                const chips = towns.map(t => `<span class="ex-chip${t.unlocked ? ' on' : ''}" data-code="${esc(t.code)}"
                    role="button" tabindex="0">${esc(t.name)}</span>`).join('');
                return `<div class="ex-group">
                    <div class="ex-group-head"><b>${esc(c.name)}</b><span>${c.towns_unlocked} / ${c.towns}</span>
                        ${c.towns_unlocked === c.towns ? '<span class="ex-tag">制霸</span>' : ''}</div>
                    <div class="ex-chips">${chips}</div></div>`;
            }).join('');
            return;
        }

        // 村里：依縣市分組（可展開），每個鄉鎮一列村里進度
        title.textContent = '村里集點卡';
        const vProg = x => byArea ? [x.village_area_unlocked, x.village_area ?? x.area] : [x.villages_unlocked, x.villages];
        el.innerHTML = [...d.counties].sort((a, b) => b.villages_unlocked / b.villages - a.villages_unlocked / a.villages).map(c => {
            const towns = d.towns.filter(t => t.county === c.code)
                .sort((a, b) => b.villages_unlocked / b.villages - a.villages_unlocked / a.villages);
            const [cx, cy] = byArea ? [c.village_area_unlocked, c.area] : [c.villages_unlocked, c.villages];
            return `<details class="ex-fold">
                <summary><span class="ex-row-name">${esc(c.name)}</span>
                    ${bar(cx, cy, byArea ? `${fmtInt(cx)} / ${fmtInt(cy)} km²` : `${cx} / ${cy} 村里`)}</summary>
                <div class="ex-table">${towns.map(t => {
                    const [x, y] = vProg(t);
                    return `<div class="ex-row${t.villages_unlocked ? '' : ' locked'}">
                        <span class="ex-row-name">${esc(t.name)}</span>
                        <span class="ex-row-date">${t.unlocked ? '首次 ' + fmtDate(t.first) : '未解鎖'}</span>
                        ${bar(x, y, byArea ? `${x.toFixed(1)} / ${y.toFixed(1)} km²` : `${x} / ${y} 村里`)}
                    </div>`;
                }).join('')}</div>
            </details>`;
        }).join('');
    }

    // ---------- 成就徽章（卡片 HTML 由 js/cards/ 的渲染器產生，這裡只負責放進頁面與事件） ----------

    // 成就徽章摺疊時的總覽：每個大類一個進度環
    function renderAchOverview(list) {
        const ov = root.querySelector('#ex-ach-overview');
        ov.innerHTML = overviewHtml(list);

        // 點某一類的卡片：展開成就區並捲到那一類（點卡片以外的標題列照常展開到最上面）
        if (!ov._bound) {
            ov._bound = true;
            ov.addEventListener('click', e => {
                const ring = e.target.closest('.ex-ach-ring[data-group]');
                if (!ring) return;
                e.preventDefault();   // 不讓 <summary> 自己切換，改由這裡打開
                jumpToGroup(ring.dataset.group);
            });
        }
    }

    /** 展開成就區並捲到某一類（目錄與總覽共用）：只展開這一類，其餘收起，方便換到別類 */
    function jumpToGroup(g) {
        const sec = root.querySelector('#ex-badges-sec');
        sec.open = true;
        const group = root.querySelector(`#ach-${g}`);
        if (!group) return;
        root.querySelectorAll('.ex-badge-group').forEach(d => { d.open = d === group; });
        // 等展開後的版面更新再捲動；距離常有上萬像素，平滑捲動途中版面高度一變就會停錯位置，所以直接跳過去，再閃一下標示
        setTimeout(() => {
            group.scrollIntoView({ block: 'start' });
            group.classList.remove('ex-flash');
            void group.offsetWidth;
            group.classList.add('ex-flash');
        }, 0);
    }

    /** 回到成就徽章的總覽（各類進度環）：收起成就區與各類，捲到成就區 */
    function showBadgeOverview() {
        const sec = root.querySelector('#ex-badges-sec');
        sec.open = false;
        root.querySelectorAll('.ex-badge-group').forEach(d => { d.open = false; });
        setTimeout(() => sec.scrollIntoView({ block: 'start' }), 0);
    }

    function renderBadges() {
        const list = state.data.achievements;
        const done = list.filter(a => a.done).length;
        root.querySelector('#ex-badge-count').textContent = `已達成 ${done} / ${list.length}`;
        renderAchOverview(list);
        const box = root.querySelector('#ex-badges');
        // 各類預設收起；重新計算（切換模式、手動加入）時保留使用者展開的類別
        const wasOpen = new Set([...box.querySelectorAll('.ex-badge-group[open]')].map(d => d.id));
        box.innerHTML = badgesHtml(list, wasOpen);
        if (!box._bound) {
            box._bound = true;
            const open = e => {
                const el = e.target.closest('.ex-badge[data-id]');
                // 集點卡上點某個格子：地圖以那個點為中心
                const cell = e.target.closest('.ex-stamp-cell[data-lat]');
                if (el) detail.open(el.dataset.id, cell ? [+cell.dataset.lat, +cell.dataset.lng] : null, cell ? +cell.dataset.code : null);
            };
            box.addEventListener('click', open);
            box.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
        }
    }

    // ---------- 成就明細彈窗（js/detail.js；手動加入表單在 js/manual-form.js） ----------

    const detail = createDetail({
        loadDetail,
        manual: manualApi,
        getAchievement: id => state.data.achievements.find(x => x.id === id),
        otherModalOpen: () => fm.isModalOpen(),
    });

    // 切換主題：累積線、明細地圖標記用到主題色，重畫
    document.addEventListener('themechange', () => {
        if (!state.data) return;
        renderYearly();
        detail.redrawMap();
        fm.repaint();   // 迷霧地圖的 canvas 用到主題色
    });

    return {
        /** 放入（或更新）計算結果 */
        setData(stats) {
            state.data = stats;
            state.idx = buildIndex(stats);
            detail.reset();
            if (!built) { render(); built = true; }
            renderBadges();
            update();
            if (fm.isModalOpen()) fm.openModal(true);
            // 明細開著（例如剛手動加入或刪除）：用新結果重開同一個明細
            detail.reopen();
        },
        jumpToGroup,
        showBadgeOverview,
        /** 目前的計算結果（成就報表用） */
        data() { return state.data; },
        /** 各大類的進度（給目錄用） */
        groups() {
            if (!state.data) return [];
            return Object.keys(GROUP_LABEL).map(g => ({ g, label: GROUP_LABEL[g], ...groupProgress(state.data.achievements, g) }))
                .filter(x => x.total !== undefined);
        },
    };
}
