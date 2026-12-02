// 已匯入的資料來源面板：清單、勾選（整列可點、全選）、納入計算開關、刪除所選、匯出備份（移植說明 §7-2）
//
// 所有讀寫都透過傳入的 store（一律回傳 Promise）；本檔不 import store.js、不 fetch，
// 護照包 IndexedDB（js/store.js）、手搓迷霧包 sources.php，畫面可以整份共用
//
//   const panel = createSourcesPanel({
//       el: { list, selectAll, count, exportBtn, deleteBtn },   // 頁面上的元素
//       store: {
//           list: () => Promise<[{ id, name, off, icon, main, detail: [字串], count }]>,   // main、detail 是 HTML（已跳脫）
//           setEnabled: (id, on) => Promise,       // 納入計算開關
//           remove: (ids, { all }) => Promise,     // 刪除（all：選了全部，可以整個清空）
//           exportBackup: ids => Promise<{ blob, filename, size }>,   // ids 空陣列＝全部
//       },
//       onChange: (what, info) => Promise,       // 'enabled'（{ id, on }）、'removed'（{ ids, all }）：外面重新計算、更新其他畫面；
//                                                // 'exported'（{ filename, size }）
//       canShare: () => bool,                    // 手機有系統分享選單時用分享，否則下載
//   });
//   panel.render({ keepSelection })              來源有變動時重畫

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n0 = n => Number(n || 0).toLocaleString();

export function createSourcesPanel({ el, store, onChange = async () => {}, canShare = () => false }) {
    let items = [];   // 目前畫出來的來源（store.list() 的結果）

    /** 勾選的來源 id */
    const selectedIds = () => [...el.list.querySelectorAll('li[data-id]')]
        .filter(li => li.querySelector('input.src-sel').checked).map(li => li.dataset.id);

    /** 依勾選狀態更新：全選框、所選筆數、刪除按鈕、列的底色 */
    function updateSelection() {
        const boxes = [...el.list.querySelectorAll('input.src-sel')];
        const n = boxes.filter(b => b.checked).length;
        boxes.forEach(b => b.closest('li').classList.toggle('selected', b.checked));
        el.selectAll.checked = n > 0 && n === boxes.length;
        el.selectAll.indeterminate = n > 0 && n < boxes.length;
        el.count.textContent = n ? `已選 ${n} / ${boxes.length} 個` : `共 ${boxes.length} 個來源`;
        el.deleteBtn.disabled = !n;
        el.deleteBtn.textContent = n ? `🗑 刪除所選（${n}）` : '🗑 刪除所選';
        el.exportBtn.textContent = n ? `⬇ 匯出所選（${n}）` : '⬇ 匯出備份';
    }

    /** 每列一個來源，勾選後按「刪除所選」；keepSelection：重畫時保留勾選 */
    async function render({ keepSelection = false } = {}) {
        const picked = new Set(keepSelection ? selectedIds() : []);
        items = await store.list();
        el.list.innerHTML = items.map(s => `
        <li data-id="${esc(s.id)}"${s.off ? ' class="off"' : ''}>
            <input type="checkbox" class="src-sel" aria-label="選取「${esc(s.name || '未命名')}」">
            <span class="icon">${s.icon}</span>
            <div class="src-body"><div class="name">${esc(s.name || '未命名')}${s.off ? ' <span class="src-off-tag">不納入計算</span>' : ''}</div><div class="meta">${s.main}</div>
                <details class="src-more"><summary>詳細資訊</summary><div class="meta">${s.detail.filter(Boolean).join('<br>')}</div></details></div>
            <label class="src-use" title="${s.off ? '目前不納入計算，打開後重新計算' : '關掉後這個來源不參與計算'}">
                <input type="checkbox" role="switch"${s.off ? '' : ' checked'} aria-label="「${esc(s.name || '未命名')}」納入計算">
                <span class="src-use-text">納入計算</span></label>
        </li>`).join('');
        if (keepSelection) el.list.querySelectorAll('li[data-id]').forEach(li => { li.querySelector('input.src-sel').checked = picked.has(li.dataset.id); });
        updateSelection();
    }

    /** 納入計算開關：關掉的來源不參與計算，其他功能（匯出、刪除）照常 */
    async function setEnabled(id, on) {
        const s = items.find(x => x.id === id);
        if (!s || !s.off === on) return;
        await store.setEnabled(id, on);
        await render({ keepSelection: true });
        await onChange('enabled', { id, on });
    }

    async function removeSelected() {
        const ids = selectedIds();
        const pick = items.filter(s => ids.includes(s.id));
        if (!pick.length) return;
        const names = pick.map(s => `・${s.name || '未命名'}`).join('\n');
        if (!confirm(`刪除以下 ${pick.length} 個匯入的資料？\n${names}\n\n只會刪除這個瀏覽器裡的匯入結果，不會動到你的照片；刪除後需要重新匯入。`)) return;
        const all = pick.length === items.length;
        await store.remove(ids, { all });
        await render();
        await onChange('removed', { ids, all });
    }

    /** 匯出備份：有勾選就匯出勾選的，否則全部。手機（觸控）有系統分享選單時用分享，其他直接下載 */
    async function exportSelected() {
        const ids = selectedIds();
        const pick = ids.length ? items.filter(s => ids.includes(s.id)) : items;
        if (!pick.length) return;
        const total = pick.reduce((a, s) => a + s.count, 0);
        if (!confirm(`匯出 ${pick.length} 個來源、共 ${n0(total)} 筆紀錄成備份檔（.json）。\n\n這個檔案含有你的位置紀錄（座標與時間），請自行保管，不要公開分享。`)) return;
        const { blob, filename, size } = await store.exportBackup(pick.map(s => s.id));
        const file = new File([blob], filename, { type: 'application/json' });
        if (canShare() && navigator.canShare && navigator.canShare({ files: [file] })) {
            try { await navigator.share({ files: [file], title: filename }); return; }
            catch (e) { if (e.name === 'AbortError') return; /* 分享失敗就改下載 */ }
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        await onChange('exported', { filename, size });
    }

    // 點整列切換勾選（展開詳細資訊、納入計算開關不切換勾選）
    el.list.addEventListener('click', e => {
        const li = e.target.closest('li[data-id]');
        if (!li || e.target.closest('.src-more, .src-use')) return;
        if (e.target.type !== 'checkbox') { const b = li.querySelector('input.src-sel'); b.checked = !b.checked; }
        updateSelection();
    });
    // 納入計算開關：切換後重新計算
    el.list.addEventListener('change', e => {
        if (!e.target.matches('.src-use input')) return;
        setEnabled(e.target.closest('li[data-id]').dataset.id, e.target.checked);
    });
    el.selectAll.addEventListener('change', e => {
        el.list.querySelectorAll('input.src-sel').forEach(b => { b.checked = e.target.checked; });
        updateSelection();
    });
    el.deleteBtn.addEventListener('click', removeSelected);
    el.exportBtn.addEventListener('click', exportSelected);

    return { render, selectedIds };
}
