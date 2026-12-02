// 迷霧地圖放大彈窗的播放動畫（逐年／逐月）與匯出影片（移植說明 §7-1 第三階段，從 js/explore.js 拆出）
//
// 由 js/fogmap.js 在建立放大彈窗後呼叫 createPlayback(...)，傳入彈窗元素與地圖的繪圖函式；
// 本檔不讀資料、不建地圖，只負責播放狀態、播放列、匯出影片。之後做影片功能請先讀
// docs/devlog/records/2026-11-27-04-影片匯出跨平台.md（跨平台的坑與檢查清單）
//
// 依首次解鎖時間一格一格顯示，只用兩色（資訊才不會太雜）：之前已解鎖 PLAY_PAST_COLOR（淺橘）、這一格新解鎖 PLAY_NOW_COLOR（橘，直接出現）、之後的維持迷霧；沒有日期的不顯示
// 一年一格停 1 秒、一月一格停 0.5 秒（2×、3× 依倍數縮短）；2015 年以前合併成一格。每次打開都是每月、1×（2026-11-27 維護者要求，不記上次的選擇）
// 村里：預設只看解鎖村里最多的縣市（地圖縮放到該縣市、其他縣市淡灰不上色），可切換縣市或全島；播放時不畫村里界線，只留縣市界，解鎖的村里比較明顯

import { BRAND, EARLY_YEAR, PLAY_NOW_COLOR, PLAY_PAST_COLOR } from './shared.js';
import { UNIT_LABEL } from './consts.js';
import { esc, fmtPct } from './format.js';
import { canShareFile } from './device.js';
import { videoSupport, makeVideo } from './video.js';
import { loadNickname, saveNickname, NICK_SAMPLE } from './report.js';
import { todayStr } from './manual-form.js';

/** 有播放動畫的層級（縣市太粗） */
export const PLAY_LEVELS = new Set(['town', 'village']);

/**
 * @param modal          放大彈窗元素（裡面有 svg、播放列 .ex-play、時間戳 .ex-play-stamp、匯出影片面板 .ex-video）
 * @param state          成就頁的狀態（data、idx、metric）
 * @param paintCanvas    svg => 重畫地圖
 * @param paintMapTo     (ctx, svg, 視窗) => 把地圖畫到另一個 canvas（匯出影片用）
 * @param viewOf         svg => 目前視窗與螢幕的對應
 * @param recolorModal   () => 回到一般的上色、界線與圖例
 * @param setPlayingUi   (svg, on) => 播放中的介面（隱藏地區切換、提示、點區域只顯示名稱）
 * @param mainBox        本島框（地圖座標 { x, y, w, h }）
 * @param defaultRegion  「全圖」的地區代號
 */
export function createPlayback({ modal, state, paintCanvas, paintMapTo, viewOf, recolorModal, setPlayingUi, mainBox, defaultRegion }) {
    let play = null;   // { level, county（村里：縣市代碼或 'all'）, mode, speed, frames, i, timer, dim }
    const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const utc = (y, m = 0) => Date.UTC(y, m, 1) / 1000;
    // 村里動畫的縣市範圍：村里代碼前 5 碼是縣市代碼；臺北、新北、基隆連在一起，合成「北北基」一組；新竹、嘉義縣市各合成一組（2026-11-27 維護者要求）
    const COUNTY_GROUPS = {
        nnk: { name: '北北基', codes: ['63000', '65000', '10017'] },
        hsinchu: { name: '新竹縣市', codes: ['10004', '10018'] },
        chiayi: { name: '嘉義縣市', codes: ['10010', '10020'] },
    };
    const GROUP_OF = new Map(Object.entries(COUNTY_GROUPS).flatMap(([k, g]) => g.codes.map(c => [c, k])));
    const countyOf = code => { const c = code.slice(0, 5); return GROUP_OF.get(c) || c; };
    const scopeName = k => COUNTY_GROUPS[k]?.name || state.idx.county.get(k)?.name || k;
    /** 這次播放範圍內有日期的已解鎖區域 */
    function playItems() {
        if (play.level === 'town') return [...state.idx.town.values()].filter(t => t.unlocked && t.first);
        return [...state.idx.village.values()].filter(v => v.first && (play.county === 'all' || countyOf(v.code) === play.county));
    }
    /** 有解鎖村里的縣市，依解鎖村里數多到少：[[代碼, 個數]] */
    function villageCounties() {
        const n = new Map();
        for (const v of state.idx.village.values()) if (v.first) n.set(countyOf(v.code), (n.get(countyOf(v.code)) || 0) + 1);
        return [...n].sort((a, b) => b[1] - a[1]);
    }
    /** 播放格子：[{ key, label, start, end, n }]，start ≤ first < end 算這一格新解鎖 */
    function playFrames(mode) {
        const ts = playItems().map(t => t.first);
        if (!ts.length) return [];
        const d0 = new Date(Math.min(...ts) * 1000), d1 = new Date(Math.max(...ts) * 1000);
        const frames = [];
        const early = d0.getUTCFullYear() < EARLY_YEAR;
        if (early) frames.push({ key: 'early', label: `${EARLY_YEAR} 年前`, start: -Infinity, end: utc(EARLY_YEAR) });
        if (mode === 'year') {
            for (let y = Math.max(EARLY_YEAR, d0.getUTCFullYear()); y <= d1.getUTCFullYear(); y++)
                frames.push({ key: y, label: `${y} 年`, start: utc(y), end: utc(y + 1) });
        } else {
            // 每月：從 2015 年以後第一筆的月份開始
            const s = new Date(Math.min(...ts.filter(t => t >= utc(EARLY_YEAR))) * 1000);
            if (!isNaN(s)) for (let y = s.getUTCFullYear(), m = s.getUTCMonth(); utc(y, m) <= d1.getTime() / 1000; m === 11 ? (y++, m = 0) : m++)
                frames.push({ key: y, label: `${y} 年 ${m + 1} 月`, start: utc(y, m), end: utc(y, m + 1) });
        }
        // 第一格：還沒解鎖任何區域（第一筆資料的前一年；每月且沒有 2015 前那格時是前一個月），動畫從全是迷霧開始
        if (frames.length) {
            const f0 = frames[0], y = d0.getUTCFullYear();
            let label = `${y - 1} 年`;
            if (mode === 'month' && f0.key !== 'early') { const p = new Date((f0.start - 1) * 1000); label = `${p.getUTCFullYear()} 年 ${p.getUTCMonth() + 1} 月`; }
            frames.unshift({ key: 'start', label, start: -Infinity, end: -Infinity });
        }
        for (const f of frames) f.n = ts.filter(t => t >= f.start && t < f.end).length;
        return frames;
    }
    // at：格子索引，或年份／'early'（找那一年的第一格；超出範圍取最近的一格）
    function frameIndex(frames, at) {
        if (typeof at === 'number' && at < 1000) return Math.max(0, Math.min(frames.length - 1, at));
        let i = frames.findIndex(f => f.key === at);
        if (i < 0) i = at === 'early' ? 0 : frames.findIndex(f => typeof f.key === 'number' && f.key >= at);
        return i < 0 ? frames.length - 1 : i;
    }
    /** 重新切格子（換刻度、換縣市、資料更新），停在差不多的時間：回傳格子索引；沒有資料回傳 -1 */
    function reframe() {
        const cur = play.frames[play.i];
        play.frames = playFrames(play.mode);
        if (!play.frames.length) return -1;
        if (!cur) return play.frames.length - 1;
        if (cur.key === 'start') return 0;
        if (cur.key === 'early' || play.mode === 'year') return frameIndex(play.frames, cur.key);
        const i = play.frames.findIndex(f => f.key !== 'start' && f.end > cur.start);   // 每年 → 那一年的第一個月
        return i < 0 ? play.frames.length - 1 : i;
    }
    function startPlay(at, auto) {
        const svg = modal.querySelector('svg');
        if (!PLAY_LEVELS.has(svg._level)) return;
        // 從長條圖進來的 at 是年份：停在那一年的第一個月；at 為 null（按「播放動畫」）：從預設起點開始（defaultStart）
        play = { level: svg._level, county: 'all', mode: 'month', speed: 1, frames: [], i: 0, timer: 0, dim: null };
        if (play.level === 'village') {
            const list = villageCounties();
            play.county = list.length ? list[0][0] : 'all';
            fillCountySelect(list);
        }
        modal.querySelector('.ex-play-county').hidden = play.level !== 'village';
        play.frames = playFrames(play.mode);
        if (!play.frames.length) { play = null; return; }
        modal.querySelector('.ex-play').hidden = false;
        modal.querySelector('.ex-play-stamp').hidden = false;
        modal.querySelector('.ex-modal-play').setAttribute('aria-pressed', 'true');
        modal.querySelector('.ex-modal-video').hidden = false;
        modal.querySelector('.ex-modal-legend').innerHTML = playLegend();
        setPlayingUi(svg, true);
        focusCounty();
        goFrame(at === null ? defaultStart() : frameIndex(play.frames, at));
        if (auto && !reduceMotion()) schedule();   // 減少動態效果：不自動播放，可以手動按 ▶ 或拖拉桿
        syncPlayBar();
    }
    function exitPlay() {
        if (!play) return;
        clearTimeout(play.timer);
        play = null;
        closeVideo();
        modal.querySelector('.ex-play').hidden = true;
        modal.querySelector('.ex-play-stamp').hidden = true;
        modal.querySelector('.ex-modal-play').setAttribute('aria-pressed', 'false');
        modal.querySelector('.ex-modal-video').hidden = true;
        setPlayingUi(modal.querySelector('svg'), false);
        recolorModal();   // 回到原本的上色、界線與圖例
    }
    /**
     * 預設起點（2026-11-27 維護者要求）：找新解鎖最多的那一格（每年：那一年；每月：那個月），從前一年開始播
     * —— 每年從高峰年的前一年、每月從高峰月往前 12 個月；早於第一格就從頭（全是迷霧）開始
     */
    function defaultStart() {
        const fr = play.frames;
        let best = -1;
        fr.forEach((f, i) => { if (typeof f.key === 'number' && (best < 0 || f.n > fr[best].n)) best = i; });
        if (best < 0) return 0;
        const d = new Date(fr[best].start * 1000);
        const from = play.mode === 'year' ? utc(d.getUTCFullYear() - 1) : utc(d.getUTCFullYear() - 1, d.getUTCMonth());
        const i = fr.findIndex(f => f.start === from);
        return i < 0 ? 0 : i;
    }
    // 資料更新後重新切格子，停在同一個時間
    function rebuildPlay() {
        if (play.level === 'village') {
            const list = villageCounties();
            if (play.county !== 'all' && !list.some(([c]) => c === play.county)) play.county = list.length ? list[0][0] : 'all';
            fillCountySelect(list);
            focusCounty(false);
        }
        const i = reframe();
        if (i < 0) { exitPlay(); return; }
        modal.querySelector('.ex-modal-legend').innerHTML = playLegend();
        goFrame(i);
    }
    function setPlayMode(mode) {
        play.mode = mode;
        const i = reframe();
        modal.querySelector('.ex-modal-legend').innerHTML = playLegend();   // 「這一年／這個月新解鎖」
        goFrame(i < 0 ? 0 : i);
        if (play.timer) schedule();
        syncPlayBar();
    }
    function setPlayCounty(county) {
        play.county = county;
        focusCounty();
        const i = reframe();
        if (i < 0) return;
        goFrame(i);
        if (play.timer) schedule();
    }
    function fillCountySelect(list) {
        const sel = modal.querySelector('.ex-play-county');
        sel.innerHTML = list.map(([c]) => `<option value="${c}">${esc(scopeName(c))}</option>`).join('')
            + '<option value="all">全島</option>';
        sel.value = play.county;
    }
    // 村里：縮放到選的縣市，其他縣市淡灰；全島回到本島全圖。move＝false 只更新淡灰範圍（資料更新時不動畫面）
    function focusCounty(move = true) {
        const svg = modal.querySelector('svg');
        if (play.level !== 'village' || !svg._cv) { play.dim = null; return; }
        if (play.county === 'all') {
            play.dim = null;
            if (move) svg._goRegion(defaultRegion);
            return;
        }
        play.dim = new Set();
        // 縮放範圍只算本島框內的村里：基隆的北方三島（彭佳嶼等）在本島框外，不讓畫面被拉走；
        // 整個縣市都在框外（金門、連江）才用全部
        const main = mainBox;
        const inMain = b => (b[0] + b[2]) / 2 >= main.x && (b[0] + b[2]) / 2 <= main.x + main.w && (b[1] + b[3]) / 2 >= main.y && (b[1] + b[3]) / 2 <= main.y + main.h;
        const own = svg._cv.items.filter(x => countyOf(x.code) === play.county);
        for (const x of svg._cv.items) if (countyOf(x.code) !== play.county) play.dim.add(x.code);
        const boxes = own.some(x => inMain(x.box)) ? own.filter(x => inMain(x.box)) : own;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const x of boxes) { x0 = Math.min(x0, x.box[0]); y0 = Math.min(y0, x.box[1]); x1 = Math.max(x1, x.box[2]); y1 = Math.max(y1, x.box[3]); }
        if (move && x0 < x1) {
            const px = (x1 - x0) * 0.06, py = (y1 - y0) * 0.06;
            svg._showTip(null);
            svg._setVb({ x: x0 - px, y: y0 - py, w: x1 - x0 + px * 2, h: y1 - y0 + py * 2 });
            modal.querySelectorAll('[data-region]').forEach(b => b.classList.remove('active'));
        }
    }
    function schedule() {
        clearTimeout(play.timer);
        if (play.i >= play.frames.length - 1) goFrame(defaultStart());   // 在最後一格按播放：從預設起點重播
        const wait = (play.mode === 'year' ? 1000 : 500) / play.speed;
        play.timer = setTimeout(function tick() {
            if (!play) return;
            goFrame(play.i + 1);
            if (play.i < play.frames.length - 1) play.timer = setTimeout(tick, wait);
            else { play.timer = 0; syncPlayBar(); }   // 播完停在最後一格（完整的地圖）
        }, wait);
        syncPlayBar();
    }
    function pausePlay() { if (play && play.timer) { clearTimeout(play.timer); play.timer = 0; syncPlayBar(); } }
    function togglePlay() { if (!play) return; if (play.timer) pausePlay(); else schedule(); }
    function syncPlayBar() {
        if (!play) return;
        const bar = modal.querySelector('.ex-play');
        const btn = bar.querySelector('.ex-play-btn');
        btn.textContent = play.timer ? '⏸' : '▶';
        btn.setAttribute('aria-label', play.timer ? '暫停' : '播放');
        const r = bar.querySelector('.ex-play-range');
        r.max = play.frames.length - 1;
        r.value = play.i;
        bar.querySelectorAll('[data-pmode]').forEach(b => b.classList.toggle('active', b.dataset.pmode === play.mode));
        bar.querySelectorAll('[data-pspeed]').forEach(b => b.classList.toggle('active', +b.dataset.pspeed === play.speed));
    }
    const playLegend = () => `<span class="ex-legend-item"><i class="sw fog"></i>未解鎖（迷霧）</span>
        <span class="ex-legend-item"><i class="sw lv" style="background:${PLAY_PAST_COLOR}"></i>之前已解鎖</span>
        <span class="ex-legend-item"><i class="sw lv" style="background:${PLAY_NOW_COLOR}"></i>這${play.mode === 'year' ? '一年' : '個月'}新解鎖</span>
        <span class="ex-legend-item ex-play-note">沒有日期的紀錄不顯示</span>`;
    // 換格直接換色（2026-11-27 維護者回饋：淡入看起來會閃一下，改為直接出現橘色）
    function goFrame(i) {
        const svg = modal.querySelector('svg');
        if (!play || !svg._cv || svg._level !== play.level) return;
        play.i = Math.max(0, Math.min(play.frames.length - 1, i));
        svg._cv.fills = fillsAt(play.i);
        svg._cv.dim = play.dim;                        // 村里：其他縣市淡灰
        svg._cv.noLines = play.level === 'village';    // 村里：不畫村里界線，只留縣市界
        paintCanvas(svg);
        const stamp = modal.querySelector('.ex-play-stamp'), t = frameText(play.i);
        stamp.querySelector('b').textContent = t.date;
        stamp.querySelector('span').textContent = t.line;
        syncPlayBar();
    }
    // ---------- 匯出影片（播放動畫存成 MP4；2026-11-27 維護者要求，GIF 分享受限所以不用） ----------
    // 做法見 js/video.js：能用 WebCodecs 就一格一格交給編碼器（不用等實際時間、卡頓不會進影片），否則退回 MediaRecorder 即時錄
    // 畫在不在畫面上的 canvas（按鈕、拉桿不會被錄進去）：上方暱稱（和成就卡片共用）、年月、＋幾個、累積；下方地圖
    // 地圖範圍＝目前畫面上看得到的區域（村里選了縣市時只算那個縣市）放到影片裡；從拉桿目前的位置播到最後，速度跟播放列
    // 比例（直式 9:16／方形 1:1）記在 localStorage fog-video；暱稱存在成就卡片的選項（fog-report）
    const VIDEO_KEY = 'fog-video';
    const VIDEO_SIZES = { portrait: [1080, 1920], square: [1080, 1080] };
    const VFONT = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
    const loadVideoPref = () => { try { return JSON.parse(localStorage.getItem(VIDEO_KEY)) || {}; } catch (e) { return {}; } };
    const saveVideoPref = o => { try { localStorage.setItem(VIDEO_KEY, JSON.stringify(o)); } catch (e) { /* 存不了只影響下次 */ } };
    let video = null;   // { ratio, fmt（videoSupport 的結果）, abort（製作中）, blob, name }

    const frameMs = () => (play.mode === 'year' ? 1000 : 500) / play.speed;
    function videoRange() {
        const from = play.i >= play.frames.length - 1 ? defaultStart() : play.i;
        const n = play.frames.length - from;
        return { from, n, ms: n * frameMs() + 3000 };   // 第一格多停 1 秒、最後一格多停 2 秒
    }

    async function openVideo() {
        if (!play) return;
        pausePlay();
        const box = modal.querySelector('.ex-video');
        const pref = loadVideoPref();
        const v = video = { ratio: VIDEO_SIZES[pref.ratio] ? pref.ratio : 'portrait', fmt: null, abort: null, blob: null, name: '' };
        if (!box._bound) {
            box._bound = true;
            box.addEventListener('click', e => {
                const b = e.target.closest('button');
                if (!b || !video) return;
                if (b.dataset.vratio) { video.ratio = b.dataset.vratio; saveVideoPref({ ...loadVideoPref(), ratio: video.ratio }); syncVideo(); }
                else if (b.dataset.vact === 'start') runVideo();
                else if (b.dataset.vact === 'share') shareVideo();
                else if (b.dataset.vact === 'close') closeVideo();
            });
            box.addEventListener('input', e => { if (e.target.classList.contains('ex-video-nick')) saveNickname(e.target.value.trim()); });
            // 地圖的拖曳、點選、滾輪縮放不要穿透面板
            for (const ev of ['pointerdown', 'pointerup', 'wheel', 'dblclick']) box.addEventListener(ev, e => e.stopPropagation());
        }
        const fmt = v.fmt = await videoSupport(...VIDEO_SIZES.portrait);
        if (video !== v || !play) return;   // 等待時已關掉
        if (!fmt) {
            box.innerHTML = `<b class="ex-video-title">🎬 匯出影片</b><p class="ex-video-note">這個瀏覽器不支援製作影片，請改用新版的 Chrome、Edge 或 iPhone 的 Safari。</p>
                <div class="ex-video-btns"><button type="button" data-vact="close">關閉</button></div>`;
            box.hidden = false;
            return;
        }
        const { from, ms } = videoRange();
        box.innerHTML = `<b class="ex-video-title">🎬 匯出影片</b>
            <label class="ex-video-row"><span>標題</span><input type="text" class="ex-video-nick" maxlength="24" placeholder="例如：${esc(NICK_SAMPLE)}"></label>
            <div class="ex-video-row"><span>比例</span><span class="ex-seg" role="group" aria-label="影片比例">
                <button type="button" data-vratio="portrait">直式 9:16</button><button type="button" data-vratio="square">方形 1:1</button></span></div>
            <p class="ex-video-note">從 ${esc(play.frames[from].label)} 播到最後（${play.speed}×），影片約 ${Math.round(ms / 1000)} 秒，${fmt.ext.toUpperCase()} 格式。
                地圖範圍是目前畫面上看得到的地方。${fmt.engine === 'recorder' ? '這個瀏覽器要即時錄製，會花和影片一樣長的時間，請不要切換到別的 App。' : ''}</p>
            <div class="ex-video-progress" hidden><i></i></div>
            <div class="ex-video-btns">
                <button type="button" data-vact="start" class="primary">${fmt.engine === 'recorder' ? '開始錄製' : '產生影片'}</button>
                <button type="button" data-vact="close">取消</button>
            </div>`;
        box.querySelector('.ex-video-nick').value = loadNickname();
        syncVideo();
        box.hidden = false;
    }
    function syncVideo() {
        modal.querySelectorAll('.ex-video [data-vratio]').forEach(b => b.classList.toggle('active', b.dataset.vratio === video.ratio));
    }
    function closeVideo() {
        if (!video) return;
        if (video.abort) video.abort.abort();
        video = null;
        modal.querySelector('.ex-video').hidden = true;
    }

    async function runVideo() {
        const box = modal.querySelector('.ex-video');
        const svg = modal.querySelector('svg');
        const nick = box.querySelector('.ex-video-nick').value.trim();
        const [W, H] = VIDEO_SIZES[video.ratio];
        const { from, n } = videoRange();
        const area = videoMapArea(svg);
        const bar = box.querySelector('.ex-video-progress'), fill = bar.querySelector('i');
        box.querySelectorAll('.ex-video-row, .ex-video-note').forEach(x => { x.hidden = true; });
        bar.hidden = false;
        const v = video;
        // 用實際要輸出的尺寸再確認一次（有些電腦的硬體編碼器只接受部分尺寸；不行才退回即時錄製）
        if (v.fmt.engine === 'webcodecs') {
            const f = await videoSupport(W, H);
            if (video !== v) return;
            if (f) v.fmt = f;
        }
        const doing = v.fmt.engine === 'recorder' ? '錄製中' : '產生中';
        box.querySelector('.ex-video-btns').innerHTML = `<span class="ex-video-status">${doing} 0%</span><button type="button" data-vact="close">取消</button>`;
        const status = box.querySelector('.ex-video-status');
        v.abort = new AbortController();
        const ms = frameMs();
        const t0 = performance.now();
        try {
            const out = await makeVideo(v.fmt, {
                width: W, height: H, count: n, signal: v.abort.signal,
                holdMs: i => ms + (i === 0 ? 1000 : 0) + (i === n - 1 ? 2000 : 0),
                draw: (ctx, i) => drawVideoFrame(ctx, svg, from + i, { W, H, nick, area }),
                onProgress: (r, k) => {
                    fill.style.width = `${Math.round(r * 100)}%`;
                    status.textContent = `${doing}：第 ${k} / ${n} 格（${Math.round(r * 100)}%），已花 ${((performance.now() - t0) / 1000).toFixed(1)} 秒`;
                },
            });
            if (video !== v) return;
            v.abort = null;
            v.blob = out.blob;
            v.name = `${BRAND.name}足跡動畫-${todayStr()}.${out.ext}`;
            // 錄完要使用者再按一次才分享（手機的分享選單要剛點過按鈕才能開）
            box.querySelector('.ex-video-btns').innerHTML = `<span class="ex-video-status">完成（${(out.blob.size / 1048576).toFixed(1)} MB，花 ${((performance.now() - t0) / 1000).toFixed(1)} 秒）</span>
                <button type="button" data-vact="share" class="primary">${canShareFile() ? '📤 分享／儲存' : '⬇ 下載影片'}</button>
                <button type="button" data-vact="close">關閉</button>`;
        } catch (e) {
            if (video !== v || (e && e.name === 'AbortError')) return;
            v.abort = null;
            box.querySelector('.ex-video-btns').innerHTML = `<span class="ex-video-status">❌ 影片製作失敗：${esc(e && e.message || String(e))}</span>
                <button type="button" data-vact="close">關閉</button>`;
        }
    }
    async function shareVideo() {
        const { blob, name } = video;
        const file = new File([blob], name, { type: blob.type });
        if (canShareFile(file)) {
            try { await navigator.share({ files: [file], title: name }); return; }
            catch (e) { if (e.name === 'AbortError') return; }
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    /**
     * 影片裡地圖的範圍（地圖座標 [x0, y0, x1, y1]）：畫面上看得到、而且不是淡灰（其他縣市）的區域外框，四周留一點空。
     * 畫面上有本島時只框本島框（含澎湖、綠島、蘭嶼）內的部分：金門、馬祖、北方三島在框外，
     * 一起框進來地圖會小很多（2026-11-27 維護者回饋：電腦畫面寬、整個框進直式影片太小）。只看金門或馬祖時照畫面範圍
     */
    function videoMapArea(svg) {
        const { r, vx, vy, s, ox, oy } = viewOf(svg);
        let v0 = vx - ox * s, w0 = vy - oy * s, v1 = v0 + r.width * s, w1 = w0 + r.height * s;
        const items = svg._cv.items.filter(x => !(play.dim && play.dim.has(x.code)));
        const hit = (b, a0, b0, a1, b1) => !(b[2] < a0 || b[0] > a1 || b[3] < b0 || b[1] > b1);
        const mb = mainBox;
        const m0 = Math.max(v0, mb.x), n0 = Math.max(w0, mb.y), m1 = Math.min(v1, mb.x + mb.w), n1 = Math.min(w1, mb.y + mb.h);
        if (m1 > m0 && n1 > n0 && items.some(x => hit(x.box, m0, n0, m1, n1))) [v0, w0, v1, w1] = [m0, n0, m1, n1];
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const x of items) {
            const b = x.box;
            if (!hit(b, v0, w0, v1, w1)) continue;
            x0 = Math.min(x0, Math.max(b[0], v0)); y0 = Math.min(y0, Math.max(b[1], w0));
            x1 = Math.max(x1, Math.min(b[2], v1)); y1 = Math.max(y1, Math.min(b[3], w1));
        }
        if (!(x1 > x0 && y1 > y0)) [x0, y0, x1, y1] = [v0, w0, v1, w1];
        const m = Math.max(x1 - x0, y1 - y0) * 0.03;
        return [x0 - m, y0 - m, x1 + m, y1 + m];
    }

    /** 影片的一格：底色（海）、上方文字、下方地圖（顏色跟著目前的淺色／深色主題） */
    function drawVideoFrame(ctx, svg, i, { W, H, nick, area }) {
        // 畫面上的地圖不動（2026-11-27 維護者回饋：電腦上地圖跟著一格一格走，看起來像在錄影），只把這一格的上色借給影片用
        const css = getComputedStyle(svg), v = n => css.getPropertyValue(n).trim();
        const t = frameText(i);
        const u = W / 400;   // 影片 1 個「畫面點」幾個像素（線寬、字級以 400 點寬的手機畫面為準）
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = v('--c-sidebar-bg');
        ctx.fillRect(0, 0, W, H);
        // 上方文字：標題（暱稱，沒填就不印）、年月、範圍・＋幾個・累積
        const pad = 22 * u;
        let y = pad;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        const text = (str, size, weight, color) => {
            ctx.font = `${weight} ${size * u}px ${VFONT}`;
            ctx.fillStyle = color;
            ctx.fillText(str, pad, y, W - pad * 2);
            y += size * u * 1.35;
        };
        if (nick) { text(nick, 24, 'bold', v('--c-text')); y += 4 * u; }
        text(t.date, 18, 'bold', v('--c-text'));
        text(t.line, 13, 'normal', v('--c-text-muted'));
        const top = y + 8 * u, foot = 26 * u;
        // 頁尾：網站名稱
        ctx.font = `normal ${10 * u}px ${VFONT}`;
        ctx.fillStyle = v('--c-text-muted');
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(BRAND.name, W - pad, H - 10 * u);
        // 地圖：area 放進 (pad/2, top)–(W - pad/2, H - foot)，置中
        const aw = W - pad, ah = H - foot - top;
        const [x0, y0, x1, y1] = area;
        const sm = Math.max((x1 - x0) / aw, (y1 - y0) / ah);   // 每個像素幾個地圖單位
        const mx0 = (x0 + x1) / 2 - (W / 2) * sm, my0 = (y0 + y1) / 2 - (ah / 2) * sm;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, top, W, ah);
        ctx.clip();
        const keep = svg._cv.fills;
        svg._cv.fills = fillsAt(i);
        try { paintMapTo(ctx, svg, { mx0, my0, s: sm * u, dpr: u, w: W / u, h: ah / u, tx: 0, ty: top }); }
        finally { svg._cv.fills = keep; }
        ctx.restore();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    /** 第 i 格的上色：之前已解鎖淺橘、這一格新解鎖橘 */
    function fillsAt(i) {
        const f = play.frames[i], fills = new Map();
        for (const t of playItems()) if (t.first < f.end) fills.set(t.code, t.first >= f.start ? PLAY_NOW_COLOR : PLAY_PAST_COLOR);
        return fills;
    }
    /** 播放範圍的總面積（km²）：鄉鎮或全島＝全部縣市；村里選了縣市＝那個縣市（或合併的一組） */
    function scopeArea() {
        let a = 0;
        for (const c of state.idx.county.values()) if (play.level === 'town' || play.county === 'all' || countyOf(c.code) === play.county) a += c.area || 0;
        return a;
    }
    /**
     * 第 i 格的文字：date「2026 年 11 月」；line「北北基・＋4 個村里・累積 1,356 個」（面積模式：累積 12.3% 面積）；
     * add「＋4 個村里」、cum「累積…」、where「北北基」給匯出影片分開排版
     */
    function frameText(i) {
        const f = play.frames[i];
        let n = 0, area = 0;
        for (const t of playItems()) if (t.first < f.end) { n++; area += t.area || 0; }
        const all = scopeArea();
        const cum = state.metric === 'area' && all > 0 ? `累積 ${fmtPct(area / all)} 面積` : `累積 ${n.toLocaleString()} 個`;
        const where = play.level === 'village' ? (play.county === 'all' ? '全島' : scopeName(play.county)) : '';
        const add = `＋${f.n.toLocaleString()} 個${UNIT_LABEL[play.level]}`;
        return { date: f.label, add, cum, where, line: [where, add, cum].filter(Boolean).join('・') };
    }

    return {
        get active() { return !!play; },
        get level() { return play ? play.level : null; },
        get mode() { return play ? play.mode : null; },
        start: startPlay,
        exit: exitPlay,
        rebuild: rebuildPlay,
        toggle: togglePlay,
        pause: pausePlay,
        setMode: setPlayMode,
        setCounty: setPlayCounty,
        setSpeed(v) { play.speed = v; syncPlayBar(); if (play.timer) schedule(); },
        step(d) { goFrame(play.i + d); },
        goFrame,
        openVideo,
    };
}
