// 多個檔案共用的成就分類常數（成就頁 js/explore.js、成就報表 js/report.js、主程式 js/app.js）
// 獨立成一個小檔，報表等模組不必 import 大檔 explore.js；手搓迷霧可整份複製（移植說明 §7-4）

// 成就分類名稱（順序＝成就頁、成就目錄、報表的分類順序）
export const GROUP_LABEL = { milestone: '里程碑', conquer: '制霸', pole: '極點', island: '離島', landmark: '景點', bspot: 'B 級景點', peak: '登山', rail: '臺鐵・高鐵', metro: '捷運', lrt: '輕軌', nature: '國家公園與保護區', festival: '節慶與民俗活動', travel: '旅行' };
// 行政區層級的名稱
export const UNIT_LABEL = { county: '縣市', town: '鄉鎮', village: '村里' };
// 隱藏類別：一個都還沒達成時不出現（成就目錄、總覽也不列）
export const HIDDEN_GROUPS = new Set(['festival']);
// 以座標格子計的集點卡（百岳、鐵道車站）：單位與「達成」的說法；明細 id 前綴
const STATION_STAMP = { unit: '站', verb: '到站', prefix: 'rail_' };
export const POINT_STAMPS = { peak: { unit: '座', verb: '登頂', prefix: 'peaks_' }, rail: STATION_STAMP, metro: STATION_STAMP, lrt: STATION_STAMP };
