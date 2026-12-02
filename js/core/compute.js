// 迷霧探索計算核心：紀錄 → 所屬村里 → 解鎖統計、成就、成就明細
// 改寫自原專案 dashboard/explore_stats.php（規格見 docs/SPEC.md §3、§6）
//
// 與原專案的差異：
// - 照片數只在照片模式輸出到鄉鎮、村里的 n（給「制霸五色」上色）；其餘統計只看首次解鎖時間；以張數計算的成就（regular 老地方）只在照片模式出現
// - 鄉鎮由村里代碼前 8 碼推得
// - 文字「拍照」改為「有足跡」，「張」改為「筆」（照片模式的老地方除外）

import { PolygonIndex, PointIndex, toGeoJSON } from './geo.js';
import { DAY, pad, ymd, md, hm, year, fmtInt, fmtNum, minNull, fill } from './fmt.js';
import { JUDGES, isManual, festYears, festSeasons, festDef } from './judges.js';

// 台灣範圍（含東沙、太平島）；範圍外的紀錄不參與任何計算
const BOUNDS = { lng0: 114, lng1: 124.7, lat0: 10, lat1: 26.5 };
const VILL_TARGET = 'village:';   // kind 5（迷霧地圖補點）的 targets 前綴，同 js/manual.js

// =====================================================================
// 靜態資料準備（索引建一次，之後每次計算共用）
// =====================================================================

/**
 * @param d  { units, achievements, peaks, rail, villagesTopo, areasTopo }（data/ 下的 JSON）
 */
export function prepareStatic(d) {
    const S = { ...d };
    S.villIndex = new PolygonIndex(d.villagesTopo, 'villages');
    S.areaIndex = d.areasTopo ? new PolygonIndex(d.areasTopo, 'areas') : null;

    // 村里、鄉鎮的索引與對照
    S.towns = d.units.towns.map(([code, county, countyName, name, area]) => ({ code, county, countyName, name, area }));
    S.townIdx = new Map(S.towns.map((t, i) => [t.code, i]));
    S.vills = d.units.villages.map(([code, town, name, area]) => ({ code, town, name, area, ti: S.townIdx.get(town) }));
    S.villIdx = new Map(S.vills.map((v, i) => [v.code, i]));
    // TopoJSON 的幾何順序 → units 的村里索引
    S.topoToVill = Int32Array.from(S.villIndex.ids, id => S.villIdx.has(id) ? S.villIdx.get(id) : -1);
    S.areaPos = S.areaIndex ? new Map(S.areaIndex.ids.map((id, i) => [id, i])) : new Map();
    return S;
}

// =====================================================================
// 計算
// =====================================================================

/**
 * @param R     紀錄 { lat: Float64Array, lng: Float64Array, time: Float64Array（NaN＝不明），
 *              kind?: Uint8Array（3 手動紀錄、4 以範圍判定地點的手動紀錄）, ref?: Int32Array（手動紀錄編號，其他 -1）,
 *              targets?: string[]（手動紀錄編號 → 地點成就 id，kind 4 用；kind 5 為 'village:村里代碼'）}
 *              kind 4 的座標只是代表點：不參與村里、半徑、保護區判定，只讓 targets 指定的地點成就解鎖
 *              kind 5（迷霧地圖補點）的座標也只是代表點：依 targets 的村里代碼解鎖該村里（連帶鄉鎮、縣市、旅行類），
 *              不參與半徑、保護區、以村里判定的地點成就
 * @param S     prepareStatic() 的結果
 * @param opts  { mode: 'photo' | 'visit', now: 未來時間上限（unix 秒，預設 現在 + 14 小時） }
 * @returns     { stats, ctx }：stats 為統計＋成就（格式同原專案 type=stats，去掉照片數）；ctx 供 detail() 使用
 */
export function compute(R, S, opts = {}) {
    const mode = opts.mode || 'visit';
    const now = opts.now ?? Math.floor(Date.now() / 1000) + 14 * 3600;
    const n = R.lat.length;
    const valid = t => t > 0 && t < now;   // NaN 也是 false
    const T = i => valid(R.time[i]) ? R.time[i] : null;

    // ---------- ① 所屬村里（同一座標只判定一次） ----------

    const K = R.kind || null, REF = R.ref || null;
    const inBounds = new Uint8Array(n);
    const vill = new Int32Array(n).fill(-1);
    const cache = new Map();
    const inside = [];
    const manualPlace = new Map();   // 地點成就 id → kind 4 的紀錄編號
    for (let i = 0; i < n; i++) {
        if (K && K[i] === 4) {
            const tg = R.targets && REF ? R.targets[REF[i]] : null;
            if (tg) { if (!manualPlace.has(tg)) manualPlace.set(tg, []); manualPlace.get(tg).push(i); }
            continue;
        }
        if (K && K[i] === 5) {
            const tg = R.targets && REF ? R.targets[REF[i]] : null;
            const v = tg && tg.startsWith(VILL_TARGET) ? S.villIdx.get(tg.slice(VILL_TARGET.length)) : undefined;
            vill[i] = v === undefined ? -1 : v;
            continue;
        }
        const la = R.lat[i], lo = R.lng[i];
        if (!(la >= BOUNDS.lat0 && la <= BOUNDS.lat1 && lo >= BOUNDS.lng0 && lo <= BOUNDS.lng1)) continue;
        inBounds[i] = 1;
        inside.push(i);
        const key = Math.round(la * 1e5) * 16777216 + Math.round(lo * 1e5);
        let v = cache.get(key);
        if (v === undefined) {
            const g = S.villIndex.find(lo, la);
            v = g < 0 ? -1 : S.topoToVill[g];
            cache.set(key, v);
        }
        vill[i] = v;
    }
    const pts = new PointIndex(R.lat, R.lng, Int32Array.from(inside));

    // ---------- 村里、鄉鎮彙總 ----------

    const nv = S.vills.length, nt = S.towns.length;
    const villN = new Int32Array(nv), villFirst = new Array(nv).fill(null);
    const townN = new Int32Array(nt), townFirst = new Array(nt).fill(null);
    // 以村里判定的地點成就用：不含 kind 5（迷霧地圖補點只解鎖村里本身）
    const villPN = new Int32Array(nv), villPFirst = new Array(nv).fill(null);
    for (let i = 0; i < n; i++) {
        const v = vill[i];
        if (v < 0) continue;
        const t = T(i), ti = S.vills[v].ti;
        villN[v]++; townN[ti]++;
        if (t !== null) { villFirst[v] = minNull(villFirst[v], t); townFirst[ti] = minNull(townFirst[ti], t); }
        if (K && K[i] === 5) continue;
        villPN[v]++;
        if (t !== null) villPFirst[v] = minNull(villPFirst[v], t);
    }

    const villages = [];
    const villByTown = new Map();   // ti → [總數, 已解鎖, 總面積, 已解鎖面積]
    let villTotalArea = 0, villUnlockedArea = 0;
    S.vills.forEach((v, i) => {
        let b = villByTown.get(v.ti);
        if (!b) villByTown.set(v.ti, b = [0, 0, 0, 0]);
        b[0]++; b[2] += v.area; villTotalArea += v.area;
        if (villN[i] > 0) {
            b[1]++; b[3] += v.area; villUnlockedArea += v.area;
            villages.push({ code: v.code, town: v.town, name: v.name, area: v.area, first: villFirst[i], ...(mode === 'photo' ? { n: villN[i] } : {}) });
        }
    });

    const towns = [];
    const countyMap = new Map();
    let townTotalArea = 0, townUnlockedArea = 0, townsUnlocked = 0;
    S.towns.forEach((t, i) => {
        const unlocked = townN[i] > 0;
        const vb = villByTown.get(i) || [0, 0, 0, 0];
        towns.push({ code: t.code, county: t.county, name: t.name, area: t.area, first: townFirst[i], unlocked,
                     ...(mode === 'photo' ? { n: townN[i] } : {}),
                     villages: vb[0], villages_unlocked: vb[1],
                     village_area: round(vb[2], 3), village_area_unlocked: round(vb[3], 3) });
        townTotalArea += t.area;
        if (unlocked) { townUnlockedArea += t.area; townsUnlocked++; }
        let c = countyMap.get(t.county);
        if (!c) countyMap.set(t.county, c = { code: t.county, name: t.countyName, area: 0, first: null, unlocked: false,
                                               towns: 0, towns_unlocked: 0, town_area_unlocked: 0,
                                               villages: 0, villages_unlocked: 0, village_area_unlocked: 0 });
        c.area += t.area; c.towns++; c.villages += vb[0]; c.villages_unlocked += vb[1]; c.village_area_unlocked += vb[3];
        if (unlocked) {
            c.unlocked = true; c.towns_unlocked++; c.town_area_unlocked += t.area;
            c.first = minNull(c.first, townFirst[i]);
        }
    });
    const counties = [...countyMap.values()];
    let countyTotalArea = 0, countyUnlockedArea = 0;
    for (const c of counties) {
        for (const k of ['area', 'town_area_unlocked', 'village_area_unlocked']) c[k] = round(c[k], 3);
        countyTotalArea += c.area;
        if (c.unlocked) countyUnlockedArea += c.area;
    }

    const summary = {
        county: { total: counties.length, unlocked: counties.filter(c => c.unlocked).length,
                  area: round(countyTotalArea, 1), area_unlocked: round(countyUnlockedArea, 1) },
        town: { total: towns.length, unlocked: townsUnlocked, area: round(townTotalArea, 1), area_unlocked: round(townUnlockedArea, 1) },
        village: { total: nv, unlocked: villages.length, area: round(villTotalArea, 1), area_unlocked: round(villUnlockedArea, 1) },
    };

    // ---------- 成就：依定義清單（achievements.json 的 defs）逐筆呼叫判定器（js/core/judges.js） ----------

    const firstsOf = items => items.map(x => x.first).filter(v => v !== null).sort((a, b) => a - b);
    const villName = v => {
        const x = S.vills[v], t = S.towns[x.ti];
        return `${t.countyName} ${t.name} ${x.name || '（無名稱）'}`;
    };
    const ix = {
        mode, now, S, R, T, K, REF, pts, vill, inside, manualPlace, villN, villPN, villPFirst, villName,
        counties, towns,
        lists: { county: counties, town: towns, village: villages },
        units: { county: { firsts: firstsOf(counties), total: counties.length }, town: { firsts: firstsOf(towns), total: towns.length },
                 village: { firsts: firstsOf(villages), total: nv } },
        results: new Map(),   // 已算出的成就（allOf 用）
        cells: new Map(),     // 成就 id → 集點卡格子（明細用；鐵道路線制霸也有）
        defOf: new Map(),     // 成就 id → 定義（明細用）
        topVills: null,       // unitMax：紀錄數由多到少的村里（明細用）
    };
    const achievements = [];
    for (const def of S.achievements.defs) {
        const j = def.judge;
        if (j.modes && !j.modes.includes(mode)) continue;
        const judge = JUDGES[j.type];
        if (!judge) throw new Error(`不認得的判定器：${j.type}`);
        for (const a of judge(def, ix)) {
            achievements.push(a);
            ix.results.set(a.id, a);
            ix.defOf.set(a.id, def);
        }
    }

    const stats = { ok: true, mode, generated: Math.floor(Date.now() / 1000), summary, counties, towns, villages, achievements };
    const ctx = { R, S, mode, now, vill, inBounds, pts, T, valid, villN, villFirst, villages, achievements,
                  cells: ix.cells, defOf: ix.defOf, villName, topVills: ix.topVills, K, REF, manualPlace };
    return { stats, ctx };
}

// =====================================================================
// 成就明細（格式同原專案 type=detail，去掉照片數）：依定義的判定器分派；欄位與說明文字在 achievements.json 的 details
// =====================================================================

export function detail(ctx, id) {
    const { R, S, vill, T } = ctx;
    const a = ctx.achievements.find(x => x.id === id);
    if (!a || !a.detail) return { ok: false, error: '這個成就沒有明細' };
    const def = ctx.defOf.get(id), j = def.judge;
    const tx = S.achievements.details[def.detail];
    const columns = tx.columns;
    let rows = [], note = null, geo = null, addInfo = null, nameFirst = false;

    if (j.type === 'dayMax') {
        const byCounty = j.unit === 'county';
        // 每天每個鄉鎮的第一筆時間 → 依造訪順序列出鄉鎮
        const perDay = new Map();   // 日 → Map(ti → 最早時間)
        for (let i = 0; i < R.lat.length; i++) {
            const v = vill[i], t = T(i);
            if (v < 0 || t === null) continue;
            const d = Math.floor(t / DAY), ti = S.vills[v].ti;
            let m = perDay.get(d);
            if (!m) perDay.set(d, m = new Map());
            if (!m.has(ti) || t < m.get(ti)) m.set(ti, t);
        }
        for (const [d, m] of perDay) {
            const list = [...m].sort((x, y) => x[1] - y[1]);
            const cs = [...new Set(list.map(([ti]) => S.towns[ti].countyName))];
            const nc = new Set(list.map(([ti]) => S.towns[ti].county)).size, nt = list.length;
            if ((byCounty ? nc : nt) < j.target) continue;
            rows.push({ date: list[0][1], value: byCounty ? nc : nt, hit: true,
                        cells: [ymd(d * DAY), byCounty ? `${nc} 個縣市` : `${nt} 個鄉鎮`, cs.join('、')],
                        items: list.map(([ti]) => `${S.towns[ti].countyName} ${S.towns[ti].name}`), items_label: `走過的 ${nt} 個鄉鎮` });
        }
        note = fill(tx.note, { count: rows.length });
    } else if (j.type === 'yearMax') {
        const vs = ctx.villages.filter(v => v.first !== null).sort((x, y) => x.first - y.first);
        const years = new Map();
        for (const v of vs) { const y = year(v.first); if (!years.has(y)) years.set(y, []); years.get(y).push(v); }
        for (const [y, list] of years) {
            rows.push({ date: y, value: list.length, hit: list.length >= j.target,
                        cells: [`${y} 年`, `${list.length} 個村里`, list.length >= j.target ? '✓ 達成' : ''],
                        items: list.map(v => `${md(v.first)} ${ctx.villName(S.villIdx.get(v.code))}`), items_label: '依解鎖順序' });
        }
        note = fill(tx.note, { target: j.target });
    } else if (j.type === 'unitMax') {
        for (const v of (ctx.topVills || []).slice(0, 20)) {
            const n = ctx.villN[v], first = ctx.villFirst[v];
            rows.push({ date: first ?? 0, value: n, hit: n >= j.target,
                        cells: [ctx.villName(v), `${fmtInt(n)} 張`, first ? ymd(first) : '—'] });
        }
        note = fill(tx.note, { target: j.target });
    } else if (j.type === 'stations') {
        const isPeak = j.src === 'peaks';
        const cells = ctx.cells.get(id);
        let done = 0;
        for (const c of cells) {
            const label = isPeak ? `#${c.code} ${c.name}（${fmtNum(c.ele)} m）` : c.name + (c.grade ? `（${c.grade}站）` : '');
            if (!c.done) {
                // 未到：可以手動加入（座標取山頂或車站的第一個點）
                const p0 = isPeak ? [c.lat, c.lng] : S.rail.stations[c.st].pts[0];
                rows.push({ date: -1, value: 0, hit: false, cells: [label, `尚未${tx.verb}`],
                            add: { target: `${id}#${c.code}`, label: c.name, lat: p0[0], lng: p0[1], area: false } });
                continue;
            }
            done++;
            // 手動紀錄各列一行（可刪除）；其他紀錄合成一行
            const at = isPeak ? [[c.lat, c.lng]] : S.rail.stations[c.st].pts;
            const { manual, other } = splitManual(ctx, at, isPeak ? S.peaks.radius : S.rail.radius);
            if (other.length || !manual.length) {
                let f = null;
                for (const i of other) { const t = T(i); if (t !== null) f = minNull(f, t); }
                rows.push({ date: f ?? 0, value: 1, hit: true, cells: [label, f ? ymd(f) : '時間不明'] });
            }
            for (const i of manual) {
                const t = T(i);
                rows.push({ date: t ?? 0, value: 1, hit: true, cells: [label, `✋ ${t ? ymd(t) : '日期不明'}`], manual: ctx.REF[i] });
            }
        }
        note = fill(tx.note, { done, total: cells.length });
        geo = { marks: cells.map(c => [c.lat, c.lng, isPeak ? `#${c.code} ${c.name}` : c.name, c.done, c.code]) };   // code：手動加入時預先帶入
    } else if (j.type === 'festPlaces') {
        // 地點型集章：每個地點一列（未蓋章的可手動加入；手動紀錄另列，可刪除）；小地圖標出全部地點
        const got = new Map(ctx.cells.get(id).map(c => [c.code, c]));
        nameFirst = true;
        for (const p of j.places) {
            const label = `${p.name}（${p.region}）`, c = got.get(p.code);
            if (!c) {
                rows.push({ date: -1, value: 0, hit: false, cells: [label, '尚未造訪'],
                            add: { target: `${id}#${p.code}`, label: p.name, lat: p.lat, lng: p.lng, area: false } });
                continue;
            }
            if (c.any) rows.push({ date: c.auto ?? 0, value: 1, hit: true, cells: [label, c.auto ? ymd(c.auto) : '時間不明'] });
            for (const i of c.manual) {
                const t = T(i);
                rows.push({ date: t ?? 0, value: 1, hit: true, cells: [label, `✋ ${t ? ymd(t) : '日期不明'}`], manual: ctx.REF[i] });
            }
        }
        note = fill(tx.note, { done: got.size, total: j.places.length });
        geo = { marks: j.places.map(p => [p.lat, p.lng, p.name, got.has(p.code), null]) };
    } else if (j.type === 'festYears') {
        // 年份型集章：每年一列（手動紀錄另列，可刪除）；可手動加入還沒蓋章的年份
        const cells = ctx.cells.get(id);
        for (const c of cells) {
            if (c.auto) rows.push({ date: c.auto, value: 1, hit: true, cells: [`${c.year} 年`, `${ymd(c.auto)} ${hm(c.auto)}`] });
            for (const i of c.manual) {
                rows.push({ date: T(i) ?? 0, value: 1, hit: true, cells: [`${c.year} 年`, '✋ 手動加入'], manual: ctx.REF[i] });
            }
        }
        note = fill(tx.note, { count: cells.length, from: `${pad(j.hours[0])}:00`, to: `${pad(j.hours[1])}:00` });
        // 小地圖：範圍＋算進去的紀錄位置（期間內、時段內；最多 500 筆，新到舊）
        const hits = [];
        festYears(festDef(def), ctx, null, hits);
        const recent = hits.sort((x, y) => R.time[y] - R.time[x]).slice(0, 500);
        geo = { points: j.points, radius: j.radius, photos: recent.map(i => [+R.lat[i].toFixed(5), +R.lng[i].toFixed(5)]) };
        // 手動加入：選年份（以那一屆的開城日中午記錄；只算這個成就，不解鎖村里）
        const have = new Set(cells.map(c => c.year));
        const today = ymd(ctx.now - 6 * 3600);   // now 是現在＋14 小時；當地（UTC+8）今天
        const years = festSeasons(j, ctx.now).filter(s => !have.has(s.year) && s.start <= today).map(s => ({ year: s.year, date: s.start, range: `${s.start} ～ ${s.end}` }));
        addInfo = { target: id, label: def.name, lat: j.points[0][0], lng: j.points[0][1], area: true, years };
    } else {
        // 地點（radius、units、area）：每次造訪（以天為單位）
        const hits = placeRecords(ctx, def);
        const days = new Map(), manualDays = new Set();
        let bad = 0;
        for (const i of hits) {
            const t = T(i);
            if (isManual(ctx, i)) {
                // 手動紀錄各列一行（可刪除），不併入當天
                rows.push({ date: t ?? 0, value: 1, hit: true, cells: [t ? ymd(t) : '日期不明', '✋ 手動加入'], manual: ctx.REF[i] });
                if (t !== null) manualDays.add(Math.floor(t / DAY));
                continue;
            }
            if (t === null) { bad++; continue; }
            const d = Math.floor(t / DAY);
            const r = days.get(d);
            if (!r) days.set(d, [t, t]);
            else { if (t < r[0]) r[0] = t; if (t > r[1]) r[1] = t; }
        }
        for (const [d, [t0, t1]] of days) {
            rows.push({ date: t0, value: 1, hit: true, cells: [ymd(d * DAY), t0 === t1 ? hm(t0) : `${hm(t0)} – ${hm(t1)}`] });
        }
        note = fill(tx.note, { days: new Set([...days.keys(), ...manualDays]).size }) + (bad ? fill(tx.note_bad, { bad }) : '');
        // 小地圖：地點本身與在此的紀錄位置（最多 500 筆，新到舊；範圍類手動紀錄的代表點不畫）
        const recent = hits.filter(i => !(ctx.K && ctx.K[i] === 4))
            .sort((x, y) => (R.time[y] || 0) - (R.time[x] || 0)).slice(0, 500);
        geo = { photos: recent.map(i => [+R.lat[i].toFixed(5), +R.lng[i].toFixed(5)]) };
        if (j.points) { geo.points = j.points; geo.radius = j.radius; }
        else if (S.shapesTopo) geo.shape = toGeoJSON(S.shapesTopo, 'shapes', def.id);
        // 手動加入：有座標的用第一個點（kind 3，連帶解鎖所在村里）；以範圍判定的用代表點（kind 4，只算這個地點）
        const at = j.points ? j.points[0] : def.rep;
        if (at) addInfo = { target: def.id, label: def.name, lat: at[0], lng: at[1], area: !j.points };
    }

    const sort = j.type === 'unitMax' ? 'value' : 'date';
    rows.sort((x, y) => y[sort] - x[sort]);
    return { ok: true, id, name: a.name, desc: a.desc, sort, columns, rows, note, geo, add: addInfo, nameFirst };
}

/** 地點範圍內的紀錄編號 */
function placeRecords(ctx, def) {
    const { R, S, vill, pts } = ctx;
    const j = def.judge;
    const out = [];
    if (j.points) {
        const seen = new Set();
        for (const [la, lo] of j.points) pts.around(la, lo, j.radius, i => { if (!seen.has(i)) { seen.add(i); out.push(i); } });
    } else if (j.villages) {
        const want = new Set(j.villages.map(c => S.villIdx.get(c)));
        for (let i = 0; i < vill.length; i++) if (vill[i] >= 0 && want.has(vill[i]) && !(ctx.K && ctx.K[i] === 5)) out.push(i);
    } else if (j.areas && S.areaIndex) {
        const want = new Set(j.areas.map(c => S.areaPos.get(c)));
        for (let i = 0; i < R.lat.length; i++) {
            if (!ctx.inBounds[i]) continue;
            let hit = false;
            S.areaIndex.each(R.lng[i], R.lat[i], a => { if (want.has(a)) { hit = true; return true; } });
            if (hit) out.push(i);
        }
    }
    for (const i of ctx.manualPlace.get(def.id) || []) out.push(i);
    return out;
}


/** 一個或多個點半徑內的紀錄，分成手動紀錄與其他 */
function splitManual(ctx, points, r) {
    const seen = new Set(), manual = [], other = [];
    for (const [la, lo] of points) ctx.pts.around(la, lo, r, i => {
        if (seen.has(i)) return;
        seen.add(i);
        (isManual(ctx, i) ? manual : other).push(i);
    });
    return { manual, other };
}

/** 四捨五入到 d 位小數（先取 15 位有效數字，避免 58.0555 這類二進位誤差讓結果偏低；同 PHP round） */
function round(x, d) {
    const f = 10 ** d;
    return Math.round(+(x * f).toPrecision(15)) / f;
}
