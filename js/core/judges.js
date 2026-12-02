// 成就判定器：每種判定標準（定義的 judge.type）一個函式（移植說明 §7-1）
//
// 介面：judge(def, ix) → [成就, …]
//   def  一筆成就定義（data/achievements.json 的 defs；來源 tools/config/achievements.php）
//   ix   計算索引（js/core/compute.js 建立）：紀錄、所屬村里、首次解鎖時間、統計清單、已算出的成就（results）……
//   成就 { id, group, name, desc, icon, tier, progress, target, done, date, ...extra }（格式見 docs/SPEC.md §6）
// 一筆定義通常產生一個成就；里程碑（levels）與集點卡（stations）展開成多個
// 判定器不碰畫面、不讀檔；集點卡的格子另外記在 ix.cells（成就明細用）
// 手搓迷霧在 dashboard/explore_stats.php 為每種判定器寫一個 SQL 版本，輸出同樣的格式

import { DAY, ymd, year, minNull, maxOrNull, fill } from './fmt.js';

/** 一個成就（未達成時 date 為 null；progress 不超過 target） */
function achievement(id, group, name, desc, icon, tier, progress, target, date, extra = {}) {
    return { id, group, name, desc, icon, tier, progress: Math.min(progress, target), target,
             done: progress >= target, date: progress >= target ? date : null, ...extra };
}

/** 單一成就的定義：名稱、說明（{target}）、分區、補充說明（noteVars 為 null 時 note 為 null，表示沒有資料） */
function single(def, progress, target, date, extra = {}, noteVars = null) {
    const ex = { ...(def.section ? { section: def.section } : {}), ...extra };
    if (def.note) ex.note = noteVars ? fill(def.note, { target, ...noteVars }) : null;
    return achievement(def.id, def.group, def.name, fill(def.desc, { target }), def.icon, def.tier, progress, target, date, ex);
}

const nth = (f, k) => f.length >= k ? f[k - 1] : null;
export const isManual = (ix, i) => !!ix.K && ix.K[i] >= 3 && ix.K[i] <= 5 && !!ix.REF && ix.REF[i] >= 0;

// ---------------------------------------------------------------------
// 共用的索引（第一次用到時才建）
// ---------------------------------------------------------------------

/** 一個或多個點半徑內的紀錄：[筆數, 首次時間]（多點時同一筆只算一次） */
function radiusStat(ix, points, r) {
    let cnt = 0, first = null;
    const seen = points.length > 1 ? new Set() : null;
    for (const [la, lo] of points) {
        ix.pts.around(la, lo, r, i => {
            if (seen) { if (seen.has(i)) return; seen.add(i); }
            cnt++;
            const t = ix.T(i);
            if (t !== null) first = minNull(first, t);
        });
    }
    return [cnt, first];
}

/** 縣市制霸：每個縣市的鄉鎮是否全解鎖；日期＝最後一個鄉鎮的首次解鎖日 */
function conquerCells(ix) {
    return ix._conquer ??= ix.counties.map(c => {
        const done = c.towns_unlocked === c.towns;
        let date = null;
        if (done) date = maxOrNull(ix.towns.filter(t => t.county === c.code).map(t => t.first));
        return { code: c.code, name: c.name, done, date, progress: c.towns_unlocked, target: c.towns };
    });
}

/** 每日：當地日期 → 最早時間、縣市、鄉鎮（只計時間正常、落在鄉鎮內的紀錄） */
function dayRows(ix) {
    if (ix._days) return ix._days;
    const { S, vill, T } = ix;
    const dayMap = new Map();
    for (let i = 0; i < vill.length; i++) {
        const v = vill[i], t = T(i);
        if (v < 0 || t === null) continue;
        const d = Math.floor(t / DAY);
        let r = dayMap.get(d);
        if (!r) dayMap.set(d, r = { d, t, county: new Set(), town: new Set() });
        if (t < r.t) r.t = t;
        const ti = S.vills[v].ti;
        r.town.add(ti); r.county.add(S.towns[ti].county);
    }
    return ix._days = [...dayMap.values()].sort((a, b) => a.d - b.d);
}

/** 保護區：每個範圍內的紀錄數、首次時間（area 判定器用） */
function areaStats(ix) {
    if (ix._area) return ix._area;
    const { S, R, T } = ix;
    const n = new Int32Array(S.areaIndex ? S.areaIndex.ids.length : 0);
    const first = new Array(n.length).fill(null);
    if (S.areaIndex) {
        for (const i of ix.inside) {
            const t = T(i);
            S.areaIndex.each(R.lng[i], R.lat[i], a => { n[a]++; if (t !== null) first[a] = minNull(first[a], t); });
        }
    }
    return ix._area = { n, first };
}

/** 地點類：判定範圍內的 [筆數, 首次時間]，加上指定給這個地點的手動紀錄（kind 4） */
function placeStat(def, ix) {
    const j = def.judge;
    let cnt = 0, first = null;
    if (j.type === 'radius') {
        [cnt, first] = radiusStat(ix, j.points, j.radius);
    } else if (j.type === 'units') {
        for (const code of j.villages) {
            const v = ix.S.villIdx.get(code);
            if (v === undefined) continue;
            cnt += ix.villPN[v]; first = minNull(first, ix.villPFirst[v]);
        }
    } else {
        const A = areaStats(ix);
        for (const code of j.areas) {
            const a = ix.S.areaPos.get(code);
            if (a === undefined) continue;
            cnt += A.n[a]; first = minNull(first, A.first[a]);
        }
    }
    for (const i of ix.manualPlace.get(def.id) || []) { cnt++; const t = ix.T(i); if (t !== null) first = minNull(first, t); }
    return [cnt, first];
}

// ---------------------------------------------------------------------
// 判定器
// ---------------------------------------------------------------------

const place = (def, ix) => {
    const [cnt, first] = placeStat(def, ix);
    return [achievement(def.id, def.group, def.name, def.desc, def.icon, def.tier, cnt > 0 ? 1 : 0, 1, first,
                        { section: def.section, detail: true })];
};

export const JUDGES = {
    /** unit 解鎖數達 target；levels：里程碑（每個門檻一個，再加全制霸一級） */
    count(def, ix) {
        const j = def.judge, { firsts, total } = ix.units[j.unit];
        if (!j.levels) return [single(def, firsts.length, j.target, nth(firsts, j.target))];
        const out = [];
        for (const [m, tier] of j.levels) {
            if (m >= total) continue;
            out.push(achievement(`${j.unit}_${m}`, def.group, fill(def.name, { target: m }), fill(def.desc, { target: m }), def.icon, tier,
                                 firsts.length, m, nth(firsts, m), { section: def.section }));
        }
        out.push(achievement(`${j.unit}_all`, def.group, def.all_name, fill(def.all_desc, { target: total }), def.icon, 'legend',
                             firsts.length, total, nth(firsts, total), { section: def.section }));
        return out;
    },

    /** 縣市內所有鄉鎮都解鎖；codes＝只看這些縣市；cells＝輸出集點卡 */
    conquer(def, ix) {
        const j = def.judge;
        const cells = j.codes ? conquerCells(ix).filter(x => j.codes.includes(x.code)) : conquerCells(ix);
        return [single(def, cells.filter(x => x.done).length, cells.length, maxOrNull(cells.map(x => x.date)), j.cells ? { cells } : {})];
    },

    /** codes 這些 unit 都有足跡 */
    visit(def, ix) {
        const j = def.judge;
        const first = new Map(ix.lists[j.unit].filter(x => x.unlocked !== false).map(x => [x.code, x.first]));
        return [single(def, j.codes.filter(c => first.has(c)).length, j.codes.length, maxOrNull(j.codes.map(c => first.get(c) ?? null)))];
    },

    /** 單日走過的 unit 數達 target；date＝第一次達成的那天 */
    dayMax(def, ix) {
        const j = def.judge;
        let max = 0, date = null, bestDay = null, count = 0;
        for (const r of dayRows(ix)) {
            const v = r[j.unit].size;
            if (v > max) { max = v; bestDay = r.t; }
            if (v >= j.target) { count++; if (date === null) date = r.t; }
        }
        return [single(def, max, j.target, date, { detail: true }, bestDay !== null ? { count, date: ymd(bestDay), max } : null)];
    },

    /** 單一年度新解鎖的 unit 數達 target；date＝那一年第 target 個解鎖的時間 */
    yearMax(def, ix) {
        const j = def.judge;
        const byYear = new Map();
        for (const t of ix.units[j.unit].firsts) { const y = year(t); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(t); }
        let best = 0, date = null, bestYear = null;
        for (const [y, ts] of [...byYear].sort((a, b) => a[0] - b[0])) {
            if (ts.length > best) { best = ts.length; bestYear = y; }
            if (date === null && ts.length >= j.target) date = ts[j.target - 1];
        }
        return [single(def, best, j.target, date, { detail: true }, bestYear ? { year: String(bestYear), max: best } : null)];
    },

    /** 同一個 unit（目前只有村里）累積的紀錄數達 target；date＝最多的那個村里第 target 筆（時間正常者）的時間 */
    unitMax(def, ix) {
        const j = def.judge, { villN, vill, R } = ix;
        const top = ix.topVills = [...villN.keys()].filter(v => villN[v] > 0).sort((a, b) => villN[b] - villN[a]);
        const v0 = top.length ? top[0] : null;
        const max = v0 !== null ? villN[v0] : 0;
        let date = null;
        if (v0 !== null && max >= j.target) {
            const ts = [];
            for (let i = 0; i < vill.length; i++) if (vill[i] === v0 && ix.T(i) !== null) ts.push(R.time[i]);
            ts.sort((a, b) => a - b);
            date = ts.length >= j.target ? ts[j.target - 1] : null;
        }
        return [single(def, max, j.target, date, { detail: true }, v0 !== null ? { place: ix.villName(v0), max } : null)];
    },

    /** ids 這些成就全部達成（要排在它們後面）；date＝最後一個的達成日 */
    allOf(def, ix) {
        const list = def.judge.ids.map(id => ix.results.get(id));
        return [single(def, list.filter(a => a && a.done).length, list.length, maxOrNull(list.map(a => a ? a.date : null)))];
    },

    /** 集點卡：每格一個座標點（百岳 peaks.json、鐵道 rail.json）；鐵道另有路線制霸（part） */
    stations(def, ix) {
        const out = [];
        const { S } = ix;
        if (def.judge.src === 'peaks') {
            const r = S.peaks.radius;
            for (const l of S.peaks.lists) {
                const cells = l.peaks.map(([no, name, la, lo, ele]) => {
                    const [c, first] = radiusStat(ix, [[la, lo]], r);
                    return { code: no, name, done: c > 0, date: c > 0 ? first : null, progress: c > 0 ? 1 : 0, target: 1, ele, lat: la, lng: lo };
                });
                ix.cells.set(l.id, cells);
                const dd = cells.filter(c => c.done).map(c => c.date);
                out.push(achievement(l.id, def.group, l.name, l.desc, def.icon, l.tier, dd.length, cells.length, maxOrNull(dd), { cells, detail: true }));
            }
            return out;
        }
        const r = S.rail.radius, part = def.part;
        const stationStat = S.rail.stations.map(s => radiusStat(ix, s.pts, r));
        for (const card of S.rail.cards) {
            const cells = card.cells.map((c, k) => {
                const s = S.rail.stations[c.s];
                const [cnt, first] = stationStat[c.s];
                const cell = { code: k + 1, name: s.name, done: cnt > 0, date: cnt > 0 ? first : null, progress: cnt > 0 ? 1 : 0, target: 1,
                               lat: s.lat, lng: s.lng, st: c.s };
                for (const key of ['grade', 'tier', 'lines', 'colors']) if (c[key] !== undefined) cell[key] = c[key];
                return cell;
            });
            for (const p of card.parts) {
                const lc = p.cells.map(k => cells[k]);
                ix.cells.set(p.id, lc);
                const ld = lc.filter(c => c.done).map(c => c.date);
                out.push(achievement(p.id, card.group, p.name, fill(part.desc, { target: lc.length }), part.icon, '', ld.length, lc.length, maxOrNull(ld),
                                     { section: part.section, detail: true }));
            }
            ix.cells.set(card.id, cells);
            const dd = cells.filter(c => c.done).map(c => c.date);
            out.push(achievement(card.id, card.group, card.name, card.desc, def.icon, '', dd.length, cells.length, maxOrNull(dd),
                                 { section: card.section, cells, detail: true }));
        }
        return out;
    },

    // 地點類：radius（座標＋半徑，任一點）、units（村里）、area（保護區範圍）
    radius: place,
    units: place,
    area: place,

    /** 節慶（年份集章卡）：一個章都沒有就不列出；日期＝第一個章 */
    festYears(def, ix) {
        return festival(def, ix, festYears(festDef(def), ix, ix.manualPlace.get(def.id)), 'years');
    },

    /** 民俗活動（地點集章卡） */
    festPlaces(def, ix) {
        return festival(def, ix, festPlaces(def.judge, ix), 'places');
    },
};

function festival(def, ix, cells, kind) {
    ix.cells.set(def.id, cells);
    if (!cells.length) return [];
    const summary = fill(def.summary, { count: cells.length, total: def.judge.places ? def.judge.places.length : 0 });
    const dates = cells.map(c => c.date).filter(t => t !== null);
    return [achievement(def.id, def.group, def.name, def.desc, def.icon, def.tier, 1, 1, dates.length ? Math.min(...dates) : null,
                        { cells, detail: true, scene: def.scene, kind, summary })];
}

/** 年份集章卡的判定參數（戳章上方的字在定義上） */
export const festDef = def => ({ ...def.judge, stamp_top: def.stamp_top });

// ---------------------------------------------------------------------
// 節慶與民俗活動（明細也會用到）
// ---------------------------------------------------------------------

/**
 * 節慶活動的每一屆 [{ year, start, end, t0, t1 }]（start、end：'YYYY-MM-DD'，含 end 當天；t0、t1：秒，t1 不含）
 * 設定檔的年份之後用預設值推算到 now 那一年
 * @param f  judge（seasons、default）
 */
export function festSeasons(f, now) {
    const list = f.seasons.map(([year, start, end]) => ({ year, start, end }));
    const lastYear = new Date(now * 1000).getUTCFullYear();
    for (let y = list.length ? list[list.length - 1].year + 1 : lastYear; y <= lastYear; y++) {
        list.push({ year: y, start: `${y}-${f.default[0]}`, end: `${y + 1}-${f.default[1]}` });
    }
    const sec = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000;
    for (const s of list) { s.t0 = sec(s.start); s.t1 = sec(s.end) + DAY; }
    return list;
}

/**
 * 節慶活動有去過的年份（新到舊）[{ year, date, auto, manual: [紀錄編號] }]
 * 自動：範圍內、活動期間、hours 之間（含迄的整點）的紀錄；手動（kind 4、target 為這個活動）：日期落在哪一屆
 * date＝那一年最早的時間（auto＝自動紀錄的最早時間）
 * @param f      festDef(def)
 * @param hits   有給陣列時放入算進去的自動紀錄編號（明細小地圖用）
 */
export function festYears(f, ix, manualIdx, hits = null) {
    const { T } = ix;
    const seasons = festSeasons(f, ix.now);
    const seasonOf = t => seasons.find(s => t >= s.t0 && t < s.t1) || null;
    const lo = f.hours[0] * 3600, hi = f.hours[1] * 3600;
    const by = new Map();
    const cell = y => { let c = by.get(y); if (!c) by.set(y, c = { year: y, date: null, auto: null, manual: [] }); return c; };
    const seen = new Set();
    for (const [la, lng] of f.points) ix.pts.around(la, lng, f.radius, i => {
        if (seen.has(i)) return;
        seen.add(i);
        if (isManual(ix, i)) return;
        const t = T(i);
        if (t === null) return;
        const sod = ((t % DAY) + DAY) % DAY;
        if (sod < lo || sod > hi) return;
        const s = seasonOf(t);
        if (!s) return;
        const c = cell(s.year);
        c.auto = minNull(c.auto, t);
        if (hits) hits.push(i);
    });
    for (const i of manualIdx || []) {
        const t = T(i);
        const s = t !== null ? seasonOf(t) : null;
        if (s) cell(s.year).manual.push(i);
    }
    for (const c of by.values()) {
        c.date = c.auto;
        for (const i of c.manual) c.date = minNull(c.date, T(i));
        Object.assign(c, { top: f.stamp_top || '', label: String(c.year), bottom: c.auto ? '' : '✋ 手動' });
    }
    return [...by.values()].sort((a, b) => b.year - a.year);
}

/**
 * 地點型集章（月老巡禮）：每個地點 radius 內有足跡就蓋章（不限時間；手動紀錄為 kind 3，target 為「id#代號」）
 * @param f  judge（places、radius）
 * @returns 有蓋章的地點（新到舊；時間不明的排最後）[{ code, name, region, top, label, bottom, date, auto, any, manual }]
 *          auto＝自動紀錄的最早時間；any＝有自動紀錄（時間可能不明）
 */
function festPlaces(f, ix) {
    const out = [];
    for (const p of f.places) {
        let auto = null, any = false;
        const manual = [];
        ix.pts.around(p.lat, p.lng, f.radius, i => {
            if (isManual(ix, i)) { manual.push(i); return; }
            any = true;
            const t = ix.T(i);
            if (t !== null) auto = minNull(auto, t);
        });
        if (!any && !manual.length) continue;
        let date = auto;
        for (const i of manual) date = minNull(date, ix.T(i));
        out.push({ code: p.code, name: p.name, region: p.region, top: p.region, label: p.short, bottom: any ? '' : '✋ 手動',
                   date, auto, any, manual });
    }
    return out.sort((a, b) => (b.date ?? -Infinity) - (a.date ?? -Infinity));
}
