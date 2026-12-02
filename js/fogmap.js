// 迷霧地圖：成就頁的小地圖、點擊放大的彈窗（縮放、拖曳、地區切換、河川、上色切換）、滑過與點選的泡泡、
// 迷霧地圖補點（手動紀錄 kind 5）、明細鄉鎮小方塊的泡泡（移植說明 §7-1 第三階段，從 js/explore.js 拆出）
//
// 用法（js/explore.js）：
//   const fm = createFogMap({ root, state, loadMap, manual, fullName });
//   fm.bindInline(); fm.bindDetailTip();   // 建立成就頁版面後
//   fm.renderMap(); fm.refreshDetailTip(); // 資料或層級變了
//   fm.openModal(keep, { level, playAt }); fm.isModalOpen(); fm.repaint()（切換主題）
// 區域一律畫在 canvas（paintCanvas）；svg 本身是空的，只負責接收觸控、滑鼠，並提供視窗（viewBox）
// 播放動畫與匯出影片在 js/playback.js
// 讀寫：地圖檔由 loadMap 傳入（護照 data/map_*.json；手搓迷霧 data/fogmap/），補點透過 manual 介面

import { EARLY_YEAR, yearColor, CONQUER_LEVELS, conquerColor } from './shared.js';
import { UNIT_LABEL } from './consts.js';
import { fmtDate, fmtInt, esc } from './format.js';
import { todayStr } from './manual-form.js';
import { createPlayback, PLAY_LEVELS } from './playback.js';

// 迷霧地圖彈窗：地區切換。座標是 data/map_*.json 的 SVG 座標：x＝經度 × MAP_KX、y＝－緯度（tools/export_static.php）
const MAP_KX = 0.9135;
const REGIONS = {
    main: { label: '本島', box: [119.25, 21.85, 122.1, 25.4] },   // [西經, 南緯, 東經, 北緯]；含澎湖、綠島、蘭嶼
    kinmen: { label: '金門', box: [118.1, 24.33, 118.55, 24.58] },
    matsu: { label: '馬祖', box: [119.85, 25.9, 120.55, 26.44] },
    all: { label: '全部', box: null },
};
const DEFAULT_REGION = 'main';
// 放大地圖的河川圖層開關（localStorage；只是顯示偏好，預設關，打開過才是 '1'）
const WATER_KEY = 'fog-map-water';
const waterOn = () => { try { return localStorage.getItem(WATER_KEY) === '1'; } catch (e) { return false; } };
const regionBox = ([w, s, e, n]) => ({ x: w * MAP_KX, y: -n, w: (e - w) * MAP_KX, h: n - s });
// 放大上限（視窗最窄幾個地圖單位）：縣市、鄉鎮 0.15（約 16 公里寬，一個鄉鎮大致佔滿手機畫面）；
// 村里再多四級（按鈕一級 1.5 倍 → ÷ 1.5⁴ ≈ 5.1，約 3 公里寬），方便手指點小村里（2026-11-26 維護者要求，先兩級、再逐次各加一級）。
// 村里界簡化容許值約 180 公尺，放到最大時直線感較明顯，但整層一起簡化、不會有縫
const MIN_VIEW_W = { county: 0.15, town: 0.15, village: 0.15 / 1.5 ** 4 };

/**
 * @param root      成就頁的根元素（#ex-map、#ex-legend、#ex-detail 等在裡面）
 * @param state     成就頁的狀態（unit、metric、color、data、idx、maps）
 * @param loadMap   level => Promise<{ viewBox, paths, … }>（county／town／village／water）
 * @param manual    手動紀錄介面 { list, item, add, remove }；沒有時不顯示補點
 * @param fullName  (unit, item) => 完整名稱（明細鄉鎮小方塊的泡泡）
 */
export function createFogMap({ root, state, loadMap, manual: manualApi = null, fullName }) {
    // 計算結果要有張數 n（瀏覽器若還在用舊版 compute.js 會沒有，這時不提供五色，避免區域沒填色而畫成黑色）
    const canConquer = level => state.data?.mode === 'photo' && level !== 'county' && state.data.towns.some(t => t.n !== undefined);
    const useConquer = level => state.color === 'count' && canConquer(level);


    function getMap(level) {
        if (!state.maps[level]) state.maps[level] = loadMap(level).catch(e => { delete state.maps[level]; throw e; });
        return state.maps[level];
    }

    /**
     * 把某層級的迷霧地圖畫進 svg；回傳 [y0, y1]（上色的年份範圍）
     * 區域一律畫在 canvas（paintCanvas）：村里約 8,000 個 SVG 節點在 iOS 重畫、拖曳都很慢甚至卡住，縣市、鄉鎮也統一用同一套畫法
     * svg 本身是空的，只負責接收觸控、滑鼠，並提供視窗（viewBox）給 canvas 與外框疊層
     */
    function drawMap(svg, m, level) {
        const idx = state.idx[level];
        const firsts = [...idx.values()].map(x => x.first).filter(Boolean).map(t => new Date(t * 1000).getUTCFullYear());
        const y1 = firsts.length ? Math.max(...firsts) : new Date().getUTCFullYear();
        const y0 = firsts.length ? Math.min(y1, Math.max(EARLY_YEAR, Math.min(...firsts))) : y1;
        const fills = new Map();   // 已解鎖的區域 → 顏色；沒有的是迷霧
        for (const p of m.paths) {
            const item = idx.get(p.code);
            if (!item || !(level === 'village' || item.unlocked)) continue;
            fills.set(p.code, useConquer(level) ? conquerColor(item.n || 0) || '#ffcfb5'
                : item.first ? yearColor(new Date(item.first * 1000).getUTCFullYear(), y0, y1) : '#ffcfb5');
        }
        svg._cv = { ...canvasData(m), fills, fine: level === 'village' };
        svg.innerHTML = '';
        setHl(svg, null);
        setViewBox(svg, m.viewBox);
        svg._names = new Map(m.paths.map(p => [p.code, p.name]));
        svg._paths = new Map(m.paths.map(p => [p.code, p]));
        svg._level = level;
        svg._color = useConquer(level) ? 'count' : 'year';
        return [y0, y1];
    }

    // 圖例；照片模式的鄉鎮、村里前面加上色切換（年份／制霸五色）
    const legendHtml = (y0, y1, level) => {
        const sw = canConquer(level) ? `<span class="ex-seg ex-color-seg" role="group" aria-label="地圖上色">
            <button type="button" data-color="year" class="${useConquer(level) ? '' : 'active'}">首次解鎖年份</button>
            <button type="button" data-color="count" class="${useConquer(level) ? 'active' : ''}">制霸五色</button></span>` : '';
        const fog = '<span class="ex-legend-item"><i class="sw fog"></i>未解鎖（迷霧）</span>';
        if (useConquer(level)) return sw + fog + CONQUER_LEVELS.map(l =>
            `<span class="ex-legend-item"><i class="sw lv" style="background:${l.color}"></i>${l.label}</span>`).join('');
        return sw + fog + `<span class="ex-legend-item"><i class="sw grad"></i>已解鎖：${y0} 年${y0 === EARLY_YEAR ? '前' : ''} → ${y1} 年（首次解鎖年份）</span>`;
    };

    // 點圖例的上色切換：小地圖、放大彈窗一起換（彈窗保留縮放位置）
    function bindColorSwitch(el) {
        el.addEventListener('click', e => {
            const b = e.target.closest('[data-color]');
            if (!b || b.dataset.color === state.color) return;
            state.color = b.dataset.color;
            renderMap();
            if (modal && !modal.hidden) recolorModal();
        });
    }

    // 內嵌小地圖：縣市、鄉鎮直接顯示；村里太細，只放一個開啟大圖的按鈕
    async function renderMap() {
        const level = state.unit;
        const svg = root.querySelector('#ex-map');
        const loading = root.querySelector('#ex-map-loading');
        const villageOpen = root.querySelector('#ex-village-open');
        root.querySelector('#ex-tip').hidden = true;
        root.querySelector('#ex-map-note').textContent = `（${UNIT_LABEL[level]}；台澎金馬）`;

        if (level === 'village') {
            svg.style.display = 'none';
            if (svg._canvas) svg._canvas.hidden = true;
            loading.hidden = true;
            villageOpen.hidden = false;
            root.querySelector('#ex-legend').innerHTML = '';
            return;
        }
        villageOpen.hidden = true;
        svg.style.display = '';
        loading.hidden = false;
        loading.textContent = '載入地圖中…';
        let m;
        try {
            m = await getMap(level);
        } catch (e) {
            loading.textContent = '❌ 地圖載入失敗';
            return;
        }
        if (level !== state.unit) return; // 載入期間又切換了單位
        loading.hidden = true;
        const [y0, y1] = drawMap(svg, m, level);
        root.querySelector('#ex-legend').innerHTML = legendHtml(y0, y1, level);
    }

    // ---------- 選取外框疊層、視窗 ----------
    // 滑過／選取的外框畫在疊在地圖上的另一張小 SVG（ex-map-hl）：
    // 外框不會被後畫的鄰居蓋住一半（顏色不均），也不用重畫整張大地圖（iOS 村里地圖局部重畫會漏畫成破圖）
    function hlOf(svg) {
        if (!svg._hl) {
            svg._hl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg._hl.setAttribute('class', 'ex-map-hl');
            svg._hl.setAttribute('aria-hidden', 'true');
            svg._hl.setAttribute('preserveAspectRatio', svg.getAttribute('preserveAspectRatio') || 'xMidYMid meet');
            const vb = svg.getAttribute('viewBox');
            if (vb) svg._hl.setAttribute('viewBox', vb);
            (svg._canvas || svg).after(svg._hl);
        }
        return svg._hl;
    }
    function setHl(svg, el) {
        const code = el && el.dataset ? el.dataset.code : null;
        if ((svg._hlCode || null) === code) return;
        svg._hlCode = code;
        hlOf(svg).innerHTML = code ? `<path d="${el.getAttribute('d')}"/>` : '';
    }
    /** 地圖與外框疊層一起換 viewBox；村里 canvas 跟著重畫（paint=false 時不畫，等之後設定視窗再畫） */
    function setViewBox(svg, vb, paint = true) {
        svg.setAttribute('viewBox', vb);
        hlOf(svg).setAttribute('viewBox', vb);
        if (paint && svg._cv) paintCanvas(svg);
    }

    // ---------- 村里層的 canvas 繪製與點選 ----------

    // ST_AsSVG（相對座標）的路徑「M x y l dx dy … z」→ 外框範圍 [x0, y0, x1, y1]（剔除畫面外的區域、點選先篩）
    function pathBox(d) {
        const t = d.match(/[MmLlZz]|-?\d*\.?\d+(?:e-?\d+)?/g) || [];
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cx = 0, cy = 0, sx = 0, sy = 0, cmd = 'M';
        for (let i = 0; i < t.length;) {
            const k = t[i];
            if (/[A-Za-z]/.test(k)) { cmd = k; i++; if (k === 'z' || k === 'Z') { cx = sx; cy = sy; } continue; }
            const a = +t[i], b = +t[i + 1];
            i += 2;
            if (cmd === 'M') { cx = sx = a; cy = sy = b; cmd = 'L'; }
            else if (cmd === 'm') { cx = sx = cx + a; cy = sy = cy + b; cmd = 'l'; }
            else if (cmd === 'L') { cx = a; cy = b; }
            else { cx += a; cy += b; }
            if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
        }
        return [x0, y0, x1, y1];
    }
    /** 每張地圖只準備一次：Path2D 與外框範圍 */
    function canvasData(m) {
        if (!m._cv) m._cv = {
            items: m.paths.map(p => ({ code: p.code, d: p.d, p2d: new Path2D(p.d), box: pathBox(p.d) })),
            coast: m.coast ? new Path2D(m.coast) : null,
            counties: m.counties ? new Path2D(m.counties) : null,   // 鄉鎮、村里層才有：同層簡化後依縣市聯集（和區域界線對齊）
        };
        m._cv.byCode = m._cv.byCode || new Map(m._cv.items.map(x => [x.code, x]));
        return m._cv;
    }
    function canvasOf(svg) {
        if (!svg._canvas) {
            hlOf(svg);
            svg._canvas = document.createElement('canvas');
            svg._canvas.className = 'ex-map-cv';
            svg._canvas.setAttribute('aria-hidden', 'true');
            svg.after(svg._canvas);   // 順序：svg（接收事件）→ canvas → 外框疊層
            // 視窗大小改變（手機轉向、彈窗大小）：重畫
            if (window.ResizeObserver) new ResizeObserver(() => {
                if (svg._cv && !svg._canvas.hidden && !svg._dragging && svg.isConnected) paintCanvas(svg);
            }).observe(svg.parentNode);
        }
        return svg._canvas;
    }
    /** 目前視窗（svg 的 viewBox，meet 置中）與螢幕的對應 */
    function viewOf(svg) {
        const r = svg.parentNode.getBoundingClientRect();
        const [vx, vy, vw, vh] = svg.getAttribute('viewBox').split(/[\s,]+/).map(Number);
        const s = Math.max(vw / r.width, vh / r.height);
        return { r, vx, vy, s, ox: (r.width - vw / s) / 2, oy: (r.height - vh / s) / 2 };
    }
    function paintCanvas(svg) {
        const c = canvasOf(svg);
        c.hidden = false;
        const { r, vx, vy, s, ox, oy } = viewOf(svg);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
        if (c.width !== w) c.width = w;
        if (c.height !== h) c.height = h;
        const ctx = c.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, w, h);
        paintMapTo(ctx, svg, { mx0: vx - ox * s, my0: vy - oy * s, s, dpr, w: r.width, h: r.height });
    }
    /**
     * 把地圖畫到 ctx：v.mx0、v.my0 畫面左上角的地圖座標；v.s 每個「畫面點」的地圖單位；v.dpr 每個畫面點幾個像素；
     * v.w、v.h 畫面大小（畫面點）；v.tx、v.ty 畫在 ctx 的哪裡（像素，匯出影片用）。線寬以畫面點計
     */
    function paintMapTo(ctx, svg, { mx0, my0, s, dpr, w, h, tx = 0, ty = 0 }) {
        const cv = svg._cv;
        const k = dpr / s;
        ctx.setTransform(k, 0, 0, k, tx - mx0 * k, ty - my0 * k);
        // 畫面範圍（地圖座標）外的區域不畫
        const mx1 = mx0 + w * s, my1 = my0 + h * s;
        const vis = cv.items.filter(x => x.box[2] >= mx0 && x.box[0] <= mx1 && x.box[3] >= my0 && x.box[1] <= my1);
        const css = getComputedStyle(svg), v = n => css.getPropertyValue(n).trim();
        // 顏色來自 CSS：未解鎖 --map-off（不透明度 0.75；小地圖、彈窗不同）、界線 --c-surface、海岸線 --c-map-coast
        ctx.fillStyle = v('--map-off');
        ctx.globalAlpha = 0.75;
        // cv.dim（村里播放動畫：選的縣市以外）：只畫很淡的底，不上色
        const dim = cv.dim;
        for (const x of vis) if (!cv.fills.has(x.code) && !(dim && dim.has(x.code))) ctx.fill(x.p2d);
        if (dim) { ctx.globalAlpha = 0.22; for (const x of vis) if (dim.has(x.code)) ctx.fill(x.p2d); }
        ctx.globalAlpha = 1;
        for (const x of vis) { const f = cv.fills.get(x.code); if (f && !(dim && dim.has(x.code))) { ctx.fillStyle = f; ctx.fill(x.p2d); } }
        ctx.lineJoin = 'round';
        if (!cv.noLines) {   // cv.noLines（村里播放動畫）：不畫區域界線，只留下方的縣市界
            ctx.strokeStyle = v('--c-surface');
            ctx.lineWidth = (cv.fine ? 0.25 : 0.6) * s;   // 線寬固定為螢幕上的像素數（不隨縮放變粗）
            for (const x of vis) ctx.stroke(x.p2d);
        }
        // 水系（只有放大彈窗有 svg._water）：河川、水庫湖泊填色，再描一圈同色細線，窄的河段縮小時才不會斷掉
        const water = svg._water && waterOn() && svg._water.filter(x => x.box[2] >= mx0 && x.box[0] <= mx1 && x.box[3] >= my0 && x.box[1] <= my1);
        if (water && water.length) {
            ctx.fillStyle = ctx.strokeStyle = v('--c-map-water');
            ctx.lineWidth = 0.8 * s;
            for (const x of water) { ctx.fill(x.p2d); ctx.stroke(x.p2d); }
        }
        // 縣市粗邊界：只在放大彈窗的鄉鎮、村里層；粗細介於區域界線與海岸線之間（海岸線最後畫，蓋掉縣市界沿海的部分）
        if (cv.counties && svg.classList.contains('ex-modal-map')) {
            ctx.strokeStyle = v('--c-map-coast');
            ctx.lineWidth = (cv.fine ? 0.7 : 1) * s;
            ctx.stroke(cv.counties);
        }
        if (cv.coast) { ctx.strokeStyle = v('--c-map-coast'); ctx.lineWidth = (cv.fine ? 1.1 : 1.4) * s; ctx.stroke(cv.coast); }
    }
    // canvas 模式沒有 path 元素：用 { dataset, getAttribute } 代替，_showTip、setHl 照常使用
    const fakeEl = x => x && { dataset: { code: x.code }, getAttribute: () => x.d };
    let hitCtx = null;
    /** 螢幕上 (cx, cy) 的區域（path 元素或代替品）；沒有為 null */
    function hitAt(svg, cx, cy) {
        if (!svg._cv) return null;
        const { r, vx, vy, s, ox, oy } = viewOf(svg);
        const mx = vx + (cx - r.left - ox) * s, my = vy + (cy - r.top - oy) * s;
        hitCtx = hitCtx || document.createElement('canvas').getContext('2d');
        const x = svg._cv.items.find(x => mx >= x.box[0] && mx <= x.box[2] && my >= x.box[1] && my <= x.box[3] && hitCtx.isPointInPath(x.p2d, mx, my));
        return fakeEl(x) || null;
    }
    /** 某代碼的區域（path 元素或代替品） */
    const findEl = (svg, code) => svg._cv ? fakeEl(svg._cv.byCode.get(code)) : null;

    // 滑過顯示名稱與首次解鎖日期
    // 觸控時不用滑鼠事件（手指按下會補送 mousemove，雙指縮放時會誤選）；觸控的選取由放大彈窗的「單指點一下」處理
    // interactive（放大彈窗）：點一下（滑鼠或觸控）把泡泡固定住，泡泡裡可以手動補點、刪除補的點（SPEC §15.5）
    function bindHover(svg, tip, wrap, { interactive = false } = {}) {
        let touchAt = 0;
        svg._pin = null;   // 固定住的泡泡：{ code, x, y }
        svg.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') touchAt = Date.now(); });
        // 顯示某個區域的名稱與首次解鎖日期；el 為 null 時收起；同時標出選取的區域；pin：固定住（可操作補點）
        svg._showTip = (el, cx, cy, pin = false) => {
            const code = el && el.dataset && el.dataset.code;
            if (!code) { setHl(svg, null); tip.hidden = true; svg._pin = null; tip.classList.remove('pinned'); return; }
            const item = state.idx[svg._level].get(code);
            const on = item && (svg._level === 'village' || item.unlocked);
            const name = svg._names?.get(code) || code;
            // 播放動畫中（svg._nameOnly）：只顯示名稱，不能補點（2026-11-27 維護者要求）
            pin = pin && interactive && !svg._nameOnly;
            svg._pin = pin ? { code, x: cx, y: cy } : null;
            tip.classList.toggle('pinned', pin);
            tip.innerHTML = svg._nameOnly ? `<b>${esc(name)}</b>`
                : `<b>${esc(name)}</b><br>${on ? `首次解鎖 ${fmtDate(item.first)}${item.n ? `<br>照片 ${fmtInt(item.n)} 張` : ''}` : '未解鎖'}`
                + (pin ? tipManualHtml(svg, code) : '');
            tip.hidden = false;
            placeTip(tip, wrap, cx, cy);
            setHl(svg, el);
        };
        svg.addEventListener('mousemove', e => {
            if (Date.now() - touchAt < 1500 || svg._pin) return;
            if (svg._dragging) { tip.hidden = true; return; }
            svg._showTip(hitAt(svg, e.clientX, e.clientY), e.clientX, e.clientY);
        });
        svg.addEventListener('mouseleave', () => { if (Date.now() - touchAt >= 1500 && !svg._pin) svg._showTip(null); });
        if (interactive) bindTipManual(svg, tip, wrap);
    }

    // 泡泡放在指標右下方；超出邊界時改放左邊或上方
    function placeTip(tip, wrap, cx, cy) {
        const r = wrap.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
        let x = cx - r.left + 14, y = cy - r.top + 14;
        if (x + w > r.width - 4) x = Math.max(cx - r.left - 14 - w, r.width - 4 - w);
        if (y + h > r.height - 4) y = cy - r.top - 14 - h;
        tip.style.left = Math.max(4, x) + 'px';
        tip.style.top = Math.max(4, y) + 'px';
    }

    // ---------- 迷霧地圖補點（手動紀錄 kind 5：記在村里代表點，只解鎖這個村里） ----------

    const VILL_TARGET = 'village:';   // 同 js/manual.js
    /** 點的區域 → 手動加入的資料；鄉鎮用「鄉鎮代表點所在的村里」 */
    function mapAddInfo(svg, code) {
        const p = svg._paths?.get(code);
        if (!p || !p.c) return null;
        if (svg._level === 'village') return { target: VILL_TARGET + code, label: p.name, lat: p.c[0], lng: p.c[1], area: false };
        if (svg._level === 'town' && p.v) return { target: VILL_TARGET + p.v, label: `${p.name} ${p.vn || ''}`.trim(), lat: p.c[0], lng: p.c[1], area: false, town: true };
        return null;
    }

    function tipManualHtml(svg, code) {
        if (!manualApi || !manualApi.list) return '';
        const info = mapAddInfo(svg, code);
        if (!info) return '';
        const mine = manualApi.list(VILL_TARGET + code);
        const vname = it => (it.label || '').split(' ').pop();
        const list = mine.length ? `<div class="ex-tip-list"><small>手動補的點</small>${mine.map(it =>
            `<div class="ex-tip-item"><span>✋ ${Number.isFinite(it.time) ? fmtDate(it.time) : '沒有日期'}${svg._level === 'town' ? ' ' + esc(vname(it)) : ''}</span>
                <button type="button" class="ex-mbtn" data-tdel="${it.ref}" title="刪除這筆補點">🗑</button></div>`).join('')}</div>` : '';
        return `${list}<div class="ex-tip-act"><button type="button" class="ex-mbtn primary" data-tadd>✋ 我去過，手動加入</button></div>`;
    }

    function bindTipManual(svg, tip, wrap) {
        tip.addEventListener('click', async e => {
            const t = e.target.closest('button');
            if (!t || !svg._pin) return;
            const code = svg._pin.code, info = mapAddInfo(svg, code);
            if (t.dataset.tadd !== undefined && info) {
                t.closest('.ex-tip-act').innerHTML = `<div class="ex-tform">
                    <label>造訪日期 <input type="date" max="${todayStr()}"></label>
                    <div class="ex-mform-msg" hidden></div>
                    <div class="ex-mform-btns"><button type="button" class="ex-mbtn primary" data-tok>加入</button>
                        <button type="button" class="ex-mbtn" data-tcancel>取消</button></div></div>`;
                placeTip(tip, wrap, svg._pin.x, svg._pin.y);
                tip.querySelector('input').focus();
            } else if (t.dataset.tcancel !== undefined) {
                svg._showTip(findEl(svg, code), svg._pin.x, svg._pin.y, true);
            } else if (t.dataset.tok !== undefined && info) {
                const date = tip.querySelector('.ex-tform input').value;
                const msg = tip.querySelector('.ex-mform-msg');
                if (date && date > todayStr()) { msg.hidden = false; msg.textContent = '日期不能在未來'; return; }
                tip.querySelectorAll('button').forEach(b => { b.disabled = true; });
                t.textContent = '加入中…';
                const err = await manualApi.add(info, date);
                if (err) {
                    t.textContent = '加入';
                    tip.querySelectorAll('button').forEach(b => { b.disabled = false; });
                    msg.hidden = false; msg.textContent = err;
                }
                // 成功時重新計算 → setData 會重畫地圖並重新固定這個泡泡
            } else if (t.dataset.tdel !== undefined) {
                const it = manualApi.item(+t.dataset.tdel);
                if (!it) return;
                if (!confirm(`刪除這筆迷霧地圖補點？\n「${it.label}」（${Number.isFinite(it.time) ? fmtDate(it.time) : '沒有日期'}）`)) return;
                await manualApi.remove(+t.dataset.tdel);
            }
        });
    }

    // ---------- 明細的鄉鎮小方塊：點一下開泡泡，可手動補點（和放大彈窗的鄉鎮地圖同一套：tipManualHtml、bindTipManual） ----------
    // dsvg 是給補點程式用的替身（不是真的 svg）：_paths 取自鄉鎮地圖（代表點、代表村里），第一次點時才載入

    const dsvg = { _level: 'town', _paths: null, _cv: null, _pin: null };

    function bindDetailTip() {
        const sec = root.querySelector('#ex-detail-sec');
        const tip = root.querySelector('#ex-dtip');
        const chipOf = code => root.querySelector(`#ex-detail .ex-chip[data-code="${CSS.escape(code)}"]`);
        dsvg._showTip = (el, cx, cy, pin = true) => {
            root.querySelectorAll('#ex-detail .ex-chip[aria-expanded]').forEach(c => c.removeAttribute('aria-expanded'));
            const code = el && el.dataset && el.dataset.code;
            const chip = code && state.unit === 'town' && chipOf(code);
            if (!chip || !pin) { tip.hidden = true; dsvg._pin = null; return; }
            const item = state.idx.town.get(code);
            const on = item && item.unlocked;
            const name = item ? fullName('town', item) : chip.textContent;
            // 位置每次從小方塊現在的位置算（加入表單時會重新定位，期間可能捲動過）；placeTip 會往右下偏 14px
            dsvg._pin = { code, get x() { return chip.getBoundingClientRect().left - 14; }, get y() { return chip.getBoundingClientRect().bottom - 10; } };
            tip.classList.add('pinned');
            tip.innerHTML = `<b>${esc(name)}</b><br>${on ? `首次解鎖 ${fmtDate(item.first)}${item.n ? `<br>照片 ${fmtInt(item.n)} 張` : ''}` : '未解鎖'}`
                + tipManualHtml(dsvg, code);
            tip.hidden = false;
            placeTip(tip, sec, dsvg._pin.x, dsvg._pin.y);
            chip.setAttribute('aria-expanded', 'true');
        };
        const open = async chip => {
            const code = chip.dataset.code;
            if (dsvg._pin && dsvg._pin.code === code) { dsvg._showTip(null); return; }
            if (!dsvg._paths) {
                try {
                    const m = await getMap('town');
                    dsvg._paths = new Map(m.paths.map(p => [p.code, p]));
                    dsvg._cv = { byCode: new Map(m.paths.map(p => [p.code, { code: p.code }])) };
                } catch (e) { /* 地圖載入失敗：泡泡照樣顯示日期，只是沒有補點按鈕 */ }
            }
            dsvg._showTip({ dataset: { code } });
        };
        root.querySelector('#ex-detail').addEventListener('click', e => {
            const chip = e.target.closest('.ex-chip[data-code]');
            if (chip) open(chip);
        });
        root.querySelector('#ex-detail').addEventListener('keydown', e => {
            const chip = e.target.closest('.ex-chip[data-code]');
            if (chip && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(chip); }
        });
        // 點泡泡和小方塊以外的地方、按 Esc：收起
        document.addEventListener('click', e => {
            // 用 composedPath：泡泡裡的按鈕按下後可能已被換掉（不在 tip 裡了）
            const path = e.composedPath();
            if (dsvg._pin && !path.includes(tip) && !path.some(n => n.matches && n.matches('#ex-detail .ex-chip[data-code]'))) dsvg._showTip(null);
        });
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && dsvg._pin) dsvg._showTip(null); });
        bindTipManual(dsvg, tip, sec);
    }

    // 資料更新（例如剛補點）或切換層級後：重新固定原本的泡泡（不在鄉鎮明細就收起）
    function refreshDetailTip() {
        if (dsvg._pin && dsvg._showTip) dsvg._showTip({ dataset: { code: dsvg._pin.code } });
    }

    // ---------- 放大彈窗：滾輪縮放、拖曳平移 ----------

    let modal = null;
    let pb = null;   // 播放動畫與匯出影片（js/playback.js），建立彈窗時一起建立
    // 放大彈窗上方的提示：精簡成一句（2026-11-27 手機回饋）；播放動畫中不能補點，只留縮放平移
    const HINT_NORMAL = '可縮放平移・點區域可補點', HINT_PLAY = '可縮放平移';

    function buildModal() {
        modal = document.createElement('div');
        modal.className = 'ex-modal';
        modal.hidden = true;
        modal.innerHTML = `
            <div class="ex-modal-box" role="dialog" aria-modal="true" aria-labelledby="ex-modal-title">
                <div class="ex-modal-head">
                    <span id="ex-modal-title" class="ex-modal-title"></span>
                    <span class="ex-modal-hint">${HINT_NORMAL}</span>
                    <span class="ex-modal-regions" role="group" aria-label="地區">${Object.entries(REGIONS).map(([k, r]) =>
                        `<button type="button" data-region="${k}">${r.label}</button>`).join('')}</span>
                    <span class="ex-modal-tools">
                        <button type="button" data-act="close" class="ex-modal-x" title="關閉（Esc）">✕</button>
                    </span>
                </div>
                <div class="ex-modal-body">
                    <svg class="ex-map ex-modal-map" preserveAspectRatio="xMidYMid meet"></svg>
                    <!-- 地圖上的按鈕：縮放、河川、全圖在右上角由上往下；播放動畫在右下角 -->
                    <span class="ex-modal-tools ex-map-ctrls">
                        <button type="button" data-act="in" title="放大" aria-label="放大">＋</button>
                        <button type="button" data-act="out" title="縮小" aria-label="縮小">－</button>
                        <button type="button" data-act="water" class="ex-modal-water" aria-pressed="${waterOn()}" title="顯示河川、水庫與湖泊" aria-label="顯示河川、水庫與湖泊">💧</button>
                        <button type="button" data-act="reset" title="縮放回本島全圖（不會刪除任何資料）">全圖</button>
                    </span>
                    <span class="ex-modal-tools ex-map-playbtn">
                        <button type="button" data-act="video" class="ex-modal-video" title="把播放動畫存成影片（MP4）" hidden>🎬 匯出影片</button>
                        <button type="button" data-act="play" class="ex-modal-play" aria-pressed="false" title="依首次解鎖時間逐年（或逐月）播放迷霧散開的動畫" hidden>▶ 播放動畫</button>
                    </span>
                    <div class="ex-map-loading">載入地圖中…</div>
                    <div class="ex-tip" hidden></div>
                    <div class="ex-play-stamp" hidden aria-live="polite"><b></b><span></span></div>
                    <div class="ex-video" hidden role="dialog" aria-label="匯出影片"></div>
                </div>
                <div class="ex-play" hidden>
                    <button type="button" data-act="play-toggle" class="ex-play-btn" aria-label="播放">▶</button>
                    <input type="range" class="ex-play-range" min="0" max="0" step="1" value="0" aria-label="時間">
                    <select class="ex-play-county" aria-label="縣市（依解鎖村里數多到少排）" hidden></select>
                    <span class="ex-seg ex-play-seg" role="group" aria-label="時間刻度">
                        <button type="button" data-pmode="year">每年</button><button type="button" data-pmode="month">每月</button></span>
                    <span class="ex-seg ex-play-seg" role="group" aria-label="播放速度">
                        <button type="button" data-pspeed="1">1×</button><button type="button" data-pspeed="2">2×</button><button type="button" data-pspeed="3">3×</button></span>
                    <button type="button" data-act="play-exit" class="ex-play-exit">結束播放</button>
                </div>
                <div class="ex-legend ex-modal-legend"></div>
            </div>`;
        document.body.appendChild(modal);
        bindColorSwitch(modal.querySelector('.ex-modal-legend'));
        pb = createPlayback({ modal, state, paintCanvas, paintMapTo, viewOf, recolorModal, setPlayingUi,
                              mainBox: regionBox(REGIONS.main.box), defaultRegion: DEFAULT_REGION });

        const svg = modal.querySelector('svg');
        const body = modal.querySelector('.ex-modal-body');
        bindHover(svg, modal.querySelector('.ex-tip'), body, { interactive: true });

        const tip = modal.querySelector('.ex-tip');
        // 拖曳、縮放的邊界：全圖（台澎金馬外框）放大 1.5 倍；視窗比邊界小時不能拖出去，比邊界大時置中
        const clampVb = v => {
            const b = svg._base;
            if (!b) return v;
            const B = { x: b.x - b.w * 0.25, y: b.y - b.h * 0.25, w: b.w * 1.5, h: b.h * 1.5 };
            const fit1 = (pos, len, lo, span) => len >= span ? lo + (span - len) / 2 : Math.min(lo + span - len, Math.max(lo, pos));
            return { ...v, x: fit1(v.x, v.w, B.x, B.w), y: fit1(v.y, v.h, B.y, B.h) };
        };
        // 視窗：svg._vb 是目前的視窗；shown 是實際畫在 viewBox 上的視窗
        // 拖曳、雙指縮放時只用 CSS transform 移動、縮放已畫好的地圖（不重畫），放開才改 viewBox 重畫一次（iOS 才順）
        let shown = null, raf = 0;
        const setXf = t => { svg.style.transform = t; hlOf(svg).style.transform = t; if (svg._canvas) svg._canvas.style.transform = t; };
        const draw = v => {
            cancelAnimationFrame(raf); raf = 0;
            shown = v;
            setViewBox(svg, `${v.x} ${v.y} ${v.w} ${v.h}`);
            setXf('');
        };
        const setVb = v => { v = clampVb(v); svg._vb = v; draw(v); };
        const liveVb = v => {
            svg._vb = clampVb(v);
            if (!shown) { draw(svg._vb); return; }
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                // shown 畫出來的點 X0 → 新視窗下的位置 X1 = k·X0 + t
                const a = fit(shown), b = fit(svg._vb), k = a.s / b.s;
                const tx = b.ox - a.ox * k + (shown.x - svg._vb.x) / b.s, ty = b.oy - a.oy * k + (shown.y - svg._vb.y) / b.s;
                setXf(`translate(${tx}px, ${ty}px) scale(${k})`);
            });
        };
        const commitVb = () => { if (svg._vb && (raf || svg.style.transform)) draw(svg._vb); };
        svg._draw = draw;
        // 螢幕座標 → 地圖座標（preserveAspectRatio=meet：取較大的縮放比，並扣掉置中留白）
        // 用外框（地圖填滿它）量大小：手勢中地圖本身有 transform，量到的會不準
        const fit = v => {
            const r = body.getBoundingClientRect();
            const s = Math.max(v.w / r.width, v.h / r.height);
            return { r, s, ox: (r.width - v.w / s) / 2, oy: (r.height - v.h / s) / 2 };
        };
        const toSvg = (cx, cy, v = svg._vb) => {
            const { r, s, ox, oy } = fit(v);
            return { x: v.x + (cx - r.left - ox) * s, y: v.y + (cy - r.top - oy) * s, s };
        };
        // 寬度 w 的視窗，讓地圖點 p 落在螢幕 (cx, cy)；寬度限制在 [MIN_VIEW_W, 全圖]
        const placeAt = (p, cx, cy, w, from) => {
            const base = svg._base;
            w = Math.min(base.w, Math.max(MIN_VIEW_W[svg._level] || MIN_VIEW_W.town, w));
            if (w === base.w) return { ...base };
            const v = { x: 0, y: 0, w, h: w * from.h / from.w };
            const { r, s, ox, oy } = fit(v);
            v.x = p.x - (cx - r.left - ox) * s;
            v.y = p.y - (cy - r.top - oy) * s;
            return v;
        };
        // 以螢幕上的 (cx, cy) 為中心縮放；未指定時以畫面中心
        const zoom = (factor, cx, cy) => {
            svg._showTip(null);
            const v = svg._vb;
            if (cx === undefined) { const r = body.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; }
            setVb(placeAt(toSvg(cx, cy), cx, cy, v.w / factor, v));
        };
        const goRegion = k => {
            svg._showTip(null);
            const b = svg._base, g = REGIONS[k].box;
            setVb(g ? regionBox(g) : { ...b });
            modal.querySelectorAll('[data-region]').forEach(x => x.classList.toggle('active', x.dataset.region === k));
        };
        svg._goRegion = goRegion;
        svg._setVb = setVb;   // 村里播放動畫縮放到縣市
        svg.addEventListener('wheel', e => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.25 : 0.8, e.clientX, e.clientY); }, { passive: false });
        // 觸控的連點自己判斷（下方 pointerup）；有些瀏覽器觸控也會送 dblclick，略過以免放大兩次
        let lastType = 'mouse';
        svg.addEventListener('dblclick', e => { if (lastType !== 'touch') zoom(2, e.clientX, e.clientY); });

        // 拖曳（一指或滑鼠）與雙指縮放：記住每個按下的指標
        const pts = new Map();
        let drag = null, pinch = null, lastTap = null, tapTimer = 0;
        const unselect = () => { clearTimeout(tapTimer); svg._showTip(null); };
        const mid = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
        svg.addEventListener('pointerdown', e => {
            lastType = e.pointerType;
            pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
            svg.setPointerCapture(e.pointerId);
            if (pts.size === 1) {
                drag = { x: e.clientX, y: e.clientY, vb: { ...svg._vb }, moved: false };
            } else if (pts.size === 2) {
                const m = mid();
                pinch = { d: m.d, vb: { ...svg._vb }, p: toSvg(m.x, m.y) };
                drag = null;
                lastTap = null;
                unselect();
            }
        });
        svg.addEventListener('pointermove', e => {
            if (!pts.has(e.pointerId)) return;
            pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (pinch && pts.size >= 2) {
                // 兩指中點下的地圖點跟著手指走，同時依兩指距離縮放
                const m = mid();
                liveVb(placeAt(pinch.p, m.x, m.y, pinch.vb.w * pinch.d / m.d, pinch.vb));
                svg._dragging = true;
                svg.classList.add('dragging');
                return;
            }
            if (!drag) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (!drag.moved && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 8 : 3)) return;
            drag.moved = svg._dragging = true;
            unselect();
            svg.classList.add('dragging');
            const { s } = toSvg(0, 0, drag.vb);
            liveVb({ ...drag.vb, x: drag.vb.x - dx * s, y: drag.vb.y - dy * s });
        });
        const endPointer = e => {
            pts.delete(e.pointerId);
            const tap = e.type === 'pointerup' && e.pointerType === 'touch' && drag && !drag.moved && !pinch;
            if (tap) {
                // 連點放大：0.3 秒內、25px 內的第二下；單點則等 0.3 秒確定不是連點，才選取並顯示名稱
                const now = Date.now();
                clearTimeout(tapTimer);
                if (lastTap && now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 25) {
                    zoom(2, e.clientX, e.clientY);
                    lastTap = null;
                } else {
                    lastTap = { t: now, x: e.clientX, y: e.clientY };
                    const x = e.clientX, y = e.clientY, el = hitAt(svg, x, y);
                    tapTimer = setTimeout(() => svg._showTip(el, x, y, true), 300);
                }
            } else if (e.type === 'pointerup' && e.pointerType === 'mouse' && e.button === 0 && drag && !drag.moved && !pinch) {
                // 滑鼠點一下：固定泡泡（可補點）；點同一區或空白處收起
                const hit = hitAt(svg, e.clientX, e.clientY), code = hit ? hit.dataset.code : null;
                if (code && svg._pin && svg._pin.code === code) svg._showTip(null);
                else svg._showTip(code ? hit : null, e.clientX, e.clientY, true);
            }
            if (pts.size < 2) pinch = null;
            if (pts.size === 1) {
                // 雙指放開一指：剩下那指接著拖曳，不會跳動
                const [p] = pts.values();
                drag = { x: p.x, y: p.y, vb: { ...svg._vb }, moved: true };
                return;
            }
            if (!pts.size) { drag = null; svg._dragging = false; svg.classList.remove('dragging'); commitVb(); }
        };
        svg.addEventListener('pointerup', endPointer);
        svg.addEventListener('pointercancel', endPointer);

        modal.addEventListener('click', e => {
            const ds = e.target.dataset || {}, act = ds.act;
            if (e.target === modal || act === 'close') closeModal();
            else if (act === 'in') zoom(1.5);
            else if (act === 'out') zoom(1 / 1.5);
            else if (act === 'reset') goRegion(DEFAULT_REGION);
            else if (act === 'water') {
                const on = !waterOn();
                try { localStorage.setItem(WATER_KEY, on ? '1' : '0'); } catch (err) { /* 存不了只影響這次 */ }
                e.target.setAttribute('aria-pressed', on);
                const svg = modal.querySelector('svg');
                if (on) loadWater(svg);
                if (svg._cv) paintCanvas(svg);
            }
            else if (ds.region) goRegion(ds.region);
            else if (act === 'play') { if (pb.active) pb.exit(); else pb.start(null, true); }
            else if (act === 'video') pb.openVideo();
            else if (act === 'play-toggle') pb.toggle();
            else if (act === 'play-exit') pb.exit();
            else if (ds.pmode && pb.active && ds.pmode !== pb.mode) pb.setMode(ds.pmode);
            else if (ds.pspeed && pb.active) pb.setSpeed(+ds.pspeed);
        });
        modal.querySelector('.ex-play-range').addEventListener('input', e => { pb.pause(); pb.goFrame(+e.target.value); });
        modal.querySelector('.ex-play-county').addEventListener('change', e => { if (pb.active) pb.setCounty(e.target.value); });
        document.addEventListener('keydown', e => {
            if (modal.hidden) return;
            if (e.key === 'Escape') closeModal();
            // 播放中：左右鍵前後一格（拉桿有焦點時由它自己處理）
            else if (pb.active && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(e.target.closest && e.target.closest('input, textarea, select'))) {
                e.preventDefault();
                pb.pause();
                pb.step(e.key === 'ArrowLeft' ? -1 : 1);
            }
        });
    }

    // keep：彈窗開著時資料更新（例如剛補點）：保留縮放位置，重新固定原本的泡泡
    // opts.level：指定層級（預設跟頁面上方的單位）；opts.playAt：開啟後停在逐年播放的這一年（'early'＝2015 前）
    async function openModal(keep = false, opts = {}) {
        if (!modal) buildModal();
        keep = keep === true;   // 直接當事件處理函式時第一個參數是事件
        const svg = modal.querySelector('svg');
        const level = opts.level || (keep && svg._level) || state.unit;
        const prev = keep && svg._level === level && svg._vb ? { vb: svg._vb, pin: svg._pin } : null;
        const loading = modal.querySelector('.ex-map-loading');
        modal.querySelector('.ex-modal-title').textContent = `迷霧地圖・${UNIT_LABEL[level]}`;
        modal.querySelector('.ex-modal-play').hidden = !PLAY_LEVELS.has(level);   // 播放動畫：鄉鎮、村里（縣市太粗）
        modal.querySelector('.ex-tip').hidden = true;
        modal.hidden = false;
        document.body.classList.add('ex-modal-open');
        if (svg._level === level && svg._data === state.data) {   // 已畫過同一層級與資料，保留縮放位置
            if (!pb.active && svg._color !== (useConquer(level) ? 'count' : 'year')) await recolorModal();
            afterOpen(opts);
            return;
        }
        if (!prev) svg.innerHTML = '';
        modal.querySelector('.ex-modal-legend').innerHTML = '';
        loading.hidden = !!prev;
        loading.textContent = level === 'village' ? '載入村里地圖中（約 400 KB）…' : '載入地圖中…';
        let m;
        try {
            m = await getMap(level);
        } catch (e) {
            loading.textContent = '❌ 地圖載入失敗';
            return;
        }
        loading.hidden = true;
        const [y0, y1] = drawMap(svg, m, level);
        svg._data = state.data;
        const [x, y, w, h] = m.viewBox.split(' ').map(Number);
        svg._base = { x, y, w, h };
        if (prev) { svg._vb = prev.vb; svg._draw(prev.vb); }
        else svg._goRegion(DEFAULT_REGION);
        modal.querySelector('.ex-modal-legend').innerHTML = legendHtml(y0, y1, level);
        loadWater(svg);
        const el = prev && prev.pin && findEl(svg, prev.pin.code);
        if (el) svg._showTip(el, prev.pin.x, prev.pin.y, true);
        afterOpen(opts);
    }
    // 開好地圖之後：播放中（例如剛補點、資料重算）照目前的格子重畫；有指定年份就進入播放並停在那一年
    function afterOpen(opts) {
        if (pb.active) { if (modal.querySelector('svg')._level === pb.level) pb.rebuild(); else pb.exit(); }
        else if (opts.playAt !== undefined && opts.playAt !== null) pb.start(opts.playAt, false);
    }

    // 播放中：隱藏地區切換（CSS .ex-playing）、提示只留縮放平移、點區域只顯示名稱（不能補點）
    function setPlayingUi(svg, on) {
        modal.classList.toggle('ex-playing', on);
        modal.querySelector('.ex-modal-hint').textContent = on ? HINT_PLAY : HINT_NORMAL;
        svg._nameOnly = on;
        svg._showTip(null);
    }

    /**
     * 水系圖層（data/map_water.json，tools/export_water.py 產生）：主要河川主流、大型水庫與湖泊，只畫在放大彈窗（小地圖太小會變雜）。
     * 第一次開彈窗時才下載；失敗就不畫，不影響地圖。工具列「💧」開關（預設關，記在 localStorage）；關著時不下載
     */
    function loadWater(svg) {
        if (!waterOn() || svg._water || svg._waterLoading) return;
        svg._waterLoading = getMap('water').then(w => {
            svg._water = [...w.rivers, ...w.lakes].filter(x => x.d).map(x => ({ p2d: new Path2D(x.d), box: pathBox(x.d) }));
            if (svg._cv && !modal.hidden && !svg._dragging) paintCanvas(svg);
        }).catch(() => { svg._waterLoading = null; });
    }

    // 放大彈窗換上色方式：重畫區域，保留目前的縮放位置
    async function recolorModal() {
        const svg = modal.querySelector('svg'), level = svg._level, vb = svg._vb;
        if (!level) return;
        const m = await getMap(level);
        if (pb.active) return;   // 等地圖時又按了播放動畫：不要蓋掉播放的上色
        const [y0, y1] = drawMap(svg, m, level);
        if (vb) svg._draw(vb);
        modal.querySelector('.ex-modal-legend').innerHTML = legendHtml(y0, y1, level);
    }

    function closeModal() {
        pb.exit();   // 下次打開回到一般地圖
        modal.hidden = true;
        document.body.classList.remove('ex-modal-open');
    }

    function bindInlineMap() {
        const wrap = root.querySelector('#ex-mapwrap');
        bindHover(root.querySelector('#ex-map'), root.querySelector('#ex-tip'), wrap);
        wrap.addEventListener('click', openModal);
        wrap.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openModal(); } });
    }

    // 切換主題：迷霧地圖的 canvas 用到主題色，小地圖、放大彈窗都重畫
    function repaint() {
        const isvg = root.querySelector('#ex-map'), msvg = modal && modal.querySelector('svg');
        if (isvg && isvg._cv && isvg._canvas && !isvg._canvas.hidden) paintCanvas(isvg);
        if (msvg && msvg._cv && !modal.hidden) paintCanvas(msvg);
    }

    return {
        renderMap,
        openModal,
        isModalOpen: () => !!modal && !modal.hidden,
        /** 內嵌小地圖：滑過的泡泡、點擊放大、圖例的上色切換 */
        bindInline() { bindInlineMap(); bindColorSwitch(root.querySelector('#ex-legend')); },
        bindDetailTip,
        refreshDetailTip,
        repaint,
    };
}
