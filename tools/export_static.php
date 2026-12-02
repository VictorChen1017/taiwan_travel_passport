<?php
// 匯出靜態資料到 data/（給前端在瀏覽器內計算用）
//
// 用法（在專案根目錄）：
//   C:/xampp/php/php.exe tools/export_static.php            全部匯出
//   C:/xampp/php/php.exe tools/export_static.php units rail 只匯出指定項目
// 項目：units、maps、villages、areas、achievements、peaks、rail、suggest（每次都會更新 version.json）
//
// 來源：
//   - 界線、保護區、車站：PostGIS photo_monitor 資料庫（只讀；連線設定見 tools/lib.php）
//   - 成就、百岳、鐵道路線：tools/config/*.php（本專案的設定，以這裡為準）
//
// 規則沿用原專案 dashboard/explore_stats.php；差異：
//   - 以 town／village 代碼定義的地點，在這裡就展開成村里代碼清單（鄉鎮一律由村里代碼前 8 碼推得）
//   - 保護區的重複範圍（重要棲息環境 ≈ 保護區）在這裡就排除
//   - 鐵道卡片在這裡就組好（含「其他車站」卡與路線制霸）
//   - 判定條件文字改用「有足跡」（資料來源不只照片）

require __DIR__ . '/lib.php';
require __DIR__ . '/topojson.php';

ini_set('memory_limit', '2G');
ini_set('serialize_precision', '-1');   // 浮點數輸出最短表示
mb_internal_encoding('UTF-8');

const OUT = __DIR__ . '/../data';
const CFG = __DIR__ . '/config';
// 迷霧小地圖：台澎金馬範圍、經度縮放、各層簡化容許值（與原專案相同）
const MAP_ENV = 'ST_MakeEnvelope(118.1, 21.85, 122.2, 26.45, 4326)';
const MAP_KX = 0.9135;
const MAP_TOLERANCE = ['county' => 0.004, 'town' => 0.002, 'village' => 0.0018];
const VILLAGE_SIMPLIFY = 0.0001; // 判定用村里界：整層不留縫簡化，容許值約 10 公尺
const VILLAGE_SCALE = 1e5;    // 村里界線量化：1e-5 度 ≈ 1.1 公尺
const AREA_SIMPLIFY = 0.00001; // 保護區簡化容許值 ≈ 1 公尺（5 公尺時有 2 個範圍的判定和原專案不同）
const AREA_SCALE = 1e5;

$only = array_slice($argv, 1);
$want = fn(string $k) => !$only || in_array($k, $only, true);

$pg = fog_pg();
if (!is_dir(OUT)) mkdir(OUT, 0775, true);

function write_json(string $name, $data): void
{
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    $file = OUT . "/$name";
    file_put_contents("$file.tmp", $json);
    rename("$file.tmp", $file);
    printf("  %-24s %8.1f KB（gzip 約 %.1f KB）\n", $name, strlen($json) / 1024, strlen(gzencode($json, 6)) / 1024);
}

function warn(string $msg): void
{
    fwrite(STDERR, "  ⚠ $msg\n");
}

$dist = fn(float $m) => $m >= 1000 ? rtrim(rtrim(number_format($m / 1000, 1), '0'), '.') . ' 公里' : (int)$m . ' 公尺';

// 村里清單（多個項目共用）
$villsByTown = [];
$allVills = [];
foreach ($pg->query('SELECT villcode, towncode FROM villages ORDER BY villcode') as $r) {
    $villsByTown[$r['towncode']][] = $r['villcode'];
    $allVills[$r['villcode']] = true;
}

// ======================================================================
// units.json：鄉鎮、村里代碼、名稱、面積（km²）
// ======================================================================

if ($want('units')) {
    echo "units\n";
    $towns = [];
    foreach ($pg->query("SELECT towncode, countycode, countyname, townname, ST_Area(geom::geography) / 1e6 AS km2 FROM towns ORDER BY towncode") as $r) {
        $towns[] = [$r['towncode'], $r['countycode'], $r['countyname'], $r['townname'], round((float)$r['km2'], 3)];
    }
    $villages = [];
    foreach ($pg->query("SELECT villcode, towncode, COALESCE(villname, '') AS villname, ST_Area(geom::geography) / 1e6 AS km2 FROM villages ORDER BY villcode") as $r) {
        $villages[] = [$r['villcode'], $r['towncode'], $r['villname'], round((float)$r['km2'], 4)];
    }
    write_json('units.json', [
        '_format' => ['towns' => '[towncode, countycode, countyname, townname, km2]', 'villages' => '[villcode, towncode, villname, km2]'],
        'towns' => $towns, 'villages' => $villages,
    ]);
}

// ======================================================================
// map_{county,town,village}.json：迷霧小地圖 SVG 路徑（與原專案相同）
// ======================================================================

if ($want('maps')) {
    echo "maps\n";
    $hasCounties = $pg->query("SELECT to_regclass('public.counties') IS NOT NULL")->fetchColumn();
    foreach (MAP_TOLERANCE as $level => $tol) {
        $src = [
            // 縣市優先用縣市界；縣市界缺少的（金門、連江）由鄉鎮合併
            'county' => $hasCounties
                ? "SELECT countycode AS code, countyname AS name, geom FROM counties
                   UNION ALL
                   SELECT countycode, MIN(countyname), ST_Union(geom) FROM towns
                   WHERE countycode NOT IN (SELECT countycode FROM counties) GROUP BY countycode"
                : "SELECT countycode AS code, MIN(countyname) AS name, ST_Union(geom) AS geom FROM towns GROUP BY countycode",
            'town' => "SELECT towncode AS code, countyname || ' ' || townname AS name, geom FROM towns",
            'village' => "SELECT villcode AS code, countyname || ' ' || townname || ' ' || COALESCE(villname, '') AS name, geom FROM villages",
        ][$level];
        // 不留縫的簡化：整層一起用 ST_CoverageSimplify（相鄰單位的共用邊只簡化一次，PostGIS 3.6 以上）
        // 縣市層的來源（縣市界＋鄉鎮合併）先用 ST_CoverageClean 對齊；村里、鄉鎮在資料庫匯入時已清理過
        // 每個單位留最大一塊，加上面積 > 2e-6 的小塊；更小的塊只在不與其他單位相接時（離島、沙洲）才丟掉，以免陸地上留洞
        $clip = "ST_ClipByBox2D(geom, " . MAP_ENV . ")";
        $with = "WITH src AS ($src),
                c AS (SELECT code, name, " . ($level === 'county' ? "ST_CoverageClean($clip, 0.0005, 0.000001, 'MERGE_LONGEST_BORDER') OVER ()" : $clip) . " AS geom FROM src),
                g AS (SELECT code, name, ST_CoverageSimplify(geom, $tol) OVER () AS geom FROM c),
                p AS (SELECT code, name, (ST_Dump(geom)).geom AS part FROM g),
                r AS (SELECT code, name, part, ROW_NUMBER() OVER (PARTITION BY code ORDER BY ST_Area(part) DESC) AS rn
                      FROM p WHERE ST_GeometryType(part) = 'ST_Polygon'),
                k AS (SELECT code, name, part FROM r WHERE rn = 1 OR ST_Area(part) > 2e-6
                      OR EXISTS (SELECT 1 FROM g WHERE g.code <> r.code AND g.geom && r.part AND ST_Intersects(g.geom, r.part)))";
        $sql = "$with SELECT code, name, ST_AsSVG(ST_Scale(ST_Collect(part), " . MAP_KX . ", 1), 1, 3) AS d
                FROM k GROUP BY code, name ORDER BY code";
        // 海岸線（加粗描邊用）：同一層簡化後的區域聯集，和區域界線完全對齊
        $coast = $pg->query("$with SELECT ST_AsSVG(ST_Scale(ST_CoverageUnion(part), " . MAP_KX . ", 1), 1, 3) FROM k")->fetchColumn();
        // 縣市界（鄉鎮、村里層的放大彈窗畫粗邊界用）：同一層簡化後的區域依縣市代碼（代碼前 5 碼）聯集，
        // 和區域界線完全對齊（用 map_county.json 的話簡化容許值不同，放大後會錯開）
        // 先 ST_Dump 拆成單一多邊形再 ST_Collect：直接收集 MultiPolygon 會變成 GeometryCollection，ST_AsSVG 會用「;」分隔，Path2D 讀不了
        $counties = $level === 'county' ? null : $pg->query("$with SELECT ST_AsSVG(ST_Scale(ST_Collect(poly), " . MAP_KX . ", 1), 1, 3)
            FROM (SELECT (ST_Dump(ST_CoverageUnion(part))).geom AS poly FROM k GROUP BY left(code, 5)) s")->fetchColumn();
        // 迷霧地圖補點（SPEC §15.5）：c＝代表點 [緯度, 經度]（未簡化界線的 ST_PointOnSurface，保證在面內）；
        // 鄉鎮另給 v、vn＝代表點所在的村里代碼與名稱（落在沒有名稱的村里時改用該鄉鎮面積最大、有名稱的村里，並以那個村里的代表點為 c）
        $centers = [];
        if ($level === 'village') {
            foreach ($pg->query('SELECT villcode AS code, ST_Y(p) AS lat, ST_X(p) AS lng FROM (SELECT villcode, ST_PointOnSurface(geom) AS p FROM villages) s') as $r)
                $centers[$r['code']] = ['c' => [round((float)$r['lat'], 6), round((float)$r['lng'], 6)]];
        } elseif ($level === 'town') {
            $csql = "WITH t AS (SELECT towncode, ST_PointOnSurface(geom) AS p FROM towns),
                     hit AS (SELECT DISTINCT ON (t.towncode) t.towncode, v.villcode, v.villname, t.p FROM t
                             JOIN villages v ON v.towncode = t.towncode AND COALESCE(v.villname, '') <> '' AND ST_Covers(v.geom, t.p)
                             ORDER BY t.towncode, v.villcode),
                     big AS (SELECT DISTINCT ON (towncode) towncode, villcode, villname, ST_PointOnSurface(geom) AS p FROM villages
                             WHERE COALESCE(villname, '') <> '' ORDER BY towncode, ST_Area(geom) DESC)
                     SELECT t.towncode AS code, COALESCE(h.villcode, b.villcode) AS v, COALESCE(h.villname, b.villname) AS vn,
                            ST_Y(COALESCE(h.p, b.p)) AS lat, ST_X(COALESCE(h.p, b.p)) AS lng
                     FROM t LEFT JOIN hit h USING (towncode) LEFT JOIN big b USING (towncode)";
            foreach ($pg->query($csql) as $r) if ($r['v'])
                $centers[$r['code']] = ['c' => [round((float)$r['lat'], 6), round((float)$r['lng'], 6)], 'v' => $r['v'], 'vn' => $r['vn']];
        }
        $paths = [];
        foreach ($pg->query($sql) as $r) {
            if ($r['d'] === '' || $r['d'] === null) continue;
            $paths[] = ['code' => $r['code'], 'name' => $r['name'], 'd' => $r['d']] + ($centers[$r['code']] ?? []);
        }
        $ext = $pg->query("SELECT ST_XMin(e) x0, ST_XMax(e) x1, ST_YMin(e) y0, ST_YMax(e) y1
                           FROM (SELECT ST_Extent(ST_ClipByBox2D(geom, " . MAP_ENV . ")) e FROM towns) t")->fetch();
        $pad = 0.05;
        $viewBox = sprintf('%.3f %.3f %.3f %.3f',
            ($ext['x0'] - $pad) * MAP_KX, -($ext['y1'] + $pad),
            ($ext['x1'] - $ext['x0'] + 2 * $pad) * MAP_KX, $ext['y1'] - $ext['y0'] + 2 * $pad);
        write_json("map_$level.json", ['level' => $level, 'viewBox' => $viewBox, 'coast' => $coast]
            + ($counties ? ['counties' => $counties] : []) + ['paths' => $paths]);
    }
}

// ======================================================================
// villages.topo.json：村里界線（判定照片所屬村里用；整層不留縫簡化約 10 公尺後量化）
// ======================================================================

if ($want('villages')) {
    echo "villages\n";
    $geoms = [];
    foreach ($pg->query('SELECT villcode, ST_AsGeoJSON(ST_CoverageSimplify(geom, ' . VILLAGE_SIMPLIFY . ') OVER (), 7) AS g FROM villages ORDER BY villcode') as $r) {
        $geoms[$r['villcode']] = json_decode($r['g'], true);
    }
    $topo = topo_encode($geoms, 'villages', VILLAGE_SCALE);
    $bad = topo_verify($topo, 'villages');
    if ($bad) warn('解碼後與原始座標不一致：' . implode(', ', array_slice($bad, 0, 10)));
    $missing = array_diff(array_keys($geoms), array_column($topo['objects']['villages']['geometries'], 'id'));
    if ($missing) warn('量化後太小而略過的村里：' . implode(', ', $missing));
    printf("  村里 %d、弧 %d、驗證 %s\n", count($topo['objects']['villages']['geometries']), count($topo['arcs']), $bad ? '失敗' : '通過');
    unset($topo['_q']);
    write_json('villages.topo.json', $topo);
}

// ======================================================================
// 保護區：要列成就的範圍（排除手動 skip 與重複範圍）
// ======================================================================

$cfg = require CFG . '/achievements.php';
$nat = $cfg['nature'];

$areaRows = [];
if ($want('areas') || $want('achievements')) {
    $kinds = array_keys($nat['kinds']);
    $in = implode(',', array_map([$pg, 'quote'], $kinds));
    $rows = $pg->query("SELECT code, kind, name FROM protected_areas WHERE kind IN ($in) ORDER BY code")->fetchAll();
    // 重要棲息環境與某個保護區範圍幾乎相同（面積差 ≤ 1%、重疊 ≥ 99%）：只留保護區
    $dups = $pg->query("
        SELECT DISTINCT a.code FROM protected_areas a
        JOIN protected_areas b ON b.kind <> 'wildlife_habitat' AND a.geom && b.geom
             AND abs(ST_Area(a.geom) - ST_Area(b.geom)) <= 0.01 * GREATEST(ST_Area(a.geom), ST_Area(b.geom))
        WHERE a.kind = 'wildlife_habitat'
          AND ST_Area(ST_Intersection(a.geom, b.geom)) >= 0.99 * ST_Area(ST_Union(a.geom, b.geom))
        ORDER BY a.code")->fetchAll(PDO::FETCH_COLUMN);
    $skip = array_flip(array_merge($nat['skip'] ?? [], $dups));
    $areaRows = array_values(array_filter($rows, fn($r) => !isset($skip[$r['code']])));
    usort($areaRows, fn($a, $b) => array_search($a['kind'], $kinds) <=> array_search($b['kind'], $kinds));
    printf("areas：%d 個範圍，排除重複 %d、手動略過 %d\n", count($areaRows), count($dups), count($nat['skip'] ?? []));
}

// 用到的範圍代碼：國家公園的 area ＋ 自動產生的保護區
$usedAreas = [];
foreach ($nat['national_parks'] as $p) foreach ($p['area'] ?? [] as $c) $usedAreas[$c] = true;
foreach ($areaRows as $r) $usedAreas[$r['code']] = true;

if ($want('areas')) {
    $in = implode(',', array_map([$pg, 'quote'], array_keys($usedAreas)));
    $geoms = [];
    foreach ($pg->query("SELECT code, ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, " . AREA_SIMPLIFY . "), 7) AS g
                         FROM protected_areas WHERE code IN ($in) ORDER BY code") as $r) {
        $geoms[$r['code']] = json_decode($r['g'], true);
    }
    $missing = array_diff(array_keys($usedAreas), array_keys($geoms));
    if ($missing) warn('設定檔用到、資料庫沒有的範圍：' . implode(', ', $missing));
    $topo = topo_encode($geoms, 'areas', AREA_SCALE);
    $bad = topo_verify($topo, 'areas');
    if ($bad) warn('解碼後與原始座標不一致：' . implode(', ', $bad));
    printf("  範圍 %d、弧 %d、驗證 %s\n", count($topo['objects']['areas']['geometries']), count($topo['arcs']), $bad ? '失敗' : '通過');
    unset($topo['_q']);
    write_json('areas.topo.json', $topo);
}

// ======================================================================
// achievements.json：里程碑、旅行門檻、地點類成就（極點、離島、景點、B 級景點、國家公園與保護區）、節慶與民俗活動
// ======================================================================

if ($want('achievements')) {
    echo "achievements\n";
    $defaultIcon = ['pole' => 'lighthouse', 'island' => 'island', 'landmark' => 'camera', 'bspot' => 'ghost', 'nature' => 'leaf'];
    $raw = [];   // 原始定義（補上 group 等）
    foreach (['pole' => 'poles', 'island' => 'islands', 'landmark' => 'landmarks', 'bspot' => 'bspots'] as $group => $key) {
        $defRadius = $group === 'bspot' ? ($cfg['bspot_radius'] ?? 250) : $cfg['landmark_radius'];
        foreach ($cfg[$key] ?? [] as $p) {
            $p['group'] = $group;
            if (isset($p['points'])) $p['radius'] = (float)($p['radius'] ?? $defRadius);
            $raw[] = $p;
        }
    }
    foreach ($nat['national_parks'] as $p) {
        $p += ['group' => 'nature', 'section' => '國家公園', 'icon' => 'mountain'];
        if (isset($p['points'])) $p['radius'] = (float)($p['radius'] ?? $cfg['landmark_radius']);
        $raw[] = $p;
    }
    foreach ($areaRows as $r) {
        [$section, $tier, $icon] = $nat['kinds'][$r['kind']];
        $name = $r['name'];
        foreach ($nat['strip_suffix'] ?? [] as $suf) {
            if (str_ends_with($name, $suf) && $name !== $suf) { $name = mb_substr($name, 0, mb_strlen($name) - mb_strlen($suf)); break; }
        }
        $raw[] = array_merge(['id' => 'area_' . $r['code'], 'name' => $name, 'group' => 'nature', 'section' => $section,
                              'tier' => $tier, 'icon' => $icon, 'area' => [$r['code']]], $nat['overrides'][$r['code']] ?? []);
    }

    $places = [];
    $ids = [];
    foreach ($cfg['fixed'] as $f) {   // 固定成就的 id 也不能和地點、節慶重複
        if (isset($ids[$f['id']])) warn("成就 id 重複：{$f['id']}");
        $ids[$f['id']] = true;
    }
    foreach ($raw as $p) {
        if (isset($ids[$p['id']])) warn("成就 id 重複：{$p['id']}");
        $ids[$p['id']] = true;
        $out = ['id' => $p['id'], 'group' => $p['group'], 'name' => $p['name'], 'section' => $p['section'] ?? null,
                'tier' => $p['tier'] ?? 'bronze', 'icon' => $p['icon'] ?? $defaultIcon[$p['group']]];
        // 設定檔直接寫了 judge 的（四極全制霸 allOf）：照用，沒有明細
        if (isset($p['judge'])) {
            foreach ($p['judge']['ids'] ?? [] as $ref) if (!isset($ids[$ref])) warn("{$p['id']}：{$ref} 要排在它前面");
            $places[] = $out + ['desc' => $p['desc'], 'judge' => $p['judge']];
            continue;
        }
        $out['detail'] = 'place';
        $extra = $p['desc'] ?? null;
        if (isset($p['points'])) {
            $out['judge'] = ['type' => 'radius', 'points' => $p['points'], 'radius' => $p['radius']];
        } elseif (isset($p['area'])) {
            $out['judge'] = ['type' => 'area', 'areas' => $p['area']];
        } else {
            // town／village → 村里代碼清單（numbered：只算有編號的村里；exclude：排除）
            $codes = $p['village'] ?? [];
            foreach ($p['town'] ?? [] as $t) {
                if (!isset($villsByTown[$t])) warn("{$p['id']}：找不到鄉鎮 $t");
                foreach ($villsByTown[$t] ?? [] as $c) {
                    if (!empty($p['numbered']) && !ctype_digit(substr($c, 8))) continue;
                    if (in_array($c, $p['exclude'] ?? [], true)) continue;
                    $codes[] = $c;
                }
            }
            foreach ($codes as $c) if (!isset($allVills[$c])) warn("{$p['id']}：找不到村里 $c");
            if (!$codes) warn("{$p['id']}：沒有任何村里");
            $out['judge'] = ['type' => 'units', 'villages' => array_values(array_unique($codes))];
        }
        // 判定條件文字（名稱已在標題，不重複）
        if ($p['group'] === 'island') {
            $rule = isset($p['points']) ? "島上有足跡（距中心 {$dist($p['radius'])}內）" : '島上有足跡';
            $out['desc'] = $extra ? "{$rule}；{$extra}" : $rule;
        } elseif (isset($p['area'])) {
            $out['desc'] = $extra ?? '範圍內有足跡';
        } else {
            $out['desc'] = ($extra ?? $p['name']) . " {$dist($p['radius'])}內有足跡";
        }
        // 代表點（手動紀錄用）：以範圍判定的地點取最大一塊面的 ST_PointOnSurface（保證在面內）
        $j = $out['judge'];
        if (isset($j['villages']) || isset($j['areas'])) {
            $src = isset($j['villages'])
                ? 'SELECT geom FROM villages WHERE villcode IN (' . implode(',', array_map([$pg, 'quote'], $j['villages'])) . ')'
                : 'SELECT geom FROM protected_areas WHERE code IN (' . implode(',', array_map([$pg, 'quote'], $j['areas'])) . ')';
            $rep = $pg->query("SELECT ST_Y(p) AS lat, ST_X(p) AS lng FROM (
                SELECT ST_PointOnSurface(d.geom) AS p FROM (SELECT (ST_Dump(geom)).geom FROM ($src) s) d
                ORDER BY ST_Area(d.geom) DESC LIMIT 1) r")->fetch();
            if ($rep) $out['rep'] = [round((float)$rep['lat'], 6), round((float)$rep['lng'], 6)];
            else warn("{$p['id']}：無法產生代表點");
        }
        $places[] = $out;
    }
    $counts = array_count_values(array_column($places, 'group'));
    echo '  ' . implode('、', array_map(fn($g, $n) => "$g $n", array_keys($counts), $counts)) . "\n";

    // 節慶與民俗活動：years 年份表補齊（第一屆到最後一筆，沒列的年份用預設值；之後的年份由前端用預設值推算）；places 地點清單
    $festivals = [];
    foreach ($cfg['festivals'] ?? [] as $f) {
        if (isset($ids[$f['id']])) warn("成就 id 重複：{$f['id']}");
        $ids[$f['id']] = true;
        $kind = $f['kind'] ?? 'years';
        $out = ['id' => $f['id'], 'group' => 'festival', 'name' => $f['name'], 'desc' => $f['desc'],
                'tier' => $f['tier'] ?? 'gold', 'icon' => $f['icon'] ?? 'star', 'scene' => $f['scene'] ?? 'xmas',
                'summary' => $f['summary'] ?? ($kind === 'places' ? '已蓋 {count} / {total} 個章' : '已去過 {count} 年'),
                'detail' => $kind === 'places' ? 'fest_places' : 'fest_years'];
        if ($kind === 'places') {
            $codes = array_column($f['places'], 0);
            if (count($codes) !== count(array_unique($codes))) warn("{$f['id']}：地點代號重複");
            $out['judge'] = ['type' => 'festPlaces', 'radius' => (float)$f['radius'],
                             'places' => array_map(fn($p) => ['code' => $p[0], 'name' => $p[1], 'region' => $p[2], 'short' => $p[3], 'lat' => $p[4], 'lng' => $p[5]], $f['places'])];
        } else {
            [$d0, $d1] = $f['default'];
            $last = max(array_keys($f['seasons']) ?: [$f['first']]);
            $seasons = [];
            for ($y = $f['first']; $y <= $last; $y++) {
                $seasons[] = [$y, ...($f['seasons'][$y] ?? ["$y-$d0", ($y + 1) . "-$d1"])];
            }
            $out['stamp_top'] = $f['stamp_top'] ?? '';
            $out['judge'] = ['type' => 'festYears', 'points' => $f['points'], 'radius' => (float)$f['radius'], 'hours' => $f['hours'],
                             'default' => $f['default'], 'seasons' => $seasons];
        }
        $festivals[] = $out;
    }
    echo '  festival ' . count($festivals) . "
";

    // 單一定義清單：依 order 排列；一筆定義產生一個成就，里程碑（levels）與集點卡（stations）展開成多個
    $fixed = array_column($cfg['fixed'], null, 'id');
    $defs = [];
    $used = [];
    foreach ($cfg['order'] as $key) {
        if (str_starts_with($key, 'milestone:')) {
            $unit = substr($key, 10);
            $defs[] = ['group' => 'milestone'] + $cfg['milestone_units'][$unit]
                    + ['judge' => ['type' => 'count', 'unit' => $unit, 'levels' => $cfg['milestones'][$unit]]];
        } elseif ($key === 'peaks') {
            $defs[] = ['group' => 'peak'] + $cfg['cards']['peak'] + ['judge' => ['type' => 'stations', 'src' => 'peaks']];
        } elseif ($key === 'rail') {
            $defs[] = $cfg['cards']['rail'] + ['part' => $cfg['cards']['rail_part'], 'judge' => ['type' => 'stations', 'src' => 'rail']];
        } elseif ($key === 'places') {
            array_push($defs, ...$places);
        } elseif ($key === 'festivals') {
            array_push($defs, ...$festivals);
        } elseif (isset($fixed[$key])) {
            $defs[] = $fixed[$key];
            $used[$key] = true;
        } else {
            warn("order：不認得 $key");
        }
    }
    foreach ($fixed as $id => $f) if (!isset($used[$id])) warn("fixed 的 $id 沒有排進 order");
    foreach ($defs as $d) if (isset($d['detail']) && !isset($cfg['details'][$d['detail']])) warn("details 沒有 {$d['detail']}");
    echo '  定義 ' . count($defs) . " 筆\n";

    write_json('achievements.json', [
        '_format' => [
            'defs' => '成就定義（依顯示順序）：id、group、section、name、desc、icon、tier、note、summary、detail（details 的代號）＋judge（判定標準：type＋參數）；'
                . 'name、desc、note、summary 的 {代號} 由前端填入。judge.type：count（unit 解鎖數；levels＝里程碑門檻 [數量, 等級]，另加全制霸一級）、conquer（縣市內鄉鎮全解鎖；codes、cells）、'
                . 'visit（codes 都有足跡）、dayMax（單日 unit 數）、yearMax（單年新解鎖 unit 數）、unitMax（同一 unit 紀錄數；modes）、allOf（ids 全部達成）、'
                . 'stations（集點卡；src peaks／rail，清單在 peaks.json、rail.json）、radius（points [[緯度, 經度]] 任一處 radius 公尺內）、units（villages 村里代碼）、'
                . 'area（areas＝areas.topo.json 的 id）、festYears（points+radius 內、hours [起, 迄] 點之間、seasons [[年份, 開城日, 閉城日（含）]] 期間，每年一個章；之後的年份用 default [月-日, 隔年月-日]）、'
                . 'festPlaces（places 每個地點 radius 內一個章）。rep＝以範圍判定者的代表點 [緯度, 經度]（手動紀錄用，ST_PointOnSurface）；scene＝像素場景',
            'details' => '成就明細的表格欄位（columns）、說明（note、note_bad）與集點卡動詞（verb）',
        ],
        'details' => $cfg['details'],
        'defs' => $defs,
    ]);

    // 明細小地圖的範圍外框（以村里或保護區判定的地點）：合併後依大小簡化（約 1/800 寬度），同原專案
    // 只給畫圖用，判定仍用 villages.topo.json／areas.topo.json
    $shapes = [];
    foreach ($places as $p) {
        $j = $p['judge'];
        if (isset($j['villages'])) {
            $src = 'SELECT geom FROM villages WHERE villcode IN (' . implode(',', array_map([$pg, 'quote'], $j['villages'])) . ')';
        } elseif (isset($j['areas'])) {
            $src = 'SELECT geom FROM protected_areas WHERE code IN (' . implode(',', array_map([$pg, 'quote'], $j['areas'])) . ')';
        } else continue;
        // 村里界線彼此有細縫，聯集後會留下細長的內洞；以村里判定的是島嶼，沒有真正的內洞，只留各塊的外環
        $union = isset($p['villages'])
            ? "SELECT ST_Collect(ST_MakePolygon(ST_ExteriorRing(d.geom))) AS g
               FROM ST_Dump((SELECT ST_Union(geom) FROM ($src) s0)) d"
            : "SELECT ST_Union(geom) AS g FROM ($src) s";
        $g = $pg->query("WITH u AS ($union)
            SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(g, GREATEST(ST_XMax(g) - ST_XMin(g), ST_YMax(g) - ST_YMin(g)) / 800), 6)
            FROM u")->fetchColumn();
        if ($g) $shapes[$p['id']] = json_decode($g, true);
    }
    $topo = topo_encode($shapes, 'shapes', 1e5);
    $bad = topo_verify($topo, 'shapes');
    if ($bad) warn('範圍外框驗證失敗：' . implode(', ', $bad));
    printf("  範圍外框 %d 個\n", count($topo['objects']['shapes']['geometries']));
    unset($topo['_q']);
    write_json('shapes.topo.json', $topo);
}

// ======================================================================
// peaks.json：百岳、小百岳
// ======================================================================

if ($want('peaks')) {
    echo "peaks\n";
    $peakCfg = require CFG . '/peaks.php';
    $radius = (float)($cfg['peak_radius'] ?? 300);
    $lists = [];
    foreach (['peaks_baiyue' => ['baiyue', '百岳', 'legend'], 'peaks_xiao' => ['xiaobaiyue', '小百岳', 'platinum']] as $id => [$key, $label, $tier]) {
        $lists[] = ['id' => $id, 'name' => $label, 'tier' => $tier,
                    'desc' => "{$label}山頂 " . (int)$radius . ' 公尺內有足跡即算登頂（集點卡）',
                    'peaks' => $peakCfg[$key]];
        printf("  %s %d 座\n", $label, count($peakCfg[$key]));
    }
    write_json('peaks.json', ['_format' => ['peaks' => '[編號, 山名, 緯度, 經度, 標高 m]'], 'radius' => $radius, 'lists' => $lists]);
}

// ======================================================================
// rail.json：車站與集點卡（臺鐵各線、阿里山林業鐵路、高鐵、捷運、輕軌）
// ======================================================================

if ($want('rail')) {
    echo "rail\n";
    $railCfg = require CFG . '/rail_lines.php';
    $radius = (float)($railCfg['radius'] ?? 250);

    // 車站：代表座標（多點取中心）＋全部點位（判定時任一點符合即可）
    $stations = [];   // 輸出陣列
    $idx = [];        // system → name → 車站索引
    foreach ($pg->query("SELECT system, name, code, ST_Y(ST_Centroid(geom)) AS lat, ST_X(ST_Centroid(geom)) AS lng,
                                ST_AsGeoJSON(geom, 6) AS g
                         FROM rail_stations ORDER BY system, name") as $r) {
        $g = json_decode($r['g'], true);
        $coords = $g['type'] === 'Point' ? [$g['coordinates']] : $g['coordinates'];
        $idx[$r['system']][$r['name']] = count($stations);
        $stations[] = ['system' => $r['system'], 'name' => $r['name'], 'code' => $r['code'],
                       'lat' => round((float)$r['lat'], 6), 'lng' => round((float)$r['lng'], 6),
                       'pts' => array_map(fn($c) => [$c[1], $c[0]], $coords)];
    }

    // 沒列在任何一張卡（也不在 skip）的站 → 「其他車站」卡
    $listed = [];
    foreach ($railCfg['cards'] as $c) {
        if (!isset($c['stations'])) { $listed[$c['system']] = true; continue; }
        foreach ($c['stations'] as $s) $listed[$c['system']][$s] = true;
    }
    $cards = $railCfg['cards'];
    $metroLines = $railCfg['metro_lines'] ?? [];
    $traGrade = [];
    foreach ($railCfg['tra_grades'] ?? [] as $grade => $list) foreach ($list as $s) $traGrade[$s] = $grade;
    $others = [];
    foreach ($idx as $sys => $list) {
        if (($listed[$sys] ?? null) === true) continue;
        foreach ($list as $name => $_) {
            if (!isset($listed[$sys][$name]) && !in_array($name, $railCfg['skip'][$sys] ?? [], true)) $others[] = [$sys, $name];
        }
    }
    if ($others) {
        warn('沒歸入路線的車站（會出現「其他車站」卡）：' . implode('、', array_map(fn($o) => "$o[0]:$o[1]", $others)));
        $cards[] = ['id' => 'rail_others', 'name' => '其他車站', 'desc' => '尚未歸入路線', 'section' => '臺鐵', 'items' => $others];
    }

    $outCards = [];
    foreach ($cards as $card) {
        if (isset($card['items'])) $items = $card['items'];
        elseif (isset($card['stations'])) $items = array_map(fn($s) => [$card['system'], $s], $card['stations']);
        else {
            // 整個系統：有路線站序的依路線順序（轉乘站放在第一條線），其餘有站碼的依站碼、否則依緯度由北到南
            $sys = $card['system'];
            $items = [];
            foreach ($metroLines[$sys] ?? [] as $line) foreach ($line['stations'] ?? [] as $s) $items[$s] = [$sys, $s];
            $rest = array_diff_key($idx[$sys] ?? [], $items);
            uksort($rest, function ($a, $b) use ($rest, $stations) {
                $sa = $stations[$rest[$a]]; $sb = $stations[$rest[$b]];
                return $sa['code'] !== null && $sb['code'] !== null ? strnatcmp($sa['code'], $sb['code']) : $sb['lat'] <=> $sa['lat'];
            });
            foreach (array_keys($rest) as $s) $items[$s] = [$sys, $s];
            $items = array_values($items);
        }
        $cells = [];
        foreach ($items as [$sys, $name]) {
            if (!isset($idx[$sys][$name])) { warn("{$card['id']}：圖資沒有 $sys:$name，略過"); continue; }
            $cell = ['s' => $idx[$sys][$name]];
            if ($sys === 'tra' && isset($traGrade[$name])) {
                $cell += ['grade' => $traGrade[$name], 'tier' => $railCfg['grade_tier'][$traGrade[$name]]];
            } elseif (isset($metroLines[$sys])) {
                $ls = count($metroLines[$sys]) === 1 ? $metroLines[$sys]
                    : array_filter($metroLines[$sys], fn($l) => in_array($name, $l['stations'] ?? [], true));
                if ($ls) $cell += ['lines' => array_values(array_column($ls, 'name')), 'colors' => array_values(array_column($ls, 'color'))];
            }
            $cells[] = $cell;
        }
        if (!$cells) continue;
        $sys = $card['system'] ?? '';
        $group = str_starts_with($sys, 'lrt_') ? 'lrt' : (isset($metroLines[$sys]) ? 'metro' : 'rail');

        // 路線制霸：多線的捷運系統依路線拆開（轉乘站算進每條線），其他一張卡就是一條線
        $parts = [];
        if ($card['id'] !== 'rail_others') {
            $sysLines = $metroLines[$sys] ?? [];
            if (count($sysLines) > 1) {
                foreach ($sysLines as $lid => $l) {
                    $ci = [];
                    foreach ($cells as $i => $c) if (in_array($stations[$c['s']]['name'], $l['stations'], true)) $ci[] = $i;
                    if (!$ci) continue;
                    $parts[] = ['id' => $card['id'] . '_' . strtolower($lid),
                                'name' => '制霸' . (mb_strlen($l['name']) <= 2 ? $card['name'] . $l['name'] : $l['name']),
                                'cells' => $ci];
                }
            } else {
                $parts[] = ['id' => $card['id'] . '_all', 'name' => '制霸' . $card['name'], 'cells' => array_keys($cells)];
            }
        }
        $outCards[] = ['id' => $card['id'], 'name' => $card['name'], 'group' => $group,
                       'section' => $group === 'rail' ? ($card['section'] ?? null) : null,
                       'desc' => (isset($card['desc']) ? "{$card['desc']}；" : '') . '車站 ' . (int)$radius . ' 公尺內有足跡',
                       'cells' => $cells, 'parts' => $parts];
    }
    printf("  車站 %d、卡片 %d、路線制霸 %d\n", count($stations), count($outCards), array_sum(array_map(fn($c) => count($c['parts']), $outCards)));
    write_json('rail.json', [
        '_format' => [
            'stations' => 'pts 為判定用點位 [緯度, 經度]（任一點符合即到站）；lat／lng 為顯示用中心',
            'cards' => 'cells[].s 為 stations 索引；parts 為路線制霸，cells 為本卡 cells 的索引',
        ],
        'radius' => $radius, 'stations' => $stations, 'cards' => $outCards,
    ]);
}

// ======================================================================
// suggest.json：旅行建議（鄉鎮相鄰表＋各鄉鎮裡的目標；SPEC §15.7「旅行建議」）
// 目標讀已匯出的 achievements／peaks／rail.json、map_town.json（id、格子 code 與計算結果一致），所以要在那幾項之後
// ======================================================================

if ($want('suggest')) {
    echo "suggest\n";
    $fix = require CFG . '/suggest.php';
    $towns = $pg->query('SELECT towncode FROM towns ORDER BY towncode')->fetchAll(PDO::FETCH_COLUMN);
    $isTown = array_flip($towns);
    $key = fn(string $a, string $b) => $a < $b ? "$a|$b" : "$b|$a";

    // 邊界相鄰：共用邊長 > 1 公尺（只碰到一個點的不算）
    $border = [];
    foreach ($pg->query("SELECT a.towncode AS a, b.towncode AS b
                         FROM towns a JOIN towns b ON a.towncode < b.towncode AND a.geom && b.geom AND ST_Intersects(a.geom, b.geom)
                         WHERE ST_Length(ST_CollectionExtract(ST_Intersection(a.geom, b.geom), 2)::geography) > 1") as $r) {
        $border[$key($r['a'], $r['b'])] = 'b';
    }
    printf("  邊界相鄰 %d 對\n", count($border));

    $pairs = $border;
    foreach ($fix['remove'] as [$a, $b]) {
        foreach ([$a, $b] as $c) if (!isset($isTown[$c])) warn("remove：找不到鄉鎮 $c");
        if (!isset($border[$key($a, $b)])) warn("remove：$a ↔ $b 原本就不相鄰");
        unset($pairs[$key($a, $b)]);
    }
    foreach ($fix['add'] as [$a, $b, $m]) {
        foreach ([$a, $b] as $c) if (!isset($isTown[$c])) warn("add：找不到鄉鎮 $c");
        if (!in_array($m, ['land', 'sea', 'air'], true)) warn("add：$a ↔ $b 方式 $m 不認得");
        // 原本就相鄰：land 不必加；sea／air 是把方式改成要搭船、搭飛機（例：旗津 ↔ 鼓山隔著港口）
        if (isset($border[$key($a, $b)]) && $m === 'land') warn("add：$a ↔ $b 原本就相鄰，不必加");
        $pairs[$key($a, $b)] = $m[0];   // l／s／a
    }
    $neighbors = [];
    foreach ($pairs as $k => $m) {
        [$a, $b] = explode('|', $k);
        $neighbors[$a][$b] = $m;
        $neighbors[$b][$a] = $m;
    }
    ksort($neighbors);
    foreach ($neighbors as &$n) ksort($n);
    unset($n);
    $lonely = array_diff($towns, array_keys($neighbors));
    if ($lonely) echo '  沒有鄰居的鄉鎮：' . implode('、', $lonely) . "\n";

    $hints = [];
    foreach ($fix['hint'] as [$t, $m, $from]) {
        if (!isset($isTown[$t])) warn("hint：找不到鄉鎮 $t");
        $hints[$t][] = [$m[0], $from];
    }

    // 目標：[kind, 名稱, 緯度, 經度, 對應, 附加]（格式同手搓迷霧 dashboard/explore_stats.php?type=suggest，兩邊的 js/suggest.js 才能相同）
    //   對應＝集點卡格子 [[成就 id, 格子 code], …]（山、車站：一站可能在好幾張卡）或成就 id
    //   kind：peak（附加＝海拔）、st、place（附加 true＝以村里判定，手動加入時只解鎖成就）、area（範圍跨多個鄉鎮）、fest（地點型附加＝活動名稱）
    //   緯度經度：手動加入與 Google 地圖用。車站取第一個點位（多點車站的中心可能不在任何一點的判定半徑內）；以村里、範圍判定的取代表點 rep
    $ach = json_decode(file_get_contents(OUT . '/achievements.json'), true);
    $peaks = json_decode(file_get_contents(OUT . '/peaks.json'), true);
    $rail = json_decode(file_get_contents(OUT . '/rail.json'), true);
    $targets = [];
    $seen = [];
    $addT = function (string $town, array $t) use (&$targets, &$seen) {
        $k = $town . '|' . $t[0] . '|' . json_encode($t[4]);
        if (isset($seen[$k])) return;
        $seen[$k] = true;
        $targets[$town][] = $t;
    };
    $items = [];   // [目標, [[緯度, 經度], …]]：點位 → 所在鄉鎮（落在海上的取最近的鄉鎮）
    foreach ($peaks['lists'] as $l) {
        foreach ($l['peaks'] as [$no, $name, $lat, $lng, $ele]) $items[] = [['peak', $name, $lat, $lng, [[$l['id'], $no]], round((float)$ele)], [[$lat, $lng]]];
    }
    // 車站：依車站索引排列；一站在好幾張卡時合成一個目標，對應列出每張卡的格子（格子 code＝卡片裡的第幾格，從 1 起）
    $stCells = [];   // 車站索引 → [[卡片 id, 格子 code], …]
    foreach ($rail['cards'] as $card) foreach ($card['cells'] as $k => $c) $stCells[$c['s']][] = [$card['id'], $k + 1];
    ksort($stCells);
    foreach ($stCells as $si => $cells) {
        $s = $rail['stations'][$si];
        $items[] = [['st', $s['name'], $s['pts'][0][0], $s['pts'][0][1], $cells], $s['pts']];
    }
    $unitDefs = $areaDefs = [];   // 以村里、範圍判定的地點：排在點位目標之後（同舊版順序）
    foreach ($ach['defs'] as $d) {
        $j = $d['judge'];
        if ($j['type'] === 'radius') {
            $items[] = [['place', $d['name'], $j['points'][0][0], $j['points'][0][1], $d['id']], $j['points']];
        } elseif ($j['type'] === 'units') {
            $unitDefs[] = $d;
        } elseif ($j['type'] === 'area') {
            $areaDefs[] = $d;
        } elseif ($j['type'] === 'festPlaces') {
            foreach ($j['places'] as $q) $items[] = [['fest', $q['name'], $q['lat'], $q['lng'], [[$d['id'], $q['code']]], $d['name']], [[$q['lat'], $q['lng']]]];
        } elseif ($j['type'] === 'festYears') {
            $items[] = [['fest', $d['name'], $j['points'][0][0], $j['points'][0][1], $d['id']], $j['points']];
        }
    }
    $pts = [];
    foreach ($items as $i => [, $list]) foreach ($list as [$lat, $lng]) $pts[] = sprintf('(%d,%F,%F)', $i, $lat, $lng);
    foreach (array_chunk($pts, 500) as $chunk) {
        foreach ($pg->query("WITH p(i, lat, lng) AS (VALUES " . implode(',', $chunk) . ")
                             SELECT p.i, t.towncode FROM p CROSS JOIN LATERAL (
                               SELECT towncode FROM towns ORDER BY geom <-> ST_SetSRID(ST_MakePoint(p.lng, p.lat), 4326) LIMIT 1) t") as $r) {
            $addT($r['towncode'], $items[(int)$r['i']][0]);
        }
    }
    // 以村里判定的地點：村里代碼前 8 碼就是鄉鎮
    foreach ($unitDefs as $d) {
        [$lat, $lng] = $d['rep'] ?? [null, null];
        foreach ($d['judge']['villages'] as $v) $addT(substr($v, 0, 8), ['place', $d['name'], $lat, $lng, $d['id'], true]);
    }
    // 以範圍判定的（國家公園、保護區）：和範圍重疊 ≥ 0.05 km² 的鄉鎮
    foreach ($areaDefs as $d) {
        [$lat, $lng] = $d['rep'] ?? [null, null];
        $in = implode(',', array_map([$pg, 'quote'], $d['judge']['areas']));
        foreach ($pg->query("SELECT DISTINCT t.towncode FROM towns t JOIN protected_areas a ON a.code IN ($in) AND a.geom && t.geom
                             WHERE ST_Area(ST_Intersection(a.geom, t.geom)::geography) >= 5e4") as $r) {
            $addT($r['towncode'], ['area', $d['name'], $lat, $lng, $d['id']]);
        }
    }
    ksort($targets);
    printf("  有目標的鄉鎮 %d、目標 %d 筆\n", count($targets), array_sum(array_map('count', $targets)));
    // 鄉鎮代表點（Google 地圖連結）：同迷霧地圖的補點代表點
    $rep = [];
    foreach (json_decode(file_get_contents(OUT . '/map_town.json'), true)['paths'] as $p) if (!empty($p['c'])) $rep[$p['code']] = $p['c'];

    write_json('suggest.json', [
        '_format' => [
            'neighbors' => '{towncode: {鄰居 towncode: 方式}}；b＝邊界相鄰、l＝隧道或橋、s＝船班、a＝航班（tools/config/suggest.php 修正後）',
            'hints' => '{towncode: [[方式, 起點說明]]}：只提示、不算鄰居的交通方式',
            'rep' => '{towncode: [緯度, 經度]}：鄉鎮代表點',
            'targets' => '{towncode: [[kind, 名稱, 緯度, 經度, 對應, 附加]]}；kind：peak（附加＝海拔）、st、place（附加 true＝以村里判定，手動加入時只解鎖成就）、area（範圍跨多個鄉鎮）、fest（地點型附加＝活動名稱）；對應＝[[成就 id, 格子 code]] 或成就 id（同手搓迷霧 type=suggest）',
            'fixes' => '設定檔的修正（selftest 檢查有套用）',
        ],
        'neighbors' => $neighbors,
        'hints' => $hints,
        'rep' => $rep,
        'targets' => $targets,
        'fixes' => ['add' => $fix['add'], 'remove' => $fix['remove']],
    ]);
}

// ======================================================================
// version.json：資料版本（前端版本不同時重新下載並重算）
// ======================================================================

$verFile = OUT . '/version.json';
$prev = is_file($verFile) ? json_decode(file_get_contents($verFile), true) : [];
$files = [];
$sizes = [];   // 位元組數：前端下載時顯示「已下載 / 總大小」
foreach (glob(OUT . '/*.json') as $f) {
    if (basename($f) === 'version.json') continue;
    $files[basename($f)] = substr(md5_file($f), 0, 8);
    $sizes[basename($f)] = filesize($f);
}
// 不影響計算結果的檔案（水系、旅行建議）變了不更新版本號，使用者不必重算
$noRecalc = array_flip(['map_water.json', 'suggest.json']);
$changed = array_diff_key($prev['files'] ?? [], $noRecalc) !== array_diff_key($files, $noRecalc);
write_json('version.json', [
    'version' => $changed ? date('YmdHis') : ($prev['version'] ?? date('YmdHis')),
    'files' => $files,
    'sizes' => $sizes,
]);
echo $changed ? "資料有變動，版本更新\n" : "資料沒有變動\n";
