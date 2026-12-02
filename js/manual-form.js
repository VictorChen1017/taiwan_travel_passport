// 「我去過」手動紀錄的表單：加入表單、集點卡搜尋選單、送出、刪除確認（成就明細彈窗用；移植說明 §7-1 第三階段）
//
// 讀寫都透過傳入的 manual 介面（{ list, item, add, remove }；護照包 js/manual.js、手搓迷霧包 manual_visits.php），
// 本檔不碰資料；加入或刪除成功後由外面重新計算並重開明細
//   openAddForm(scope, anchor, info)       在 anchor 後面打開加入表單（scope 內同時只開一個）
//   openPicker(scope, anchor, rows, isPeak) 集點卡搜尋選單：輸入名稱篩選未到的項目
//   submitAddForm(form, manual)            送出（日期檢查、錯誤訊息）
//   deleteManual(ref, manual)              確認後刪除一筆
// 表單裡的按鈕用 data-mok、data-mcancel、data-mrow 標示，由呼叫端的點擊事件分派

import { fmtDate, esc } from './cards/common.js';

/** 今天（本機時間）YYYY-MM-DD */
export const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** 在 anchor 後面打開加入表單（同時只開一個）；info：明細的 add（target、label、lat、lng、area、years?） */
export function openAddForm(scope, anchor, info) {
    scope.querySelectorAll('.ex-mform').forEach(f => f.remove());
    const f = document.createElement('div');
    f.className = 'ex-mform';
    if (info.years) {
        // 節慶活動：選年份（以那一屆的開城日記錄）
        f.innerHTML = `<div class="ex-mform-title">✋ 手動加入「${esc(info.label)}」</div>
                <label>哪一年 <select>${info.years.slice().reverse().map(y => `<option value="${y.date}">${y.year} 年（${y.range}）</option>`).join('')}</select></label>
                <div class="ex-mform-hint">記在那一屆的開城日；只算這個成就，不會解鎖村里。</div>
                <div class="ex-mform-msg" hidden></div>
                <div class="ex-mform-btns"><button type="button" class="ex-mbtn primary" data-mok>加入</button>
                    <button type="button" class="ex-mbtn" data-mcancel>取消</button></div>`;
        f._info = info;
        anchor.after(f);
        f.querySelector('select').focus();
        f.scrollIntoView({ block: 'nearest' });
        return;
    }
    f.innerHTML = `<div class="ex-mform-title">✋ 手動加入「${esc(info.label)}」</div>
            <label>造訪日期 <input type="date" max="${todayStr()}"></label>
            <div class="ex-mform-hint">日期可以不填：不填仍算去過，但不參與和日期有關的成就（例如每年新解鎖）。${info.area ? '<br>以範圍判定的地點只解鎖這個成就，不會解鎖村里。' : '<br>也會解鎖這個地點所在的村里。'}</div>
            <div class="ex-mform-msg" hidden></div>
            <div class="ex-mform-btns"><button type="button" class="ex-mbtn primary" data-mok>加入</button>
                <button type="button" class="ex-mbtn" data-mcancel>取消</button></div>`;
    f._info = info;
    anchor.after(f);
    f.querySelector('input').focus();
    f.scrollIntoView({ block: 'nearest' });
}

/** 集點卡的搜尋選單：輸入名稱篩選未到的項目（rows 中有 add 的列），點一個就在下方打開加入表單 */
const PICK_MAX = 30;
export function openPicker(scope, anchor, rows, isPeak) {
    scope.querySelectorAll('.ex-mform').forEach(f => f.remove());
    const cands = rows.map((r, i) => ({ r, i })).filter(x => x.r.add);
    const f = document.createElement('div');
    f.className = 'ex-mform ex-mpick';
    f.innerHTML = `<div class="ex-mform-title">✋ 手動加入${isPeak ? '山' : '車站'}：先選${isPeak ? '哪一座' : '哪一站'}</div>
            <input type="search" placeholder="輸入${isPeak ? '山名' : '站名'}搜尋（共 ${cands.length} ${isPeak ? '座' : '站'}未${isPeak ? '登頂' : '到'}）" autocomplete="off">
            <div class="ex-mpick-list"></div>
            <div class="ex-mform-btns"><button type="button" class="ex-mbtn" data-mcancel>取消</button></div>`;
    const list = f.querySelector('.ex-mpick-list');
    const draw = () => {
        const norm = s => s.replace(/臺/g, '台');   // 站名用「臺」，使用者多半打「台」
        const q = norm(f.querySelector('input').value.trim());
        const hit = q ? cands.filter(x => norm(x.r.cells[0]).includes(q)) : cands;
        list.innerHTML = hit.slice(0, PICK_MAX).map(x => `<button type="button" class="ex-mbtn" data-mrow="${x.i}">${esc(x.r.cells[0])}</button>`).join('')
            + (hit.length > PICK_MAX ? `<small>還有 ${hit.length - PICK_MAX} 筆，請輸入更多字縮小範圍</small>` : '')
            + (!hit.length ? '<small>找不到符合的名稱</small>' : '');
    };
    f.querySelector('input').addEventListener('input', draw);
    draw();
    anchor.after(f);
    f.querySelector('input').focus();
}

/** 送出加入表單：日期不能在未來；失敗時顯示 manual.add 回傳的訊息（成功時由外面重新計算） */
export async function submitAddForm(f, manual) {
    const date = f.querySelector('input, select').value;
    const msg = f.querySelector('.ex-mform-msg');
    if (date && date > todayStr()) { msg.hidden = false; msg.textContent = '日期不能在未來'; return; }
    f.querySelectorAll('button').forEach(b => { b.disabled = true; });
    const err = await manual.add(f._info, date);
    if (err) {
        f.querySelectorAll('button').forEach(b => { b.disabled = false; });
        msg.hidden = false; msg.textContent = err;
    }
}

/** 確認後刪除一筆手動紀錄（ref：手動紀錄編號） */
export async function deleteManual(ref, manual) {
    const it = manual.item(ref);
    if (!it) return;
    const day = Number.isFinite(it.time) ? fmtDate(it.time) : '沒有日期';
    if (!confirm(`刪除這筆手動紀錄？\n「${it.label}」（${day}）`)) return;
    await manual.remove(ref);
}
