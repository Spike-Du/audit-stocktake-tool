/* app.js — 现场盘点助手 主逻辑（离线 PWA，数据全部存本机 IndexedDB） */
(function () {
  'use strict';
  var P = window.ParseKit;
  var APP_VER = 'v25.6';
  var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  var KINDS = ['固定资产', '存货', '在建工程'];
  var STATUSES = ['未盘', '已盘', '账实相符', '盘亏', '盘盈', '待查'];
  var PAGE = 120;

  var CF_NUM = { prog: 1, comp: 1, pBase: 1, pMain: 1, pInstall: 1, pDebug: 1, stopDays: 1, amount: 1, beginAmt: 1, endAmt: 1, auxLen: 1, auxWeight: 1, auxVol: 1, packQty: 1, perPack: 1, grossW: 1, tareW: 1 };
  var INV_QUALITY = ['良品', '待检', '不合格', '呆滞', '临期', '过期', '受潮破损'];
  var INV_CUSTODY = ['自有', '代管（客户寄存）', '已售未提', '质押监管', '委外加工', '受托代销'];
  var INV_FLAGS = ['账外（盘盈）', '有账无物', '货位不符', '无标识', '权属存疑'];
  var INV_MEASURE = ['点数', '称重', '检尺', '换算', '估算'];
  var INV_MODE = ['全盘', '抽盘'];
  var INV_LABEL = ['一致', '不符'];
  var CIP_STATE = ['未开工', '在建', '停工', '达到预定可使用状态（未转固）', '已转固', '闲置或报废'];
  var CIP_REACHED = ['是', '否', '不确定'];
  var CIP_YN = ['是', '否'];
  var CIP_RUNTEST = ['是', '否', '不适用'];
  var CIP_STOP = ['资金', '审批手续', '设计变更', '施工方', '设备未到', '市场原因', '其他'];
  var CIP_DOCS = ['施工铭牌', '设备铭牌', '监理日志', '验收单', '试车记录'];
  function el(id) { return document.getElementById(id); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function toast(msg, ms) {
    var t = el('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('on'); }, ms || 2600);
  }
  function setBusy(txt) {
    var b = el('busy');
    if (!txt) { b.classList.add('hidden'); return; }
    el('busyTxt').textContent = txt; b.classList.remove('hidden');
  }
  function safeName(s) {
    return String(s == null ? '' : s).replace(/[\\/:*?"<>|\r\n\t]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '');
  }
  function fmtTs(ts) {
    var d = new Date(ts);
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }
  function fmtDateTime(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function hhmm(ts) { var d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  /* ================= IndexedDB ================= */
  var DB = null;
  function openDB() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('stocktake-db', 2);
      r.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('pmeta')) db.createObjectStore('pmeta', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = function () {
        DB = r.result;
        DB.onversionchange = function () { try { DB.close(); } catch (e) { } DB = null; };
        res(DB);
      };
      r.onerror = function () { rej(r.error); };
      r.onblocked = function () { rej(new Error('本地数据库被其他已打开的窗口占用（旧版本页面），请关闭本应用的其他标签页/窗口后重新打开')); };
    });
  }
  function req(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function store(name, mode) { return DB.transaction(name, mode).objectStore(name); }
  function dbGetAll(name) { return req(store(name, 'readonly').getAll()); }
  function dbGet(name, key) { return req(store(name, 'readonly').get(key)); }
  function dbPut(name, val) { return req(store(name, 'readwrite').put(val)); }
  function dbDel(name, key) { return req(store(name, 'readwrite').delete(key)); }
  function dbClear(name) { return req(store(name, 'readwrite').clear()); }

  /* ================= 状态 ================= */
  var S = {
    items: [], byId: {}, filter: { company: '', kind: '', status: '', kw: '' }, sort: 'default',
    viewIds: [], shown: 0, curId: null, lastLoc: null, locStatus: 'init',
    importCtx: null, thumbUrls: [], photoCache: {},
    settings: { baseDate: '', wmTitle: '', wmPrefix: '报表截止日：', auditor: '', supervisor: '', watermark: true, geoProvider: 'baidu', geoKey: '', overseaProvider: 'osm', overseaKey: '', filterKind: '' },
    geoBusy: false, geoErr: ''
  };
  var SET_DEFAULT = { baseDate: '', wmTitle: '', wmPrefix: '报表截止日：', auditor: '', supervisor: '', watermark: true, geoProvider: 'baidu', geoKey: '', overseaProvider: 'osm', overseaKey: '', filterKind: '' };
  async function loadSettings() {
    try {
      var m = await dbGet('meta', 'settings');
      S.settings = Object.assign({}, SET_DEFAULT, (m && m.v) || {});
    } catch (e) { S.settings = Object.assign({}, SET_DEFAULT); }
    // v25 迁移：境外地址解析默认启用 OpenStreetMap（旧版默认/曾保存为关闭或 Google 的一并切到 OSM）
    if (S.settings.overseaDefault !== 1) {
      S.settings.overseaDefault = 1;
      if (S.settings.overseaProvider !== 'osm') S.settings.overseaProvider = 'osm';
      try { await saveSettings(); } catch (e) { }
    }
  }
  // v1 → v2 迁移：旧版本只存了 photos（含 blob），补建轻量元数据表 pmeta（供地址补全与导出清单使用）
  async function migratePmeta() {
    try {
      var cnt = await req(store('pmeta', 'readonly').count());
      if (cnt > 0) return;
      var icnt = await req(store('photos', 'readonly').count());
      if (!icnt) return;
      await new Promise(function (res) {
        var c = store('photos', 'readonly').openCursor();
        c.onsuccess = function () {
          var cur = c.result;
          if (!cur) { res(); return; }
          var v = cur.value;
          dbPut('pmeta', {
            id: v.id, itemId: v.itemId, fileName: v.fileName, ts: v.ts,
            lat: v.lat === undefined ? null : v.lat, lng: v.lng === undefined ? null : v.lng, acc: v.acc === undefined ? null : v.acc,
            addr: v.addr || '', size: v.size || (v.blob && v.blob.size) || 0, watermarked: !!v.watermarked
          });
          cur.continue();
        };
        c.onerror = function () { res(); };
      });
    } catch (e) { }
  }

  function saveSettings() {
    return dbPut('meta', { k: 'settings', v: S.settings });
  }

  async function loadAll() {
    S.items = await dbGetAll('items');
    S.items.sort(function (a, b) { return (a.ord || 0) - (b.ord || 0); });
    S.byId = {};
    S.items.forEach(function (i) { S.byId[i.id] = i; });
    fillCompanies();
  }

  /* ================= 时钟与定位 ================= */
  function tick() {
    var d = new Date();
    el('clkTime').textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    el('clkDate').textContent = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + WEEK[d.getDay()];
  }
  function locate(event) {
    if (!StocktakeLocation.granted()) {
      S.locStatus = 'init'; paintLoc();
      if (event && event.type === 'click') StocktakeLocation.request();
      return;
    }
    if (!navigator.geolocation) { S.locStatus = 'unsupported'; paintLoc(); return; }
    if (!window.isSecureContext) { S.locStatus = 'insecure'; paintLoc(); return; }
    S.locStatus = 'pending'; paintLoc();
    navigator.geolocation.getCurrentPosition(function (pos) {
      var c = pos.coords, prev = S.lastLoc;
      var keepAddr = (prev && prev.addr && Math.abs(prev.lat - c.latitude) < 0.0003 && Math.abs(prev.lng - c.longitude) < 0.0003) ? prev.addr : '';
      S.lastLoc = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, ts: Date.now(), addr: keepAddr };
      S.locStatus = 'ok'; paintLoc();
      if (!keepAddr) resolveCurAddr();
    }, function (err) {
      S.locStatus = 'fail'; S.locErr = err && err.code; paintLoc();
    }, { enableHighAccuracy: true, timeout: 25000, maximumAge: 45000 });
  }
  function paintLoc() {
    var p = el('locPill');
    if (S.locStatus === 'ok' && S.lastLoc) {
      var L = S.lastLoc;
      if (L.addr) { p.textContent = L.addr; p.className = 'pill ok'; return; }
      var dom = isDomesticCoord(L.lat, L.lng);
      if (dom) {
        if (!S.settings.geoKey) { p.textContent = '已定位（未配置境内地图 Key，不显示地址）'; p.className = 'pill'; return; }
        p.textContent = S.geoErr ? '地址待解析（' + S.geoErr + '）' : '地址解析中…';
      } else {
        var op = S.settings.overseaProvider || 'osm';
        if (op === 'off') { p.textContent = '已定位（境外：未开启境外地址解析）'; p.className = 'pill'; return; }
        if (op === 'google' && !S.settings.overseaKey) { p.textContent = '已定位（境外：未填 Google Key）'; p.className = 'pill'; return; }
        p.textContent = S.geoErr ? '境外地址待解析（' + S.geoErr + '）' : '境外地址解析中…';
      }
      p.className = 'pill';
      return;
    } else if (S.locStatus === 'init') {
      p.textContent = '点「重定位」允许使用手机位置'; p.className = 'pill';
    } else if (S.locStatus === 'pending') {
      p.textContent = '定位中…（到开阔处或窗边等待 GPS 定位）'; p.className = 'pill';
    } else if (S.locStatus === 'insecure') {
      p.textContent = '定位需 HTTPS 访问（请用线上链接打开）'; p.className = 'pill bad';
    } else if (S.locStatus === 'unsupported') {
      p.textContent = '本浏览器不支持定位'; p.className = 'pill bad';
    } else {
      p.textContent = (S.locErr === 1 ? '定位权限被拒绝（可在系统应用权限设置中开启）' : '定位失败，点右侧「重定位」') +
        (S.lastLoc ? ' · 上次 ' + hhmm(S.lastLoc.ts) : '');
      p.className = 'pill bad';
    }
  }

  /* ================= 字段工具 ================= */
  function toNum(v) {
    if (v === null || v === undefined) return null;
    var s = String(v).replace(/[,，\s%¥￥]/g, '');
    if (s === '' || /^[-—–]+$/.test(s)) return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }
  function numOrBlank(v) { return (v === null || v === undefined || v === '') ? '' : Number(v); }
  function itemId(it) { return [it.kind || '', it.company || '', it.code || '', it.name || '', it.model || '', it.location || ''].join('|'); }
  function computeStatus(it) {
    if (it.done === null || it.done === undefined || it.done === '') return '未盘';
    var d = Number(it.done);
    if (it.bookQty !== null && it.bookQty !== undefined && it.bookQty !== '' && isFinite(Number(it.bookQty))) {
      var b = Number(it.bookQty);
      if (Math.abs(d - b) < 1e-9) return '账实相符';
      return d < b ? '盘亏' : '盘盈';
    }
    return '已盘';
  }
  function validStatus(s) { return STATUSES.indexOf(s) >= 0; }
  function defaultCompanyFromName(fn) {
    var raw = String(fn || '').replace(/\.[^.]+$/, '').trim();
    var s = raw
      .replace(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g, ' ')
      .replace(/(20\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/g, ' ')
      .replace(/(20\d{2})\s*年?\s*(年末|年度|期末|半年末|上半年|下半年)?/g, ' ');
    var re = /(固定资产|存货|在建工程)?\s*(盘点|清查|核查|统计)?\s*(明细|清单)?\s*表?$/;
    for (var i = 0; i < 4; i++) {
      var ns = s.replace(re, '');
      if (ns === s) break;
      s = ns;
    }
    s = s.replace(/[\s_\-—·、,，]+$/g, '').replace(/^[\s_\-—·、,，]+/g, '').trim();
    // 只有清洗后“像公司名”（以 公司/集团/厂/中心 等结尾）才自动预填；否则留空，强制手动填写
    return cleanCompanyName(s) || '';
  }
  function kindFromText(t) {
    t = String(t || '');
    if (/在建|工程/.test(t)) return '在建工程';
    if (/存货|库存|材料|商品|原料|周转|包装/.test(t)) return '存货';
    if (/固定|设备|房屋|建筑|车辆|电子|家具|器具|机器/.test(t)) return '固定资产';
    return '';
  }
  function photoFileName(it, seq, ts) {
    var comp = safeName(it.company) || '未填公司', nm = safeName(it.name) || '未命名';
    var md = it.model ? '（' + safeName(it.model) + '）' : '';
    var base = (comp + '_' + nm + md + '_' + seq + '_' + fmtTs(ts)).replace(/[\\/:*?"<>|]/g, '-');
    if (base.length > 96) base = base.slice(0, 96);
    return base + '.jpg';
  }

  /* ================= 盘点日期 / 水印 / 地图 ================= */
  function normalizeYMD(y, m, d) {
    y = +y; m = +m; d = +d;
    if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return '';
    return y + '-' + pad(m) + '-' + pad(d);
  }
  function extractDate(text) {
    text = String(text == null ? '' : text);
    var m = /(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(text);
    if (m) return normalizeYMD(m[1], m[2], m[3]);
    m = /(20\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/.exec(text);
    if (m) return normalizeYMD(m[1], m[2], m[3]);
    m = /(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/.exec(text);
    if (m) return normalizeYMD(m[1], m[2], m[3]);
    return '';
  }
  function detectDateFromAreas(fileName, sheetName, preRows) {
    var best = { date: '', score: 0 };
    function consider(text, baseScore) {
      text = String(text == null ? '' : text);
      if (!text) return;
      var kw = /(截止|截至|基准日|盘点日|盘点日期|盘点基准日|报表日|期末|数据截止)[^0-9]{0,8}(20\d{2})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})/.exec(text.replace(/\s+/g, ''));
      var d = kw ? normalizeYMD(kw[2], kw[3], kw[4]) : extractDate(text);
      if (!d) return;
      var sc = (kw ? 100 : 5) * baseScore;
      if (sc > best.score) best = { date: d, score: sc };
    }
    consider(String(fileName || '').replace(/\.[^.]+$/, ''), 1);
    consider(sheetName, 1);
    (preRows || []).forEach(function (row) {
      var rowText = (row || []).join(' ');
      if (/打印|制表|导出|生成时间|page\s*\d/i.test(rowText)) return; // 打印信息行里的打印日期不是盘点日
      (row || []).forEach(function (c) { consider(c, 1); });
      consider(rowText, 0.5);
    });
    return best;
  }
  function cleanCompanyName(text) {
    var s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!s) return '';
    s = s.replace(/[（(][^（）()]{0,40}(截止|截至|日期|盘点|年度|数据|20\d{2})[^（）()]{0,40}[）)]/g, ' ')
      .replace(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/g, ' ')
      .replace(/(20\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[日号]?/g, ' ')
      .replace(/\s+/g, ' ').trim();
    var re = /(固定资产|无形资产|存货|在建工程|低值易耗品|周转材料)?\s*(盘点|清查|核查|统计)?\s*(明细|清单|报表|表)?\s*[：:]?$/;
    for (var i = 0; i < 5; i++) {
      var ns = s.replace(re, '').trim();
      if (ns === s) break;
      s = ns;
    }
    s = s.replace(/[\s_\-—·、,，:：]+$/g, '').replace(/^[\s_\-—·、,，:：]+/g, '').trim();
    if (s.length >= 4 && s.length <= 30 && /(公司|集团|厂|中心|合伙企业|事务所|研究院|研究所)$/.test(s)) return s;
    return '';
  }
  function companyFromRows(rows, headerRow) {
    for (var r = 0; r < headerRow; r++) {
      var row = rows[r] || [];
      for (var c = 0; c < row.length; c++) {
        var nm = cleanCompanyName(row[c]);
        if (nm) return nm;
      }
    }
    return '';
  }
  function fmtDateCN(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return '';
    return (+m[1]) + '年' + (+m[2]) + '月' + (+m[3]) + '日';
  }
  function isDateOnlyTitle(t) {
    var x = String(t == null ? '' : t).replace(/\s+/g, '');
    if (!x) return false;
    return /^(20\d{2})年(\d{1,2})月(\d{1,2})[日号]?(盘点)?$/.test(x) || /^(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})[日号]?(盘点)?$/.test(x);
  }
  function watermarkTitle() {
    var st = S.settings;
    var custom = (st.wmTitle || '').trim();
    // “水印标题”若只填了日期（如 2026年6月30日），视为误填：按 前缀+日期 自动生成
    if (custom && !isDateOnlyTitle(custom)) return custom;
    var cn = fmtDateCN(st.baseDate);
    var pfx = (st.wmPrefix === undefined || st.wmPrefix === null) ? '报表截止日：' : String(st.wmPrefix).trim();
    return cn ? pfx + cn : '现场盘点';
  }
  function wrapText(ctx, text, maxW) {
    var out = [], cur = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === '\n') { out.push(cur); cur = ''; continue; }
      if (cur && ctx.measureText(cur + ch).width > maxW) { out.push(cur); cur = ch; } else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }
  var WM_FONT = '"PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';
  function drawWatermark(ctx, W, H, it, ts, loc) {
    var st = S.settings;
    var sc = W / 1600;
    var titleSize = Math.max(18, Math.round(54 * sc)), subSize = Math.max(12, Math.round(33 * sc));
    var pad = Math.max(12, Math.round(38 * sc)), gap = Math.max(4, Math.round(11 * sc));
    var maxW = W - pad * 2;
    var items = [];
    function push(text, size, bold, color) { if (text) items.push({ text: text, size: size, bold: bold, color: color || 'rgba(255,255,255,0.96)' }); }
    push(watermarkTitle(), titleSize, true, '#ffd75e');
    push([it.company, it.name + (it.model ? '（' + it.model + '）' : '')].filter(Boolean).join('  '), subSize, true);
    var cfw = it.cf || {}, l3 = '';
    if (it.kind === '存货') {
      l3 = [it.code ? '编码 ' + it.code : '', cfw.bin || it.location || '', (it.done !== null && it.done !== undefined && it.done !== '') ? '实盘 ' + it.done + (it.unit || '') : '', cfw.quality || ''].filter(Boolean).join(' · ');
    } else if (it.kind === '在建工程') {
      l3 = [it.code ? '编号 ' + it.code : '', (cfw.prog !== undefined ? '进度 ' + cfw.prog + '%' : ''), (cfw.comp !== undefined ? '完工度 ' + cfw.comp + '%' : ''), (cfw.stopDays !== undefined && cfw.stopDays !== '' ? '停工 ' + cfw.stopDays + '天' : ''), cfw.state || ''].filter(Boolean).join(' · ');
    } else {
      l3 = [it.code ? '编号 ' + it.code : '', it.location ? '地点 ' + it.location : ''].filter(Boolean).join(' · ');
    }
    push(l3, subSize, false);
    push('实盘时间 ' + fmtDateTime(ts) + (st.auditor && st.auditor.trim() ? '  盘点人 ' + st.auditor.trim() : ''), subSize, false);
    if (loc) {
      // 在建工程：只显示定位地址这一处地点（不再另打建设地点）；地址未解析时标注待解析
      push(loc.addr ? loc.addr : '位置：地址待解析（联网后自动补全）', subSize, false);
    } else if (it.kind === '在建工程' && it.location) {
      // 未取得定位时，若有建设地点则显示这一处（仍只显示一个地点）
      push(it.location, subSize, false);
    } else {
      push('未获取到定位（GPS 未定位）', subSize, false);
    }
    var lines = [];
    items.forEach(function (itm) {
      ctx.font = (itm.bold ? 'bold ' : '') + itm.size + 'px ' + WM_FONT;
      wrapText(ctx, itm.text, maxW).forEach(function (t) { lines.push({ text: t, size: itm.size, bold: itm.bold, color: itm.color }); });
    });
    var totalH = 0;
    lines.forEach(function (ln, i) { totalH += ln.size * 1.3 + (i ? gap : 0); });
    var top = Math.max(pad, H - pad - totalH);
    var gTop = Math.max(0, top - pad * 1.8);
    var grad = ctx.createLinearGradient(0, gTop, 0, H);
    grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(0.5, 'rgba(0,0,0,0.55)'); grad.addColorStop(1, 'rgba(0,0,0,0.8)');
    ctx.fillStyle = grad; ctx.fillRect(0, gTop, W, H - gTop);
    var y = top;
    ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = Math.max(2, 4 * sc); ctx.shadowOffsetY = Math.max(1, Math.round(2 * sc));
    lines.forEach(function (ln, i) {
      if (i) y += gap;
      ctx.font = (ln.bold ? 'bold ' : '') + ln.size + 'px ' + WM_FONT;
      ctx.fillStyle = ln.color;
      ctx.fillText(ln.text, pad, y);
      y += ln.size * 1.3;
    });
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  }
  async function processPhoto(file, it, batchImport) {
    var ts = Date.now();
    var loc = !batchImport && S.lastLoc ? { lat: S.lastLoc.lat, lng: S.lastLoc.lng, acc: S.lastLoc.acc, addr: S.lastLoc.addr || '' } : null;
    // 在建工程：建设地点 = 定位地点（拍照时取当前定位地址写入）
    if (it.kind === '在建工程' && loc && loc.addr) it.location = loc.addr;
    try {
      var bmp = await createImageBitmap(file);
      var sc = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      var w = Math.max(1, Math.round(bmp.width * sc)), h = Math.max(1, Math.round(bmp.height * sc));
      var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      var ctx = cv.getContext('2d');
      ctx.drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();
      var wmT = '';
      var addWatermark = !batchImport && S.settings.watermark;
      if (addWatermark) { wmT = watermarkTitle(); drawWatermark(ctx, w, h, it, ts, loc); }
      var blob = await new Promise(function (res) { cv.toBlob(function (b) { res(b); }, 'image/jpeg', 0.82); });
      if (blob) return { blob: blob, ts: ts, loc: loc, watermarked: addWatermark, wmTitle: wmT };
    } catch (e) { }
    if (batchImport) throw new Error('无法解码此图片');
    if (S.settings.watermark) throw new Error('这张照片无法生成水印，请重新拍照或选择 JPG / PNG 图片。');
    return { blob: file, ts: ts, loc: loc, watermarked: false, wmTitle: '' };
  }

  /* ---- 坐标转换（WGS84 → GCJ-02 → BD-09）与地图链接 ---- */
  var X_PI = Math.PI * 3000.0 / 180.0, AA = 6378245.0, EE = 0.00669342162296594323;
  function isDomesticCoord(lat, lng) { return lat >= 17.5 && lat <= 54.5 && lng >= 72.5 && lng <= 135.5; }
  function outOfChina(lat, lng) { return !isDomesticCoord(lat, lng); }
  function tLat(x, y) {
    var r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
    return r;
  }
  function tLng(x, y) {
    var r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
    return r;
  }
  function wgsToGcj(lat, lng) {
    if (outOfChina(lat, lng)) return { lat: lat, lng: lng };
    var dLat = tLat(lng - 105.0, lat - 35.0), dLng = tLng(lng - 105.0, lat - 35.0);
    var radLat = lat / 180.0 * Math.PI, magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    var sq = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((AA * (1 - EE)) / (magic * sq) * Math.PI);
    dLng = (dLng * 180.0) / (AA / sq * Math.cos(radLat) * Math.PI);
    return { lat: lat + dLat, lng: lng + dLng };
  }
  function gcjToBd(lat, lng) {
    var z = Math.sqrt(lng * lng + lat * lat) + 0.00002 * Math.sin(lat * X_PI);
    var th = Math.atan2(lat, lng) + 0.000003 * Math.cos(lng * X_PI);
    return { lat: z * Math.sin(th) + 0.006, lng: z * Math.cos(th) + 0.0065 };
  }
  function mapLinks(lat, lng, label) {
    var g = wgsToGcj(lat, lng), b = gcjToBd(g.lat, g.lng);
    var lb = encodeURIComponent(label || '盘点位置');
    return {
      amap: 'https://uri.amap.com/marker?position=' + g.lng.toFixed(6) + ',' + g.lat.toFixed(6) + '&name=' + lb + '&coordinate=gaode&callnative=1',
      baidu: 'https://api.map.baidu.com/marker?location=' + b.lat.toFixed(6) + ',' + b.lng.toFixed(6) + '&title=' + lb + '&content=' + lb + '&output=html&coord_type=bd09ll&src=webapp.stocktake.assistant',
      google: 'https://www.google.com/maps/search/?api=1&query=' + Number(lat).toFixed(6) + ',' + Number(lng).toFixed(6)
    };
  }

  /* ---- 逆地理编码（百度 / 腾讯 Web 服务，JSONP） ---- */
  function canGeo(lat, lng) {
    var st = S.settings;
    if (lat !== undefined && lat !== null) {
      if (isDomesticCoord(Number(lat), Number(lng))) return !!st.geoKey;
      return st.overseaProvider === 'osm' || (st.overseaProvider === 'google' && !!st.overseaKey);
    }
    return !!st.geoKey || st.overseaProvider === 'osm' || (st.overseaProvider === 'google' && !!st.overseaKey);
  }
  function fetchJson(url, ms) {
    return new Promise(function (res, rej) {
      var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var done = false;
      var timer = setTimeout(function () { if (done) return; done = true; try { ctl && ctl.abort(); } catch (e) { } rej(new Error('超时')); }, ms || 7000);
      fetch('/address?url=' + encodeURIComponent(url), ctl ? { signal: ctl.signal } : {}).then(function (r) { return r.json(); }).then(function (j) {
        if (done) return; done = true; clearTimeout(timer); res(j);
      }, function (e) {
        if (done) return; done = true; clearTimeout(timer); rej(e);
      });
    });
  }
  var OSM_LAST = 0;
  async function reverseGeocode(lat, lng) {
    var st = S.settings;
    // 按坐标自动切换：境内(含港澳台)走百度/腾讯；境外走境外服务（OSM / Google）
    if (!isDomesticCoord(Number(lat), Number(lng))) {
      var prov = st.overseaProvider || 'osm';
      try {
        if (prov === 'osm') {
          // OSM 公共 Nominatim 限速：每秒最多 1 次；请求间隔至少 1.1 秒
          var waitMs = 1100 - (Date.now() - OSM_LAST);
          if (waitMs > 0) await sleep(waitMs);
          OSM_LAST = Date.now();
          var oj = await fetchJson('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=zh-CN&lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng), 8000);
          if (oj && oj.display_name) { S.geoErr = ''; return String(oj.display_name); }
          S.geoErr = (oj && oj.error) || '境外地址解析失败';
        } else if (prov === 'google' && st.overseaKey) {
          var gj = await fetchJson('https://maps.googleapis.com/maps/api/geocode/json?language=zh-CN&latlng=' + encodeURIComponent(lat + ',' + lng) + '&key=' + encodeURIComponent(st.overseaKey), 8000);
          if (gj && gj.status === 'OK' && gj.results && gj.results[0]) { S.geoErr = ''; return gj.results[0].formatted_address || ''; }
          S.geoErr = (gj && (gj.error_message || gj.status)) || '境外地址解析失败';
        } else {
          S.geoErr = prov === 'google' ? '境外未填 Google Key' : '境外地址服务未开启';
        }
      } catch (e) { S.geoErr = (e && e.message) || '境外解析失败'; }
      return '';
    }
    if (!st.geoKey) return '';
    try {
      if (st.geoProvider === 'tencent') {
        var d = await fetchJson('https://apis.map.qq.com/ws/geocoder/v1/?location=' + lat + ',' + lng + '&coord_type=1&key=' + encodeURIComponent(st.geoKey) + '&output=json', 8000);
        if (d && d.status === 0 && d.result) {
          var r = d.result, rec = (r.formatted_addresses && r.formatted_addresses.recommend) || '';
          S.geoErr = '';
          return [r.address, rec ? '（' + rec + '）' : ''].join('').trim();
        }
        S.geoErr = (d && d.message) || '解析失败';
      } else {
        var d2 = await fetchJson('https://api.map.baidu.com/reverse_geocoding/v3/?ak=' + encodeURIComponent(st.geoKey) + '&output=json&coordtype=wgs84ll&location=' + lat + ',' + lng, 8000);
        if (d2 && d2.status === 0 && d2.result) {
          var r2 = d2.result, poi = r2.semantic_description || r2.sematic_description || '';
          S.geoErr = '';
          return [r2.formatted_address || '', poi ? '（' + poi + '）' : ''].join('').trim();
        }
        S.geoErr = (d2 && (d2.message || d2.msg)) || ('解析失败' + (d2 && d2.status ? ' code ' + d2.status : ''));
      }
    } catch (e) { S.geoErr = (e && e.message) || '解析失败'; }
    return '';
  }
  async function resolveCurAddr() {
    if (!S.lastLoc || S.lastLoc.addr) return;
    if (!canGeo(S.lastLoc.lat, S.lastLoc.lng)) return;
    if (navigator.onLine === false) return;
    var t = S.lastLoc;
    var addr = await reverseGeocode(t.lat, t.lng);
    if (addr && S.lastLoc === t) t.addr = addr;
    if (S.lastLoc) paintLoc();
  }
  async function ensureAddrForCapture() {
    if (!S.lastLoc || S.lastLoc.addr || navigator.onLine === false) return;
    if (!canGeo(S.lastLoc.lat, S.lastLoc.lng)) return;
    var t = S.lastLoc;
    var addr = '';
    try { addr = await Promise.race([reverseGeocode(t.lat, t.lng), sleep(2200).then(function () { return ''; })]); } catch (e) { }
    if (addr) { t.addr = addr; if (S.lastLoc === t) paintLoc(); }
  }
  async function fillPendingAddresses(manual) {
    var st = S.settings;
    if (!canGeo()) { if (manual) toast('请先在「地图地址解析」中填写 Key（或开启境外地址服务）并保存'); return; }
    if (navigator.onLine === false) { if (manual) toast('当前无网络，联网后会自动补全地址'); return; }
    if (S.geoBusy) return;
    S.geoBusy = true;
    var okN = 0, failN = 0, remain = 0;
    try {
      var list = await dbGetAll('pmeta');
      var pend = list.filter(function (p) { return p.lat !== null && p.lat !== undefined && !p.addr; });
      pend.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
      for (var i = 0; i < pend.length; i++) {
        if (manual && el('geoPending')) el('geoPending').textContent = '正在补全地址… ' + (i + 1) + ' / ' + pend.length;
        var addr = await reverseGeocode(pend[i].lat, pend[i].lng);
        if (addr) {
          await new Promise(function (resolve, reject) {
            var tx = DB.transaction('pmeta', 'readwrite');
            var photos = tx.objectStore('pmeta');
            var get = photos.get(pend[i].id);
            get.onsuccess = function () { if (get.result) { get.result.addr = addr; photos.put(get.result); okN++; } };
            tx.oncomplete = resolve;
            tx.onabort = tx.onerror = function () { reject(tx.error); };
          });
        }
        else { failN++; if (failN >= 3) break; }
        await sleep(150);
      }
      remain = pend.length - okN;
      if (manual) toast('地址补全：成功 ' + okN + ' 张' + (failN ? '，失败 ' + failN + ' 张' + (S.geoErr ? '（' + S.geoErr + '）' : '') : ''), 3800);
    } catch (e) { if (manual) toast('地址补全出错：' + (e && e.message || e)); }
    S.geoBusy = false;
    var pe = el('geoPending');
    if (pe) pe.textContent = '待补全地址的带定位照片：' + Math.max(0, remain) + ' 张';
    if (manual) { try { var all = await dbGetAll('pmeta'); var r2 = all.filter(function (p) { return p.lat !== null && p.lat !== undefined && !p.addr; }).length; if (el('geoPending')) el('geoPending').textContent = '待补全地址的带定位照片：' + r2 + ' 张'; } catch (e) { } }
  }

  /* ================= 列表渲染 ================= */
  function fillCompanies() {
    var list = [];
    S.items.forEach(function (item) {
      var company = item.company || '';
      if (company && list.indexOf(company) < 0) list.push(company);
    });
    list.sort(function (a, b) { return a.localeCompare(b, 'zh'); });
    if (S.filter.company && list.indexOf(S.filter.company) < 0) S.filter.company = '';
    el('fCompany').textContent = S.filter.company || '全部公司（' + S.items.length + ' 项）';
    var companies = [''].concat(list);
    el('companyList').innerHTML = companies.map(function (company) {
      var label = company || '全部公司（' + S.items.length + ' 项）';
      return '<div class="company-row"><button type="button" class="company-choice" data-company="' + esc(company) +
        '" aria-checked="' + (company === S.filter.company) + '" role="radio">' + esc(label) + '</button>' +
        (company ? '<button type="button" class="company-delete" data-delete-company="' + esc(company) +
          '" aria-label="删除' + esc(company) + '">删除</button>' : '') + '</div>';
    }).join('');
  }

  async function deleteCompany(company) {
    var records = S.items.filter(function (item) { return (item.company || '') === company; });
    if (!records.length) return;
    var count = records.reduce(function (total, item) { return total + (item.photos || []).length; }, 0);
    if (!confirm('删除「' + company + '」？\n该公司 ' + records.length + ' 条盘点记录及 ' + count +
      ' 张照片将从本机删除，建议先导出备份。')) return;
    setBusy('正在删除公司数据…');
    try {
      await new Promise(function (resolve, reject) {
        var tx = DB.transaction(['items', 'photos', 'pmeta'], 'readwrite');
        var ids = new Set();
        var cursor = tx.objectStore('items').openCursor();
        cursor.onsuccess = function () {
          var row = cursor.result;
          if (row) {
            if ((row.value.company || '') === company) { ids.add(row.value.id); row.delete(); }
            row.continue();
            return;
          }
          ['photos', 'pmeta'].forEach(function (name) {
            var photos = tx.objectStore(name).openCursor();
            photos.onsuccess = function () {
              var photo = photos.result;
              if (!photo) return;
              if (ids.has(photo.value.itemId)) photo.delete();
              photo.continue();
            };
          });
        };
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = function () { reject(tx.error || new Error('数据库操作失败')); };
      });
      S.photoCache = {};
      await loadAll();
      renderList();
      el('companyDialog').close();
      toast('已删除「' + company + '」');
    } catch (e) { alert('删除失败：' + (e && e.message || e)); }
    setBusy('');
  }

  function filtered() {
    var f = S.filter, kw = f.kw.trim().toLowerCase();
    var arr = S.items.filter(function (i) {
      if (f.company && (i.company || '') !== f.company) return false;
      if (f.kind && (i.kind || '') !== f.kind) return false;
      if (f.status === '未盘' && i.status !== '未盘') return false;
      if (f.status === '已盘' && i.status === '未盘') return false;
      if (f.status === 'diff' && !(i.status === '盘亏' || i.status === '盘盈')) return false;
      if (kw) {
        var hay = [i.name, i.code, i.model, i.location, i.company, i.note].join(' ').toLowerCase();
        var serial = String(i.sourceSerial == null ? '' : i.sourceSerial).trim().toLowerCase();
        if (serial !== kw && hay.indexOf(kw) < 0) return false;
      }
      return true;
    });
    if (S.sort === 'undone') arr.sort(function (a, b) { return (a.status === '未盘' ? 0 : 1) - (b.status === '未盘' ? 0 : 1) || (a.ord || 0) - (b.ord || 0); });
    else if (S.sort === 'diff') arr.sort(function (a, b) { return (isDiff(b) ? 1 : 0) - (isDiff(a) ? 1 : 0) || (a.ord || 0) - (b.ord || 0); });
    else if (S.sort === 'name') arr.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh'); });
    if (kw) {
      arr.sort(function (a, b) {
        var aExact = String(a.sourceSerial == null ? '' : a.sourceSerial).trim().toLowerCase() === kw;
        var bExact = String(b.sourceSerial == null ? '' : b.sourceSerial).trim().toLowerCase() === kw;
        return Number(bExact) - Number(aExact);
      });
    }
    return arr;
  }
  function isDiff(i) { return i.status === '盘亏' || i.status === '盘盈'; }
  function cardHtml(it) {
    var ph = (it.photos || []).length;
    var qty = (it.bookQty !== null && it.bookQty !== undefined && it.bookQty !== '') ? '账面 ' + it.bookQty + (it.unit || '') : (it.unit ? '单位 ' + it.unit : '');
    var q2 = (it.done !== null && it.done !== undefined && it.done !== '') ? '<span class="done">实盘 ' + it.done + (it.note ? ' · 有备注' : '') + '</span>' : '';
    var sub = [];
    if (it.code) sub.push('编号 ' + esc(it.code));
    if (it.location) sub.push(esc(it.location));
    var cf0 = it.cf || {};
    if (it.kind === '在建工程') {
      var c3 = [];
      if (cf0.state) c3.push(esc(cf0.state));
      if (cf0.prog !== undefined) c3.push('进度 ' + esc(cf0.prog) + '%');
      if (cf0.comp !== undefined) c3.push('完工度 ' + esc(cf0.comp) + '%');
      if (cf0.stopDays !== undefined && cf0.stopDays !== '') c3.push('停工 ' + esc(cf0.stopDays) + '天');
      if (c3.length) sub.push(c3.join(' · '));
    } else if (it.kind === '存货') {
      var c4 = [];
      if (cf0.category) c4.push(esc(cf0.category));
      if (cf0.bin) c4.push('库位 ' + esc(cf0.bin));
      if (cf0.quality) c4.push(esc(cf0.quality));
      if (cf0.amount !== undefined && cf0.amount !== '') c4.push('金额 ' + esc(Number(cf0.amount).toLocaleString('zh-CN')));
      if (c4.length) sub.push(c4.join(' · '));
    }
    return '<div class="card" data-open="' + esc(it.id) + '">' +
      '<div class="c-top">' + (it.sourceSerial ? '<span class="serial">序号 ' + esc(it.sourceSerial) + '</span>' : '') + '<span class="tag k-' + esc(it.kind) + '">' + esc(it.kind || '未分类') + '</span>' +
      '<span class="badge s-' + esc(it.status || '未盘') + '">' + esc(it.status || '未盘') + '</span></div>' +
      '<div class="c-name">' + esc(it.name) + (it.model ? '<span class="model">（' + esc(it.model) + '）</span>' : '') + '</div>' +
      (sub.length ? '<div class="c-sub">' + sub.join(' · ') + '</div>' : '') +
      '<div class="c-bot"><span>' + qty + '</span><span class="ph">' + (ph ? '照片 ' + ph + ' 张' : '未拍照') + '</span>' + q2 + '</div>' +
      '</div>';
  }
  function setKindFilter(kind, silent) {
    S.filter.kind = kind || '';
    var box = el('fKind');
    if (box) Array.prototype.forEach.call(box.children, function (c) { c.classList.toggle('on', c.dataset.k === S.filter.kind); });
    // 同步保存到设置：关闭/重开应用后，类别筛选仍停在上次选择的类别（对应页签保持蓝色）
    if (!silent) {
      S.settings.filterKind = S.filter.kind;
      saveSettings();
    }
  }
  function renderList() {
    var arr = filtered();
    S.viewIds = arr.map(function (i) { return i.id; });
    S.shown = 0;
    var doneN = 0, diffN = 0;
    arr.forEach(function (i) { if (i.status !== '未盘') doneN++; if (isDiff(i)) diffN++; });
    el('stats').innerHTML = (S.settings.baseDate ? '<span>盘点基准日 <b>' + esc(S.settings.baseDate) + '</b></span>' : '') +
      '<span>共 <b>' + arr.length + '</b> 项</span><span>已盘 <b>' + doneN + '</b></span><span>未盘 <b>' + (arr.length - doneN) + '</b></span>' +
      '<span class="s-bad">差异 <b>' + diffN + '</b></span>';
    var box = el('list');
    if (!arr.length) {
      box.innerHTML = S.items.length
        ? '<div class="empty">当前筛选条件下没有记录。<br>换个筛选词，或点上方「全部」查看。</div>'
        : '<div class="empty">还没有数据。<br>点上方 <b>「导入盘点表」</b> 选择 Excel(.xlsx) 或 CSV，<br>会自动识别表头并列出字段匹配结果。<br>也可以点「说明」下载盘点表模板。</div>';
      return;
    }
    showMore(true);
  }
  function showMore(reset) {
    var box = el('list'), arr = filtered();
    if (reset) { box.innerHTML = ''; S.shown = 0; }
    var end = Math.min(arr.length, S.shown + PAGE), html = '';
    for (var i = S.shown; i < end; i++) html += cardHtml(S.byId[arr[i].id]);
    box.insertAdjacentHTML('beforeend', html);
    S.shown = end;
    var old = box.querySelector('.more'); if (old) old.remove();
    if (S.shown < arr.length) {
      box.insertAdjacentHTML('beforeend', '<button class="more" id="btnMore">已显示 ' + S.shown + ' / ' + arr.length + ' 项，点击加载更多</button>');
    }
  }

  /* ================= 详情页 ================= */
  function revokeThumbs() {
    S.thumbUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) { } });
    S.thumbUrls = [];
    S.photoCache = {};
  }
  function optHtml(list, cur, emptyLabel) {
    var h = '<option value="">' + (emptyLabel === undefined ? '— 未选 —' : emptyLabel) + '</option>';
    list.forEach(function (v) { h += '<option value="' + esc(v) + '"' + (String(cur == null ? '' : cur) === v ? ' selected' : '') + '>' + esc(v) + '</option>'; });
    return h;
  }
  function chipsHtml(cft, list, cur) {
    var arr = String(cur || '').split('、').map(function (x) { return x.trim(); });
    return list.map(function (v) {
      return '<button type="button" class="tchip' + (arr.indexOf(v) >= 0 ? ' on' : '') + '" data-cft="' + cft + '" data-v="' + esc(v) + '">' + esc(v) + '</button>';
    }).join('');
  }
  function cfv(v) { return (v === undefined || v === null) ? '' : esc(v); }
  function cfNum(it, k) { var cf = it.cf || {}; return (cf[k] === undefined || cf[k] === null || cf[k] === '') ? '' : esc(cf[k]); }
  function qtyDiff(it) {
    if (it.done === null || it.done === undefined || it.done === '') return '';
    if (it.bookQty === null || it.bookQty === undefined || it.bookQty === '') return '';
    return Math.round((Number(it.done) - Number(it.bookQty)) * 1e6) / 1e6;
  }
  function diffLabel(it) {
    var d = qtyDiff(it);
    if (d === '') return '—';
    return (d > 0 ? '+' : '') + d;
  }
  function diffDomHtml(it) {
    var d = qtyDiff(it);
    if (d === '') return '—';
    return (d > 0 ? '+' : '') + d;
  }
  function cipWarnHtml(it) {
    var cf = it.cf || {}, w = [];
    if (cf.state === '在建' && cf.comp !== undefined && cf.comp !== '' && Number(cf.comp) >= 95) w.push('完工度≥95%但状态仍为「在建」：关注是否达到预定可使用状态未及时转固（折旧起点）。');
    if (cf.state === '达到预定可使用状态（未转固）') w.push('已达预定可使用状态但未转固：留存现场运行/验收证据，考虑转固调整建议。');
    if (cf.longStop === '是' || cf.state === '停工') w.push('停工/长时间停工：记录停工原因并关注减值迹象。');
    if (cf.longStop === '是' && (cf.stopDays === undefined || cf.stopDays === '')) w.push('已选「长时间停工」：请填写停工天数（天）。');
    if (cf.reached === '是' && (cf.state === '在建' || cf.state === '停工')) w.push('“达到预定可使用状态”选了“是”，但工程状态仍为在建/停工，请核对。');
    if (cf.state === '未开工' && cf.comp !== undefined && cf.comp !== '' && Number(cf.comp) > 0) w.push('状态为“未开工”但完工度>0，请核对。');
    return w.length ? '<div class="warnbox">' + w.map(function (x) { return '<div>提示：' + esc(x) + '</div>'; }).join('') + '</div>' : '';
  }
  function statusOptions(it) {
    return STATUSES.map(function (s2) { return '<option' + (s2 === (it.status || '未盘') ? ' selected' : '') + '>' + s2 + '</option>'; }).join('');
  }
  function buildFaForm(it) {
    return '<div class="sec"><h3>盘点结果</h3><div class="form-grid">' +
      '<div class="fld"><label>实盘数量</label><input type="number" inputmode="decimal" step="any" id="inDone" data-f="done" value="' + (it.done === null || it.done === undefined ? '' : esc(it.done)) + '" placeholder="填写实盘数"></div>' +
      '<div class="fld"><label>盘点状态</label><select id="inStatus" data-f="status">' + statusOptions(it) + '</select></div>' +
      '<div class="fld full"><div class="quick">' +
      '<button type="button" data-act="same">按账面数相符</button>' +
      '<button type="button" data-act="zero">实盘为 0</button>' +
      '<button type="button" data-act="reset">清空实盘数</button></div></div>' +
      '<div class="fld full"><label>备注</label><textarea id="inNote" data-f="note" placeholder="如：外观完好、存放于 3F 东侧货架、标签缺失…">' + esc(it.note || '') + '</textarea></div>' +
      '</div><div class="saved" id="dSaved"></div></div>';
  }
  function buildInvForm(it) {
    var cf = it.cf || {}, unit = it.unit || '';
    return '<div class="sec"><h3>实盘录入（存货）</h3><div class="form-grid">' +
      '<div class="fld"><label>盘点数量 *' + (unit ? '（' + esc(unit) + '）' : '') + '</label><input type="number" inputmode="decimal" step="any" id="inDone" data-f="done" value="' + (it.done === null || it.done === undefined ? '' : esc(it.done)) + '" placeholder="现场实盘"></div>' +
      '<div class="fld"><label title="自动 = 盘点数量 − 账面数量">差异（自动）</label><div class="ro" id="dDiff">' + diffDomHtml(it) + '</div></div>' +
      '<div class="fld"><label>实盘件数（箱/托/包）</label><input type="number" inputmode="decimal" step="any" data-cf="packQty" value="' + cfNum(it, 'packQty') + '"></div>' +
      '<div class="fld"><label>每件含量（1 件 = ? ' + esc(unit || '单位') + '）</label><input type="number" inputmode="decimal" step="any" data-cf="perPack" value="' + cfNum(it, 'perPack') + '"></div>' +
      '<div class="fld full"><div class="quick"><button type="button" data-act="calcPack">按「件数 × 每件含量」填入盘点数量</button></div></div>' +
      '<div class="fld"><label>实盘长度（m）</label><input type="number" inputmode="decimal" step="any" data-cf="auxLen" value="' + cfNum(it, 'auxLen') + '"></div>' +
      '<div class="fld"><label>实盘重量（kg）</label><input type="number" inputmode="decimal" step="any" data-cf="auxWeight" value="' + cfNum(it, 'auxWeight') + '"></div>' +
      '<div class="fld"><label>实盘体积（m³）</label><input type="number" inputmode="decimal" step="any" data-cf="auxVol" value="' + cfNum(it, 'auxVol') + '"></div>' +
      '<div class="fld"><label>毛重（kg）</label><input type="number" inputmode="decimal" step="any" data-cf="grossW" value="' + cfNum(it, 'grossW') + '"></div>' +
      '<div class="fld"><label>皮重（kg）</label><input type="number" inputmode="decimal" step="any" data-cf="tareW" value="' + cfNum(it, 'tareW') + '"></div>' +
      '<div class="fld"><label>测量方法</label><select data-cf="measure">' + optHtml(INV_MEASURE, cf.measure) + '</select></div>' +
      '<div class="fld"><label>盘点方式</label><select data-cf="mode">' + optHtml(INV_MODE, cf.mode) + '</select></div>' +
      '<div class="fld full"><div class="quick"><button type="button" data-act="calcNet">按「毛重 − 皮重」填入实盘重量</button></div></div>' +
      '</div></div>' +
      '<div class="sec"><h3>质量、权属与异常</h3><div class="form-grid">' +
      '<div class="fld"><label>质量状态</label><select data-cf="quality">' + optHtml(INV_QUALITY, cf.quality) + '</select></div>' +
      '<div class="fld"><label>货权</label><select data-cf="custody">' + optHtml(INV_CUSTODY, cf.custody) + '</select></div>' +
      '<div class="fld"><label>标签核对</label><select data-cf="labelOk">' + optHtml(INV_LABEL, cf.labelOk) + '</select></div>' +
      '<div class="fld"><label>批次 / 批号</label><input type="text" data-cf="batch" value="' + cfv(cf.batch) + '"></div>' +
      '<div class="fld"><label>有效期 / 生产日期</label><input type="text" data-cf="expiry" value="' + cfv(cf.expiry) + '"></div>' +
      '<div class="fld"><label>库位 / 货位</label><input type="text" data-cf="bin" value="' + cfv(cf.bin) + '"></div>' +
      '<div class="fld full"><label>异常标记（可多选）</label><div class="chips">' + chipsHtml('flags', INV_FLAGS, cf.flags) + '</div></div>' +
      '</div></div>' +
      '<div class="sec"><h3>盘点结论</h3><div class="form-grid">' +
      '<div class="fld"><label>盘点状态</label><select id="inStatus" data-f="status">' + statusOptions(it) + '</select></div>' +
      '<div class="fld full"><label>原因 / 备注</label><textarea id="inNote" data-f="note" placeholder="差异原因、存放状态、需跟进事项…">' + esc(it.note || '') + '</textarea></div>' +
      '</div><div class="saved" id="dSaved"></div></div>';
  }
  function buildCipForm(it) {
    var cf = it.cf || {};
    var locAddr = (S.lastLoc && S.lastLoc.addr) ? S.lastLoc.addr : '';
    return '<div class="sec"><h3>现场查看（在建工程）</h3><div class="form-grid">' +
      '<div class="fld full"><label>建设地点（= 定位地点，拍照时自动写入当前定位地址）</label>' +
      '<div style="display:flex;gap:8px;align-items:stretch"><input type="text" id="cipLoc" data-f="loc" value="' + esc(it.location || '') + '" placeholder="建设地点/定位地址" style="flex:1;min-width:0">' +
      '<button type="button" class="act" data-act="useLoc" style="margin:0;min-height:44px;padding:0 12px;white-space:nowrap">取定位地址</button></div>' +
      '<div class="foot-note" style="margin-top:4px">当前定位地址：' + (locAddr ? esc(locAddr) : '（尚未取得，请先在顶部点「重定位」并联网解析）') + '</div></div>' +
      '<div class="fld full"><label>工程状态</label><select data-cf="state">' + optHtml(CIP_STATE, cf.state) + '</select></div>' +
      '<div class="fld"><label>形象进度（%）</label><input type="number" inputmode="decimal" min="0" max="100" step="1" data-cf="prog" value="' + cfNum(it, 'prog') + '" placeholder="0–100"></div>' +
      '<div class="fld"><label>综合完工度（%）</label><input type="number" inputmode="decimal" min="0" max="100" step="1" data-cf="comp" value="' + cfNum(it, 'comp') + '" placeholder="0–100"></div>' +
      '<div class="fld full"><details><summary class="foot-note" style="cursor:pointer;padding:4px 0">分部进度（选填：基础/主体/设备安装/调试收尾，可一键算平均）</summary><div class="form-grid" style="margin-top:8px">' +
      '<div class="fld"><label>基础 %</label><input type="number" inputmode="decimal" min="0" max="100" step="1" data-cf="pBase" value="' + cfNum(it, 'pBase') + '"></div>' +
      '<div class="fld"><label>主体 %</label><input type="number" inputmode="decimal" min="0" max="100" step="1" data-cf="pMain" value="' + cfNum(it, 'pMain') + '"></div>' +
      '<div class="fld"><label>设备安装 %</label><input type="number" inputmode="decimal" min="0" max="100" step="1" data-cf="pInstall" value="' + cfNum(it, 'pInstall') + '"></div>' +
      '<div class="fld"><label>调试收尾 %</label><input type="number" inputmode="decimal" min="0" max="100" step="1" data-cf="pDebug" value="' + cfNum(it, 'pDebug') + '"></div>' +
      '</div><div class="quick"><button type="button" data-act="calcComp">按分部平均填入综合完工度</button><button type="button" data-act="syncProg">综合完工度 = 形象进度</button></div></details></div>' +
      '<div class="fld"><label>实际数量</label><input type="number" inputmode="decimal" step="any" id="inDone" data-f="done" value="' + (it.done === null || it.done === undefined ? '' : esc(it.done)) + '" placeholder="现场清点"></div>' +
      '<div class="fld"><label title="自动 = 实际数量 − 账面数量">盈亏数量（自动）</label><div class="ro" id="dDiff">' + diffLabel(it) + '</div></div>' +
      '<div class="fld"><label>投入使用时点（实际/预计）</label><input type="text" data-cf="useDate" value="' + cfv(cf.useDate) + '" placeholder="如 2026-08-31 或 预计2027-03"></div>' +
      '<div class="fld"><label>是否达到预定可使用状态</label><select data-cf="reached">' + optHtml(CIP_REACHED, cf.reached) + '</select></div>' +
      '<div class="fld"><label>是否长时间停工</label><select data-cf="longStop">' + optHtml(CIP_YN, cf.longStop) + '</select></div>' +
      '<div class="fld" id="cipStopDaysWrap"' + ((cf.longStop === '是' || cf.state === '停工') ? '' : ' style="display:none"') + '><label>停工天数（天）</label><input type="number" inputmode="numeric" min="0" step="1" data-cf="stopDays" value="' + cfNum(it, 'stopDays') + '" placeholder="如 30"></div>' +
      '<div class="fld"><label>是否试运行 / 试生产</label><select data-cf="runTest">' + optHtml(CIP_RUNTEST, cf.runTest) + '</select></div>' +
      '<div class="fld full"><label>停工原因（可多选）</label><div class="chips">' + chipsHtml('stopReason', CIP_STOP, cf.stopReason) + '</div></div>' +
      '<div class="fld full" id="cipWarn">' + cipWarnHtml(it) + '</div>' +
      '</div></div>' +
      '<div class="sec"><h3>访谈与证据</h3><div class="form-grid">' +
      '<div class="fld full"><label>已见资料（可多选）</label><div class="chips">' + chipsHtml('docs', CIP_DOCS, cf.docs) + '</div></div>' +
      '<div class="fld"><label>访谈对象</label><input type="text" data-cf="interviewee" value="' + cfv(cf.interviewee) + '" placeholder="项目负责人/施工方/监理/其他"></div>' +
      '<div class="fld"><label>实地察看记录索引号</label><input type="text" data-cf="visitRef" value="' + cfv(cf.visitRef) + '" placeholder="拍照后自动填入首张文件名"></div>' +
      '<div class="fld full"><label>访谈要点</label><textarea data-cf="interview" placeholder="询问进度、停工原因、是否试运行、预计投产时间…">' + cfv(cf.interview) + '</textarea></div>' +
      '</div></div>' +
      '<div class="sec"><h3>盘点结论</h3><div class="form-grid">' +
      '<div class="fld"><label>盘点状态</label><select id="inStatus" data-f="status">' + statusOptions(it) + '</select></div>' +
      '<div class="fld full"><label>备注 / 差异说明</label><textarea id="inNote" data-f="note" placeholder="现场情况、差异原因、需跟进证据…">' + esc(it.note || '') + '</textarea></div>' +
      '</div><div class="saved" id="dSaved"></div></div>';
  }

  function renderDetail() {
    var it = S.byId[S.curId];
    if (!it) { closeDetail(); return; }
    revokeThumbs();
    var idx = S.viewIds.indexOf(it.id);
    el('dPos').textContent = (idx >= 0 ? (idx + 1) + ' / ' + S.viewIds.length + '  ' : '') + (it.kind || '');
    el('dPrev').disabled = idx <= 0;
    el('dNext').disabled = idx < 0 || idx >= S.viewIds.length - 1;
    var infoRows = '';
    if (it.code) infoRows += '<div>编号/编码：<span class="v">' + esc(it.code) + '</span></div>';
    if (it.model) infoRows += '<div>规格型号：<span class="v">' + esc(it.model) + '</span></div>';
    if (it.location) infoRows += '<div>存放地点：<span class="v">' + esc(it.location) + '</span></div>';
    infoRows += '<div>账面数量：<span class="v">' + ((it.bookQty !== null && it.bookQty !== undefined && it.bookQty !== '') ? esc(it.bookQty) + ' ' + esc(it.unit || '') : '—') + '</span></div>';
    var cfi = it.cf || {};
    if (it.kind === '存货') {
      var i1 = [];
      if (cfi.category) i1.push('类别 ' + esc(cfi.category));
      if (cfi.bin) i1.push('库位 ' + esc(cfi.bin));
      if (cfi.batch) i1.push('批次 ' + esc(cfi.batch));
      if (cfi.amount !== undefined && cfi.amount !== '') i1.push('账面金额 ' + esc(Number(cfi.amount).toLocaleString('zh-CN')));
      if (i1.length) infoRows += '<div>' + i1.join('　') + '</div>';
    } else if (it.kind === '在建工程') {
      var i2 = [];
      if (cfi.beginDate) i2.push('建设期开始 ' + esc(cfi.beginDate));
      if (cfi.beginAmt !== undefined && cfi.beginAmt !== '') i2.push('期初金额 ' + esc(cfi.beginAmt));
      if (cfi.endAmt !== undefined && cfi.endAmt !== '') i2.push('期末金额 ' + esc(cfi.endAmt));
      if (i2.length) infoRows += '<div>' + i2.join('　') + '</div>';
    }
    var phs = it.photos || [];
    var grid = phs.map(function (pid, i) {
      var ph = S.photoCache[pid];
      var url = ph ? ph._url : '';
      return '<div class="pht"><img src="' + url + '" alt="photo' + (i + 1) + '">' +
        '<button class="del" data-del="' + esc(pid) + '">删除</button>' +
        '<div class="nm">' + (ph ? esc(ph.fileName) : '') + '</div></div>';
    }).join('');
    grid += '<button class="pht add" data-act="cam">拍照<small>第 ' + (phs.length + 1) + ' 张</small></button>' +
      '<button class="pht add album" data-act="album">从相册<small>选已有照片</small></button>';

    var exList = it.extra || [];
    var exHtml = '<details class="sec"><summary style="font-weight:700;font-size:14.5px;cursor:pointer">截止日期与原表其他字段（' + exList.length + ' 项）</summary><div class="d-rows" style="margin-top:8px">' +
      '<div>截止日期：<span class="v">' + esc(it.cutoff || S.settings.baseDate || '—') + '</span></div>' +
      exList.map(function (kv) { return '<div>' + esc(kv[0]) + '：<span class="v">' + esc(kv[1]) + '</span></div>'; }).join('') +
      '</div></details>' +
      '';
    var formHtml = it.kind === '存货' ? buildInvForm(it) : (it.kind === '在建工程' ? buildCipForm(it) : buildFaForm(it));
    el('dBody').innerHTML =
      '<div class="d-info">' +
      '<div class="d-title">' + esc(it.name) + '</div>' +
      '<div class="d-meta"><span class="tag k-' + esc(it.kind) + '">' + esc(it.kind || '未分类') + '</span>' +
      '<span class="badge s-' + esc(it.status || '未盘') + '">' + esc(it.status || '未盘') + '</span>' +
      (it.company ? '<span class="tag">' + esc(it.company) + '</span>' : '') + '</div>' +
      '<div class="d-rows">' + infoRows + '</div></div>' +

      '<div class="sec"><h3>现场照片 <small>共 ' + phs.length + ' 张 · 点图片放大核对水印</small></h3><div class="photogrid">' + grid + '</div>' +
      '<div class="foot-note" style="margin-top:8px">提示：请以本应用内照片 / 导出包为准；手机相册里相机自动保存的原图不带水印。</div></div>' +

      exHtml +
      formHtml;
    el('dBody').scrollTop = 0;
    // 异步装载缩略图
    phs.forEach(function (pid) {
      var cached = S.photoCache[pid];
      if (cached && cached._url) return;
      dbGet('photos', pid).then(function (ph) {
        if (!ph || !ph.blob) return;
        ph._url = URL.createObjectURL(ph.blob);
        S.thumbUrls.push(ph._url);
        S.photoCache[pid] = ph;
        var delBtn = el('dBody').querySelector('[data-del="' + pid + '"]');
        if (delBtn) {
          var box = delBtn.parentNode, img = box.querySelector('img'), nm = box.querySelector('.nm');
          if (img) img.src = ph._url;
          if (nm) nm.textContent = ph.fileName;
          if (ph.lat !== null && ph.lat !== undefined && !box.querySelector('.loc')) {
            box.insertAdjacentHTML('afterbegin', '<button class="loc" data-map="' + pid + '">定位</button>');
          }
        }
      });
    });
    if (!phs.length) { /* nothing */ }
  }
  function openDetail(id) {
    S.curId = id;
    var it0 = S.byId[id];
    if (it0 && it0.kind === '在建工程' && !String(it0.location || '').trim() && S.lastLoc && S.lastLoc.addr) {
      it0.location = S.lastLoc.addr; saveItem(it0);
    }
    el('detail').classList.remove('hidden');
    renderDetail();
  }
  function closeDetail() {
    S.curId = null; revokeThumbs();
    el('detail').classList.add('hidden');
    renderList();
  }
  function markSaved() {
    var s = el('dSaved'); if (s) s.textContent = '已保存 ' + hhmm(Date.now()) + ':' + pad(new Date().getSeconds());
  }
  async function saveItem(it) {
    it.updatedAt = Date.now();
    await dbPut('items', it);
    markSaved();
  }
  function refreshStatusDom(it) {
    var st = el('inStatus'); if (st) st.value = it.status;
    var b = el('dBody').querySelector('.d-meta .badge');
    if (b) { b.className = 'badge s-' + it.status; b.textContent = it.status; }
  }

  function updateCipWarn(it) {
    var wrap = el('cipStopDaysWrap');
    if (wrap) { var cf = it.cf || {}; wrap.style.display = (cf.longStop === '是' || cf.state === '停工') ? '' : 'none'; }
    var w = el('cipWarn'); if (w) w.innerHTML = cipWarnHtml(it);
  }
  async function onDetailField(f, target) {
    var it = S.byId[S.curId]; if (!it) return;
    if (f === 'done') {
      it.done = target.value === '' ? null : toNum(target.value);
      if (target.value !== '' && it.done === null) { toast('实盘数量需为数字'); return; }
      it.status = computeStatus(it);
      refreshStatusDom(it);
      var dd = el('dDiff'); if (dd) dd.textContent = it.kind === '存货' ? diffDomHtml(it) : diffLabel(it);
      updateCipWarn(it);
    } else if (f === 'status') {
      it.status = validStatus(target.value) ? target.value : '未盘';
      refreshStatusDom(it);
    } else if (f === 'note') {
      it.note = target.value.trim();
    } else if (f === 'loc') {
      it.location = target.value.trim();
      toast('建设地点已保存');
    }
    await saveItem(it);
  }
  async function onCfField(k, t) {
    var it = S.byId[S.curId]; if (!it) return;
    it.cf = it.cf || {};
    var v = t.value;
    if (CF_NUM[k]) {
      if (String(v).trim() === '') delete it.cf[k];
      else {
        var n = toNum(v);
        if (n === null) { toast('请输入数字'); return; }
        if (k === 'prog' || k === 'comp' || k === 'pBase' || k === 'pMain' || k === 'pInstall' || k === 'pDebug') {
          n = Math.max(0, Math.min(100, n));
          if (String(t.value) !== String(n)) t.value = n;
        }
        if (k === 'stopDays') { n = Math.max(0, Math.round(n)); if (String(t.value) !== String(n)) t.value = n; }
        it.cf[k] = n;
      }
    } else it.cf[k] = String(v).trim();
    await saveItem(it);
    updateCipWarn(it);
  }
  async function toggleChip(t) {
    var it = S.byId[S.curId]; if (!it) return;
    it.cf = it.cf || {};
    var key = t.dataset.cft, val = t.dataset.v;
    var arr = String(it.cf[key] || '').split('、').map(function (x) { return x.trim(); }).filter(Boolean);
    var i = arr.indexOf(val);
    if (i >= 0) { arr.splice(i, 1); t.classList.remove('on'); } else { arr.push(val); t.classList.add('on'); }
    it.cf[key] = arr.join('、');
    await saveItem(it);
  }
  async function quickAct(act) {
    var it = S.byId[S.curId]; if (!it) return;
    it.cf = it.cf || {};
    if (act === 'calcPack') {
      if (it.cf.packQty === undefined || it.cf.perPack === undefined) { toast('请先填「实盘件数」和「每件含量」'); return; }
      it.done = Math.round(it.cf.packQty * it.cf.perPack * 1e6) / 1e6; it.status = computeStatus(it);
      var inp = el('inDone'); if (inp) inp.value = it.done;
      var dd = el('dDiff'); if (dd) dd.textContent = diffDomHtml(it);
      refreshStatusDom(it); await saveItem(it); toast('已填入盘点数量 ' + it.done + (it.unit || ''));
    } else if (act === 'calcNet') {
      if (it.cf.grossW === undefined || it.cf.tareW === undefined) { toast('请先填「毛重」和「皮重」'); return; }
      var net = Math.round((it.cf.grossW - it.cf.tareW) * 1e6) / 1e6;
      if (net < 0) { toast('毛重小于皮重，请核对'); return; }
      it.cf.auxWeight = net;
      var wi = el('dBody').querySelector('[data-cf="auxWeight"]'); if (wi) wi.value = net;
      await saveItem(it); toast('已按 毛重 − 皮重 填入实盘重量 ' + net + ' kg');
    } else if (act === 'useLoc') {
      if (!S.lastLoc || !S.lastLoc.addr) { toast('当前还没有定位地址：请先点顶部「重定位」并联网解析地址'); return; }
      it.location = S.lastLoc.addr;
      var li = el('cipLoc'); if (li) li.value = it.location;
      await saveItem(it); toast('建设地点已取定位地址：' + it.location);
    } else if (act === 'syncProg' || act === 'calcComp') {
      if (act === 'syncProg') {
        if (it.cf.prog === undefined) { toast('请先填「形象进度」'); return; }
        it.cf.comp = it.cf.prog;
      } else {
        var parts = ['pBase', 'pMain', 'pInstall', 'pDebug'].map(function (k) { return it.cf[k]; }).filter(function (v) { return v !== undefined; });
        if (!parts.length) { toast('请先填至少一个分部进度'); return; }
        it.cf.comp = Math.round(parts.reduce(function (a, b) { return a + Number(b); }, 0) / parts.length);
      }
      var ci = el('dBody').querySelector('[data-cf="comp"]'); if (ci) ci.value = it.cf.comp;
      await saveItem(it); updateCipWarn(it); toast('综合完工度已填入 ' + it.cf.comp + '%');
    }
  }

  var VIEWER_URL = '';
  async function openViewer(pid) {
    var ph = (S.photoCache[pid] && S.photoCache[pid].blob) ? S.photoCache[pid] : await dbGet('photos', pid);
    if (!ph || !ph.blob) { toast('照片不存在'); return; }
    if (VIEWER_URL) { try { URL.revokeObjectURL(VIEWER_URL); } catch (e) { } }
    VIEWER_URL = URL.createObjectURL(ph.blob);
    el('viewerImg').src = VIEWER_URL;
    el('viewerCap').innerHTML = '<div>' + esc(ph.fileName) + '</div><div>拍摄时间：' + fmtDateTime(ph.ts) +
      '　水印标题：<b>' + esc(ph.wmTitle || (ph.watermarked ? '（旧版照片，未记录）' : '（无水印）')) + '</b></div>';
    el('viewer').classList.remove('hidden');
  }
  function closeViewer() {
    el('viewer').classList.add('hidden');
    if (VIEWER_URL) { try { URL.revokeObjectURL(VIEWER_URL); } catch (e) { } VIEWER_URL = ''; }
  }
  async function openPhotoMap(pid) {
    var ph = (S.photoCache[pid] && S.photoCache[pid].lat !== undefined) ? S.photoCache[pid] : await dbGet('photos', pid);
    if (!ph || ph.lat === null || ph.lat === undefined) { toast('该照片没有定位信息'); return; }
    var it = S.byId[S.curId] || {};
    var label = (it.name || '盘点位置') + (it.code ? ' ' + it.code : '');
    var links = mapLinks(ph.lat, ph.lng, label);
    if (!isDomesticCoord(Number(ph.lat), Number(ph.lng))) { location.assign(links.google); return; }
    var useAmap = confirm('查看位置：\n点「确定」用高德地图，点「取消」用百度地图');
    location.assign(useAmap ? links.amap : links.baidu);
  }

  function photoMatchKey(value) {
    return String(value == null ? '' : value).normalize('NFKC').trim().toLowerCase();
  }

  function matchPhotoFiles(files, items, field) {
    var byKey = new Map();
    items.forEach(function (item) {
      var key = photoMatchKey(item[field]);
      if (!key) return;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(item);
    });
    return files.map(function (file) {
      var stem = photoMatchKey(file.name.replace(/\.[^.]+$/, ''));
      var candidates = byKey.get(stem);
      var base = stem.replace(/(?:[ _-]+(?:照片)?[0-9]+|\s*\([0-9]+\))$/, '');
      if (!candidates && base !== stem) candidates = byKey.get(base.trim());
      return { file: file, item: candidates && candidates.length === 1 ? candidates[0] : null,
        status: candidates ? (candidates.length === 1 ? '匹配' : '重复资产，需核对') : '未匹配' };
    });
  }

  async function saveBatchPhoto(item, file) {
    var photo = await processPhoto(file, item, true);
    await new Promise(function (resolve, reject) {
      var tx = DB.transaction(['items', 'photos', 'pmeta'], 'readwrite');
      var items = tx.objectStore('items');
      var lookup = items.get(item.id);
      lookup.onsuccess = function () {
        var current = lookup.result;
        if (!current) { tx.abort(); return; }
        var sequence = (current.pseq || 0) + 1;
        var id = 'p' + crypto.randomUUID();
        var meta = { id: id, itemId: item.id, fileName: photoFileName(current, sequence, photo.ts),
          ts: photo.ts, lat: null, lng: null, acc: null, addr: '', size: photo.blob.size,
          watermarked: false, wmTitle: '' };
        current.pseq = sequence;
        current.photos = (current.photos || []).concat(id);
        current.updatedAt = photo.ts;
        if (current.kind === '在建工程') {
          current.cf = current.cf || {};
          if (!current.cf.visitRef) current.cf.visitRef = meta.fileName;
        }
        items.put(current);
        tx.objectStore('pmeta').put(meta);
        tx.objectStore('photos').put(Object.assign({}, meta, { blob: photo.blob }));
      };
      tx.oncomplete = resolve;
      tx.onabort = function () { reject(tx.error || new Error('保存失败')); };
    });
  }

  function bindBatchPhotos() {
    var dialog = el('photoImport'), company = el('photoCompany'), mode = el('photoMatchMode');
    var save = el('photoImportSave'), preview = el('photoPreview'), source = el('photoSourceStatus');
    var input = el('inBatchPhotos'), files = [], matches = [], saving = false, pickingFolder = false;
    var controls = [company, mode, save, el('pickBatchPhotos'), el('pickPhotoFolder'), el('photoImportClose')];

    function render() {
      var items = S.items.filter(function (item) { return item.company === company.value; });
      matches = mode.value ? matchPhotoFiles(files, items, mode.value) : [];
      var matched = matches.filter(function (match) { return match.item; }).length;
      var ambiguous = matches.filter(function (match) { return match.status === '重复资产，需核对'; }).length;
      el('photoSummary').textContent = matches.length ? '可导入 ' + matched + ' 张 · 未匹配 ' +
        (matches.length - matched - ambiguous) + ' 张 · 重复资产 ' + ambiguous + ' 张' : '';
      preview.replaceChildren();
      matches.forEach(function (match) {
        var row = document.createElement('li');
        var item = match.item;
        row.textContent = match.file.name + ' → ' + (item ? item.name +
          (item.sourceSerial ? '（序号 ' + item.sourceSerial + '）' : '') : match.status);
        preview.appendChild(row);
      });
      save.disabled = !matched || saving || pickingFolder;
      el('pickBatchPhotos').disabled = !company.value || saving || pickingFolder;
      el('pickPhotoFolder').disabled = el('pickBatchPhotos').disabled;
      mode.disabled = !files.length || saving || pickingFolder;
    }

    function selectFiles(selection) {
      files = selection;
      source.textContent = files.length ? '已选 ' + files.length + ' 张照片' : '未找到可导入的照片';
      render();
    }

    el('btnPhotoImport').onclick = function () {
      var companies = companyList().filter(function (entry) { return entry.company; });
      if (!companies.length) { toast('请先导入包含公司名称的盘点表'); return; }
      company.replaceChildren(new Option('请选择公司', ''));
      companies.forEach(function (entry) { company.add(new Option(entry.company, entry.company)); });
      company.value = S.filter.company || '';
      files = []; mode.value = ''; source.textContent = '';
      render();
      dialog.showModal();
    };
    company.onchange = render;
    mode.onchange = render;
    el('photoImportClose').onclick = function () { if (!saving) dialog.close(); };
    dialog.addEventListener('cancel', function (event) { if (saving) event.preventDefault(); });
    dialog.addEventListener('close', function () {
      StocktakePhotoFolders.clear();
      files = []; matches = []; input.value = '';
    });
    el('pickBatchPhotos').onclick = function () { input.value = ''; input.click(); };
    input.onchange = function () {
      if (!dialog.open || !input.files.length) return;
      StocktakePhotoFolders.clear();
      selectFiles(Array.from(input.files));
    };
    el('pickPhotoFolder').onclick = function () {
      files = [];
      source.textContent = '正在选择照片文件夹…';
      pickingFolder = true;
      render();
      StocktakePhotoFolders.pick();
    };
    window.receivePhotoFolder = function (entries, error) {
      pickingFolder = false;
      if (!dialog.open) { StocktakePhotoFolders.clear(); return; }
      selectFiles(entries || []);
      if (error || entries === null) source.textContent = error || '已取消选择文件夹';
    };

    save.onclick = async function () {
      var pending = matches.filter(function (match) { return match.item; });
      if (saving || !pending.length) return;
      var failures = [], saved = 0;
      saving = true;
      controls.forEach(function (control) { control.disabled = true; });
      try {
        for (var match of pending) {
          source.textContent = '正在导入 ' + (saved + failures.length + 1) + ' / ' + pending.length;
          try {
            var file = match.file;
            if (file.id) {
              var response = await fetch('/folder-photo/' + file.id);
              if (!response.ok) throw new Error('无法读取照片');
              file = await response.blob();
            }
            await saveBatchPhoto(match.item, file);
            saved++;
          } catch (e) { failures.push(match.file); }
        }
        await loadAll();
        renderList();
        var summary = '已导入 ' + saved + ' 张，跳过 ' + (files.length - pending.length) + ' 张，失败 ' + failures.length + ' 张';
        if (failures.length) {
          selectFiles(failures);
          source.textContent = summary + '。可重试失败照片。';
        } else { dialog.close(); toast(summary, 4500); }
      } catch (e) {
        dialog.close();
        alert('已成功保存 ' + saved + ' 张。请重开应用刷新记录。');
      } finally {
        saving = false;
        controls.forEach(function (control) { control.disabled = false; });
        if (dialog.open) render();
      }
    };
  }

  async function onPickPhotos(files) {
    var it = S.byId[S.curId]; if (!it || !files || !files.length) return;
    setBusy('正在保存照片…');
    try {
      await ensureAddrForCapture();
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (!/^image\//.test(f.type || '') && !/\.(jpe?g|png|webp|heic|heif|bmp)$/i.test(f.name || '')) continue;
        var res = await processPhoto(f, it);
        var ts = res.ts, loc = res.loc;
        it.pseq = (it.pseq || 0) + 1;
        var pid = 'p' + ts.toString(36) + Math.random().toString(36).slice(2, 7);
        var meta = {
          id: pid, itemId: it.id, fileName: photoFileName(it, it.pseq, ts), ts: ts,
          lat: loc ? loc.lat : null, lng: loc ? loc.lng : null, acc: loc ? Math.round(loc.acc) : null,
          addr: loc ? (loc.addr || '') : '', size: res.blob.size, watermarked: !!res.watermarked, wmTitle: res.wmTitle || ''
        };
        await dbPut('pmeta', meta);
        await dbPut('photos', Object.assign({}, meta, { blob: res.blob }));
        if (it.kind === '在建工程' && meta.fileName) {
          it.cf = it.cf || {};
          if (!it.cf.visitRef) it.cf.visitRef = meta.fileName;
        }
        (it.photos = it.photos || []).push(pid);
        await saveItem(it);
        await sleep(30);
      }
      renderDetail();
      toast('已保存第 ' + ((it.photos || []).length) + ' 张' + (S.settings.watermark ? ' · 水印标题：' + watermarkTitle() : '（未加水印）') + (it.kind === '在建工程' && S.lastLoc && S.lastLoc.addr ? ' · 建设地点已更新为定位地址' : ''), 4200);
      if (canGeo() && navigator.onLine !== false) setTimeout(function () { fillPendingAddresses(false); }, 800);
    } catch (e) { alert('保存照片失败：' + (e && e.message || e)); }
    setBusy('');
  }

  async function onDeletePhoto(pid) {
    var it = S.byId[S.curId]; if (!it) return;
    if (!confirm('删除这张照片？（不可恢复）')) return;
    await dbDel('photos', pid);
    await dbDel('pmeta', pid);
    it.photos = (it.photos || []).filter(function (x) { return x !== pid; });
    if (S.photoCache[pid]) { try { URL.revokeObjectURL(S.photoCache[pid]._url); } catch (e) { } delete S.photoCache[pid]; }
    await saveItem(it);
    renderDetail();
  }

  /* ================= 导入 ================= */
  async function parseImportFile(file) {
    var buf = new Uint8Array(await file.arrayBuffer()), sheets;
    if (buf[0] === 0xd0 && buf[1] === 0xcf || /\.xls$/i.test(file.name) && buf[0] !== 0x50) {
      const book = XLSX.read(buf, {type:'array',cellText:true});
      sheets = book.SheetNames.map(name => ({name, rows:XLSX.utils.sheet_to_json(book.Sheets[name], {header:1,raw:false,defval:''})}));
    } else if (buf[0] === 0x50 && buf[1] === 0x4b || /\.xls[xm]$/i.test(file.name) && buf[0] !== 0xd0) sheets = await P.parseXlsx(buf);
    else if (/\.(csv|txt)$/i.test(file.name)) {
      var rows = P.parseCsvText(P.decodeTextAuto(buf));
      sheets = [{ name: file.name.replace(/\.[^.]+$/, ''), rows: rows }];
    }
    else throw new Error('请选择 Excel 或 CSV 文件；聊天链接需先下载为文件。');
    var previews = [], issues = [], fileCompany = defaultCompanyFromName(file.name);
    var bestDate = { date: '', score: 0 };
    for (var si = 0; si < sheets.length; si++) {
      var sh = sheets[si];
      var rows2 = (sh.rows || []).filter(function (r) { return r && r.some(function (c) { return String(c == null ? '' : c).trim() !== ''; }); });
      if (rows2.length < 2) continue;
      var det = P.detectTable(rows2);
      var cols = det.cols;
      var hasName = cols.some(function (c) { return c.field === 'name' || c.field === 'code'; });
      if (!hasName) {
        var hit = cols.filter(function (c) { return c.field; }).map(function (c) { return c.header + '→' + c.field; });
        issues.push('工作表「' + sh.name + '」第 ' + (det.headerRow + 1) + ' 行未匹配到「名称/编号」列' + (hit.length ? '（仅匹配到：' + hit.join('、') + '）' : '（该行没有可识别的列名）'));
        continue;
      }
      var preRows = rows2.slice(0, det.headerRow);
      var dInfo = detectDateFromAreas(file.name, sh.name, preRows);
      if (dInfo.date && dInfo.score > bestDate.score) bestDate = dInfo;
      var comp = companyFromRows(preRows, det.headerRow) || fileCompany;
      var kind = P.guessKind(sh.name + ' ' + file.name) || '固定资产';
      var hasBook = cols.some(function (c) { return c.field === 'bookQty'; });
      previews.push({
        fileName: file.name, defCompany: comp, sheet: sh.name, headerRow: det.headerRow, cols: cols,
        dataRows: rows2.slice(det.headerRow + 1), kind: kind,
        defaultQty: (!hasBook && kind === '固定资产') ? '1' : ''
      });
    }
    if (!previews.length && !issues.length) issues.push('未找到可识别的表头行（需含「名称」或「编号」列）');
    return { previews: previews, detectedDate: bestDate.date, dateScore: bestDate.score, issues: issues };
  }
  async function handleImportFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    setBusy('正在解析 ' + files.length + ' 个文件…');
    var previews = [], dates = {}, failed = [];
    for (var fi = 0; fi < files.length; fi++) {
      try {
        var r = await parseImportFile(files[fi]);
        if (!r.previews.length) { failed.push(files[fi].name + '（' + (r.issues[0] || '未识别到表头') + '）'); continue; }
        previews = previews.concat(r.previews);
        if (r.issues.length) failed.push('部分跳过 ' + files[fi].name + '：' + r.issues.join('；'));
        if (r.detectedDate) dates[r.detectedDate] = (dates[r.detectedDate] || 0) + r.dateScore;
      } catch (e) { failed.push(files[fi].name + '（' + ((e && e.message) || e) + '）'); }
    }
    setBusy('');
    if (!previews.length) { alert('导入失败：\n' + (failed.join('\n') || '未找到可识别的表头行')); return; }
    var detDate = '';
    for (var d in dates) { if (!detDate || dates[d] > dates[detDate]) detDate = d; }
    var kindUniq = {};
    previews.forEach(function (p) { if (p.kind) kindUniq[p.kind] = 1; });
    var ku = Object.keys(kindUniq);
    S.importCtx = { previews: previews, overwrite: false, detectedDate: detDate, cutoff: detDate || '', failed: failed, kindView: ku.length === 1 ? ku[0] : '' };
    renderImport();
    if (failed.length) toast('有 ' + failed.length + ' 项未导入或部分跳过（详见导入页顶部）', 3600);
  }

  function renderImport() {
    var ctx = S.importCtx; if (!ctx) return;
    var fieldOpts = function (cur) {
      var h = '<option value=""' + (cur === '' ? ' selected' : '') + '>— 保留为附加列 —</option>';
      h += '<optgroup label="基本信息（通用 / 固定资产）">';
      P.FIELDS.forEach(function (f) {
        h += '<option value="' + f.key + '"' + (f.key === cur ? ' selected' : '') + '>' + esc(f.label) + '</option>';
      });
      h += '</optgroup><optgroup label="现场 / 扩展（存货 · 在建工程）">';
      (P.CF_FIELDS || []).forEach(function (f) {
        h += '<option value="' + f.key + '"' + (f.key === cur ? ' selected' : '') + '>' + esc(f.label) + '</option>';
      });
      h += '</optgroup>';
      h += '<option value="__drop__"' + (cur === '__drop__' ? ' selected' : '') + '>✕ 不导入（忽略此列）</option>';
      return h;
    };
    var fnames = [];
    ctx.previews.forEach(function (p) { if (fnames.indexOf(p.fileName) < 0) fnames.push(p.fileName); });
    var html = '<div class="imp-card"><div class="foot-note">已选 <b>' + fnames.length + '</b> 个文件，共 <b>' + ctx.previews.length +
      '</b> 个工作表：' + fnames.map(esc).join('、') + '。<br>表里有什么列就收什么列：能对上的自动对上（可改下拉框），<b>对不上的列默认原样保留为「附加列」</b>，会显示在详情页并写入导出的 Excel；不要的列选「不导入」即可。' +
      (ctx.failed && ctx.failed.length ? '<br><span style="color:#b5271a">未导入/已跳过：' + esc(ctx.failed.join('；')) + '</span>' : '') +
      '</div>' +
      '<div class="maprow" style="margin-top:10px"><div class="h hit" style="flex-direction:column;align-items:flex-start">盘点截止日 <span style="color:#b5271a;font-weight:400;font-size:12px">（必填 · 写入水印标题与导出表）</span></div>' +
      '<div><input type="date" id="iCutoff" value="' + esc(ctx.cutoff || '') + '" style="min-height:42px"></div></div>' +
      (ctx.detectedDate ? '<div class="foot-note">已从表中识别到截止日：<b>' + fmtDateCN(ctx.detectedDate) + '</b>（不对可直接改上面的日期）</div>' : '<div class="foot-note" style="color:#b86400">未从表里识别到截止日，请在上面手动选择（不填不能导入）。</div>') +
      '</div>';
    // 类别页签：全部 / 固定资产 / 存货 / 在建工程（蓝色为当前选中，下面只显示该类别的盘点表）
    var kCount = { '固定资产': 0, '存货': 0, '在建工程': 0 };
    ctx.previews.forEach(function (p) { if (kCount[p.kind] !== undefined) kCount[p.kind]++; });
    if (ctx.kindView && !kCount[ctx.kindView]) ctx.kindView = '';
    html += '<div class="chips" id="iKindTabs" style="margin:10px 0 4px">' +
      '<button type="button" class="chip' + (!ctx.kindView ? ' on' : '') + '" data-jumpkind="">全部（' + ctx.previews.length + '）</button>' +
      KINDS.map(function (k) {
        return '<button type="button" class="chip' + (ctx.kindView === k ? ' on' : '') + '" data-jumpkind="' + k + '"' + (kCount[k] ? '' : ' disabled style="opacity:.42"') + '>' + k + '（' + kCount[k] + '）</button>';
      }).join('') + '</div>' +
      '<div class="foot-note" style="margin-bottom:8px">切换上面的类别，只显示对应盘点表的字段映射；每张表内也可点蓝底类别标签改类别。</div>';
    var shown = 0;
    ctx.previews.forEach(function (pv, pi) {
      if (ctx.kindView && pv.kind !== ctx.kindView) return;
      shown++;
      var hasBook = pv.cols.some(function (c) { return c.field === 'bookQty'; });
      html += '<div class="imp-card"><h4>工作表：' + esc(pv.sheet) + ' <span class="foot-note">（' + pv.dataRows.length + ' 行数据｜表头在第 ' + (pv.headerRow + 1) + ' 行）</span></h4>' +
        '<div class="foot-note" style="margin:-2px 0 8px">文件：' + esc(pv.fileName) + '</div>' +
        '<div class="maprow" style="margin-bottom:8px"><div class="h hit">公司名称 <span style="color:#b5271a;font-weight:400;font-size:12px">&nbsp;必填</span></div><div><input type="text" data-co="' + pi + '" value="' + esc(pv.defCompany || '') + '" placeholder="填写公司全称" autocomplete="off"></div></div>' +
        '<div class="foot-note" style="margin:-2px 0 8px">表中有「公司名称」列但某行为空时，用这里填的公司名补上；没有公司列时整表都用它；导出时写回 Excel 的「公司名称」列。</div>' +
        '<div class="maprow" style="margin-bottom:8px"><div class="h hit">数据类别</div><div class="chips" style="margin-top:0">' +
        KINDS.map(function (k) { return '<button type="button" class="tchip' + (k === pv.kind ? ' on' : '') + '" data-setkind="' + pi + '" data-v="' + k + '">' + k + '</button>'; }).join('') + '</div></div>' +
        (hasBook ? '' : '<div class="maprow" style="margin-bottom:8px"><div class="h hit">默认账面数量（表里没有数量列）</div><div><select data-dq="' + pi + '"><option value="">留空（不填账面数量）</option><option value="1"' + (pv.defaultQty === '1' ? ' selected' : '') + '>1（表里每行代表一台/一件）</option></select></div></div>') +
        '<div class="maplist">';
      pv.cols.forEach(function (c, ci) {
        var sample = '';
        for (var r = 0; r < pv.dataRows.length; r++) {
          var v = pv.dataRows[r][c.idx];
          if (v !== undefined && String(v).trim() !== '') { sample = String(v).trim(); break; }
        }
        html += '<div class="maprow"><div class="h ' + (c.field && c.field !== '__drop__' ? 'hit' : '') + '">' + (esc(c.header) || '<i>（无标题列 ' + P.colName(c.idx) + '）</i>') +
          (sample ? '<span class="foot-note" style="margin-left:6px;font-weight:400">例：' + esc(sample.slice(0, 14)) + '</span>' : '') + '</div>' +
          '<select data-map="' + pi + '-' + ci + '">' + fieldOpts(c.field) + '</select></div>';
      });
      html += '</div></div>';
    });
    if (!shown) html += '<div class="imp-card"><div class="foot-note" style="color:#b5271a">当前类别下没有盘点表，请点上面的「全部」查看。</div></div>';
    html += '<div class="imp-card"><h4>重复记录处理</h4><div class="radio-row">' +
      '<label><input type="radio" name="ov" value="0" checked> 保留已有记录（跳过重复）</label>' +
      '<label><input type="radio" name="ov" value="1"> 覆盖账面信息（保留已拍照片与实盘结果）</label></div>' +
      '<div class="foot-note">重复判定：类别+公司名称+编号+名称+型号+存放地点 完全一致。</div></div>' +
      '<button class="hbtn" id="iConfirm" style="width:100%;min-height:50px;font-size:16px;font-weight:700;background:#17427a;border-color:#17427a">确认导入</button>' +
      '<div style="height:30px"></div>';
    el('iBody').innerHTML = html;
    el('importView').classList.remove('hidden');
  }

  function bindImportEvents() {
    el('iBody').addEventListener('input', function (e) {
      var t = e.target, ctx = S.importCtx; if (!ctx) return;
      if (t.id === 'iCutoff') ctx.cutoff = t.value || '';
      else if (t.dataset && t.dataset.co !== undefined) ctx.previews[+t.dataset.co].defCompany = t.value.trim();
    });
    el('iBody').addEventListener('change', function (e) {
      var t = e.target, ctx = S.importCtx; if (!ctx) return;
      if (t.dataset.map) {
        var a = t.dataset.map.split('-'), pv = ctx.previews[+a[0]];
        pv.cols[+a[1]].field = t.value;
        var row = t.parentNode.parentNode;
        row.querySelector('.h').classList.toggle('hit', !!t.value);
      } else if (t.dataset.kind) {
        ctx.previews[+t.dataset.kind].kind = t.value;
      } else if (t.dataset.dq) {
        ctx.previews[+t.dataset.dq].defaultQty = t.value;
      } else if (t.name === 'ov') {
        ctx.overwrite = t.value === '1' && t.checked;
      }
    });
    el('iBody').addEventListener('click', function (e) {
      if (e.target.id === 'iConfirm' || e.target.id === 'iConfirm2') { doConfirmImport(); return; }
      var ctx = S.importCtx; if (!ctx) return;
      var j = e.target.closest('[data-jumpkind]');
      if (j) { ctx.kindView = j.dataset.jumpkind || ''; renderImport(); return; }
      var sk = e.target.closest('[data-setkind]');
      if (sk) { ctx.previews[+sk.dataset.setkind].kind = sk.dataset.v; ctx.kindView = sk.dataset.v; renderImport(); return; }
    });
  }

  async function doConfirmImport() {
    var ctx = S.importCtx; if (!ctx) return;
    var cutoff = String(ctx.cutoff || '').trim();
    if (!cutoff) { alert('请先填写「盘点截止日」（必填），再点确认导入。'); return; }
    for (var i = 0; i < ctx.previews.length; i++) {
      var pv0 = ctx.previews[i];
      if (!pv0.cols.some(function (c) { return c.field === 'name'; })) {
        alert('「' + pv0.fileName + '」的工作表「' + pv0.sheet + '」没有指定“资产/存货名称”列，请在下拉框中手动选择。'); return;
      }
      if (!String(pv0.defCompany || '').trim()) {
        alert('请先填写工作表「' + pv0.sheet + '」的「公司名称」（必填）。'); return;
      }
    }
    setBusy('正在导入…');
    var added = 0, updated = 0, skipped = 0, noName = 0, nameByCode = 0, impKinds = {};
    try {
      var ordMax = S.items.reduce(function (m, x) { return Math.max(m, x.ord || 0); }, 0);
      var isTotal = /^(grand\s*total|total|合\s*计|总\s*计|小\s*计)$/i;
      var isSign = function (x) { return /盘点人|监盘人|^日期[:：]?$/.test(String(x == null ? '' : x)); };
      for (var pi = 0; pi < ctx.previews.length; pi++) {
        var pv = ctx.previews[pi], colOf = {};
        var serialCol = pv.cols.find(function (c) { return /^(序号|行号|序列号|序次)$/.test(String(c.header || '').replace(/\s/g, '')); });
        pv.cols.forEach(function (c) { if (c.field && c.field !== '__drop__' && colOf[c.field] === undefined) colOf[c.field] = c.idx; });
        // 未匹配核心字段的列：全部原样保留为附加列（同名自动加序号）
        var usedH = {}, extraCols = [];
        pv.cols.forEach(function (c) {
          if (c.field === '__drop__' || (c.field && c.field !== '')) return;
          var base = (c.header || ('列' + P.colName(c.idx))).trim(), h = base, k2 = 2;
          while (usedH[h]) { h = base + '(' + (k2++) + ')'; }
          usedH[h] = 1;
          extraCols.push({ idx: c.idx, header: h });
        });
        pv.extraCols = extraCols;
        var defComp = String(pv.defCompany || '').trim();
        for (var r = 0; r < pv.dataRows.length; r++) {
          var row = pv.dataRows[r];
          var get = function (k) { var ci = colOf[k]; if (ci === undefined) return ''; var v = row[ci]; return v == null ? '' : String(v).trim(); };
          var name = get('name'), codeV = get('code');
          if (name && isTotal.test(String(name).trim())) { noName++; continue; }
          if (!name) {
            if (!codeV) { noName++; continue; }
            if (isTotal.test(codeV.trim())) { noName++; continue; }
            if (row.some(isSign)) { noName++; continue; }
            name = codeV; nameByCode++;
          }
          var rawKindV = get('kind');
          var kind = kindFromText(rawKindV) || pv.kind || '固定资产';
          if (kind) impKinds[kind] = 1;
          var cf = {};
          for (var ck in colOf) {
            if (ck.indexOf('cf.') !== 0) continue;
            var sk = ck.slice(3);
            if (sk === 'ignore') continue;
            var rawv = row[colOf[ck]]; rawv = rawv == null ? '' : String(rawv).trim();
            if (rawv === '') continue;
            if (CF_NUM[sk]) { var nn = toNum(rawv); if (nn !== null) cf[sk] = nn; }
            else cf[sk] = rawv;
          }
          if (kind === '存货' && rawKindV && !cf.category) cf.category = rawKindV;
          var extra = [];
          for (var ei = 0; ei < extraCols.length; ei++) {
            var ec = extraCols[ei], ev = row[ec.idx];
            ev = ev == null ? '' : String(ev).trim();
            if (ev !== '') extra.push([ec.header, ev]);
          }
          var it = {
            kind: kind, company: get('company') || defComp, code: codeV, name: name, model: get('model'), location: get('location'),
            bookQty: toNum(get('bookQty')), unit: get('unit'), done: get('done') === '' ? null : toNum(get('done')),
            note: get('note'), extra: extra, cutoff: cutoff, cf: cf, sourceSerial: serialCol && serialCol.field !== '__drop__' ? String(row[serialCol.idx] == null ? '' : row[serialCol.idx]).trim() : ''
          };
          if (it.bookQty === null && pv.defaultQty) it.bookQty = Number(pv.defaultQty);
          var rawStatus = get('status'); var id = itemId(it);
          var exist = S.byId[id];
          if (exist && !ctx.overwrite) {
            if (it.sourceSerial && exist.sourceSerial !== it.sourceSerial) {
              exist.sourceSerial = it.sourceSerial;
              await dbPut('items', exist);
            }
            skipped++; continue;
          }
          if (exist) {
            exist.kind = it.kind; exist.company = it.company; exist.code = it.code; exist.name = it.name; exist.model = it.model;
            if (it.sourceSerial) exist.sourceSerial = it.sourceSerial;
            exist.location = it.location; exist.bookQty = it.bookQty; exist.unit = it.unit; exist.extra = it.extra; exist.cutoff = it.cutoff; exist.cf = it.cf;
            if (it.done !== null && exist.done === null) { exist.done = it.done; exist.status = computeStatus(exist); }
            exist.updatedAt = Date.now();
            await dbPut('items', exist); updated++;
          } else {
            it.id = id; it.ord = ++ordMax; it.photos = []; it.pseq = 0; it.importedAt = Date.now(); it.updatedAt = Date.now();
            if (it.done === null) it.status = validStatus(rawStatus) ? rawStatus : '未盘';
            else it.status = validStatus(rawStatus) && rawStatus !== '未盘' ? rawStatus : computeStatus(it);
            S.items.push(it); S.byId[id] = it;
            await dbPut('items', it); added++;
            if (added % 60 === 0) { el('busyTxt').textContent = '正在导入… 已写入 ' + added + ' 条'; await sleep(0); }
          }
        }
      }
      if (navigator.storage && navigator.storage.persist) { try { navigator.storage.persist(); } catch (e) { } }
      S.settings.baseDate = cutoff;
      await saveSettings();
      var impKindList = Object.keys(impKinds);
      var wantKind = '';
      if (impKindList.length === 1) wantKind = impKindList[0];
      else if (ctx.kindView && impKinds[ctx.kindView]) wantKind = ctx.kindView; // 导入预览里明确停在哪一类，就同步到那一类
      S.importCtx = null;
      el('importView').classList.add('hidden');
      await loadAll();
      // 导入后：首页类别自动从「全部」切到实际导入的类别（对应页签变蓝）；多类别且未指定则停在全部
      setKindFilter(wantKind);
      renderList();
      toast('导入完成：新增 ' + added + ' 条，更新 ' + updated + ' 条，跳过重复 ' + skipped + ' 条' + (nameByCode ? '，' + nameByCode + ' 行无名称已用编号代替' : '') + (noName ? '，空行/合计行 ' + noName + ' 行' : '') + '；截止日 ' + fmtDateCN(cutoff) + '（水印标题：' + watermarkTitle() + '）', 5600);
    } catch (e) {
      alert('导入出错：' + (e && e.message || e));
    }
    setBusy('');
  }

  /* ================= 导出 / 备份 / 恢复 ================= */
  function companyList() {
    var m = {}, order = [];
    S.items.forEach(function (it) {
      var c = it.company || '';
      if (!m[c]) { m[c] = { company: c, items: 0, photos: 0, done: 0 }; order.push(c); }
      m[c].items++; m[c].photos += (it.photos || []).length;
      if (it.status !== '未盘') m[c].done++;
    });
    order.sort(function (a, b) { return a.localeCompare(b, 'zh'); });
    return order.map(function (c) { return m[c]; });
  }
  function openExport() {
    if (!S.items.length) { toast('暂无数据可导出'); return; }
    var list = companyList();
    if (list.length === 1) { exportCompany(list[0].company); return; }
    renderExportView(list);
  }
  function renderExportView(list) {
    list = list || companyList();
    var html = '<div class="imp-card"><div class="foot-note">每个公司<b>单独生成一个压缩包</b>并单独下载：包名与解压后的文件夹名都以<b>公司名称</b>命名，内含该公司全部照片（自动命名）、按资产类别生成的 Excel 盘点结果表、<code>照片清单.csv</code> 与 <code>备份/</code>。各公司数据互不影响。</div>' +
      '<button class="act" id="eAll" style="margin-top:8px">全部公司逐个下载（共 ' + list.length + ' 个包）</button></div>';
    list.forEach(function (g) {
      var nm = safeName(g.company) || '未填公司';
      html += '<div class="exp-item"><div class="info"><div class="nm">' + esc(nm) + '</div><div class="sub">' + g.items + ' 条记录 · 已盘 ' + g.done + ' · 照片 ' + g.photos + ' 张</div></div>' +
        '<button class="go" data-exp="' + esc(g.company) + '">导出盘点照片</button></div>';
    });
    html += '<div class="foot-note" style="padding:6px 4px 0">提示：文件保存在手机「下载/现场盘点助手」中。</div>';
    el('eBody').innerHTML = html;
    el('exportView').classList.remove('hidden');
  }
  function kindLabel(kind) {
    var k = String(kind || '').trim();
    if (!k || k === '其他') return '资产盘点';
    return /盘点$/.test(k) ? k : k + '盘点';
  }
  function roundN(v, n) { var p2 = Math.pow(10, n); return Math.round(v * p2) / p2; }
  function xv(x, k) { var v = (x.cf || {})[k]; return (v === undefined || v === null) ? '' : v; }
  function exVals(x, heads) { var m = {}; (x.extra || []).forEach(function (kv) { m[kv[0]] = kv[1]; }); return heads.map(function (h) { return m[h] === undefined ? '' : m[h]; }); }
  function exportTableFA(g2, compDir, cutoff) {
    var headers = ['序号', '公司名称', '截止日期', '资产编号/存货编码', '资产名称/存货名称', '规格型号', '存放地点/部门', '账面数量', '单位', '实盘数量', '差异(实盘-账面)', '盘点状态', '照片数', '备注', '最后更新'].concat(g2.extraHeads);
    var rows = [headers];
    g2.items.forEach(function (x, ii) {
      var hasD = x.done !== null && x.done !== undefined && x.done !== '', hasB = x.bookQty !== null && x.bookQty !== undefined && x.bookQty !== '';
      rows.push([ii + 1, x.company || compDir, x.cutoff || cutoff || '', x.code || '', x.name || '', x.model || '', x.location || '',
        numOrBlank(x.bookQty), x.unit || '', numOrBlank(x.done), (hasD && hasB) ? roundN(Number(x.done) - Number(x.bookQty), 6) : '',
        x.status || '未盘', (x.photos || []).length, x.note || '', x.updatedAt ? fmtDateTime(x.updatedAt) : ''].concat(exVals(x, g2.extraHeads)));
    });
    return rows;
  }
  function exportTableINV(g2, compDir, cutoff) {
    var headers = ['序号', '公司名称', '截止日期', '主体', '存货类别', '物料编号', '物料名称', '规格型号', '仓库', '库位/货位', '账面数量', '单位', '账面金额', '单价(自动)', '盘点数量', '差异数量', '差异金额(约)', '批次/批号', '有效期', '货权', '质量状态', '标签核对', '异常标记', '盘点方式', '测量方法', '实盘件数(箱/托)', '每件含量', '实盘长度(m)', '实盘重量(kg)', '实盘体积(m³)', '毛重(kg)', '皮重(kg)', '盘点状态', '照片数', '原因/备注', '盘点人', '监盘人', '最后更新'].concat(g2.extraHeads);
    var rows = [headers], aud = (S.settings.auditor || '').trim(), sup = (S.settings.supervisor || '').trim();
    g2.items.forEach(function (x, ii) {
      var hasD = x.done !== null && x.done !== undefined && x.done !== '', hasB = x.bookQty !== null && x.bookQty !== undefined && x.bookQty !== '';
      var d = (hasD && hasB) ? roundN(Number(x.done) - Number(x.bookQty), 6) : '';
      var amt = xv(x, 'amount');
      var price = (amt !== '' && hasB && Number(x.bookQty) !== 0) ? roundN(Number(amt) / Number(x.bookQty), 4) : '';
      var damt = (price !== '' && d !== '') ? roundN(d * price, 2) : '';
      rows.push([ii + 1, x.company || compDir, x.cutoff || cutoff || '', xv(x, 'entity'), xv(x, 'category'), x.code || '', x.name || '', x.model || '', x.location || '', xv(x, 'bin'),
        numOrBlank(x.bookQty), x.unit || '', amt, price, numOrBlank(x.done), d, damt,
        xv(x, 'batch'), xv(x, 'expiry'), xv(x, 'custody'), xv(x, 'quality'), xv(x, 'labelOk'), xv(x, 'flags'), xv(x, 'mode'), xv(x, 'measure'),
        xv(x, 'packQty'), xv(x, 'perPack'), xv(x, 'auxLen'), xv(x, 'auxWeight'), xv(x, 'auxVol'), xv(x, 'grossW'), xv(x, 'tareW'),
        x.status || '未盘', (x.photos || []).length, x.note || '', aud, sup, x.updatedAt ? fmtDateTime(x.updatedAt) : ''].concat(exVals(x, g2.extraHeads)));
    });
    return rows;
  }
  function exportTableCIP(g2, compDir, cutoff) {
    var headers = ['序号', '公司名称', '截止日期', '工程编号', '在建工程名称', '建设地点', '建设期开始', '账面数量', '期初金额（含本期新增）', '期末金额', '实际数量', '盈亏（＋/－）', '工程状态', '形象进度%', '综合完工度%', '分部-基础%', '分部-主体%', '分部-设备安装%', '分部-调试收尾%', '是否达到预定可使用状态', '是否长时间停工', '停工天数（天）', '停工原因分析', '投入使用时点', '是否试运行/试生产', '已见资料', '访谈对象', '访谈要点', '实地察看记录索引号', '盘点状态', '照片数', '备注/差异说明', '盘点人', '监盘人', '最后更新'].concat(g2.extraHeads);
    var rows = [headers], aud = (S.settings.auditor || '').trim(), sup = (S.settings.supervisor || '').trim();
    g2.items.forEach(function (x, ii) {
      var hasD = x.done !== null && x.done !== undefined && x.done !== '', hasB = x.bookQty !== null && x.bookQty !== undefined && x.bookQty !== '';
      var d = (hasD && hasB) ? roundN(Number(x.done) - Number(x.bookQty), 6) : '';
      var cipLoc = (g2.geoAddr && g2.geoAddr[x.id]) || x.location || '';
      rows.push([ii + 1, x.company || compDir, x.cutoff || cutoff || '', x.code || '', x.name || '', cipLoc, xv(x, 'beginDate'), numOrBlank(x.bookQty),
        xv(x, 'beginAmt'), xv(x, 'endAmt'), numOrBlank(x.done), d, xv(x, 'state'), xv(x, 'prog'), xv(x, 'comp'), xv(x, 'pBase'), xv(x, 'pMain'), xv(x, 'pInstall'), xv(x, 'pDebug'),
        xv(x, 'reached'), xv(x, 'longStop'), xv(x, 'stopDays'), xv(x, 'stopReason'), xv(x, 'useDate'), xv(x, 'runTest'), xv(x, 'docs'), xv(x, 'interviewee'), xv(x, 'interview'), xv(x, 'visitRef'),
        x.status || '未盘', (x.photos || []).length, x.note || '', aud, sup, x.updatedAt ? fmtDateTime(x.updatedAt) : ''].concat(exVals(x, g2.extraHeads)));
    });
    return rows;
  }
  async function exportCompany(company) {
    var compDir = safeName(company) || '未填公司';
    var its = S.items.filter(function (it) { return (it.company || '') === company; });
    if (!its.length) { toast('该公司没有记录'); return; }
    setBusy('正在打包「' + compDir + '」…');
    try {
      var entries = [], photoMetas = [];
      var prows = [['公司名称', '类别', '编号/编码', '名称', '规格型号', '存放地点', '照片文件名', '拍摄时间', '经度', '纬度', '定位精度(m)', '地址', '是否有定位', '水印', '水印标题', '地图链接(高德)', '地图链接(百度)', '地图链接(Google)']];
      var groups = {}, count = 0, geoAddrOf = {};
      for (var i = 0; i < its.length; i++) {
        var it = its[i];
        var gk = it.kind || '其他';
        if (!groups[gk]) groups[gk] = { items: [], extraHeads: [], seen: {} };
        var g = groups[gk];
        g.items.push(it);
        (it.extra || []).forEach(function (kv) { if (!g.seen[kv[0]]) { g.seen[kv[0]] = 1; g.extraHeads.push(kv[0]); } });
        var phs = it.photos || [];
        for (var j = 0; j < phs.length; j++) {
          var ph = await dbGet('photos', phs[j]);
          if (!ph || !ph.blob) continue;
          if (it.kind === '在建工程' && ph.addr) geoAddrOf[it.id] = ph.addr;
          var p = compDir + '/' + ph.fileName;
          entries.push({ name: p, data: ph.blob });
          var geo = (ph.lat !== null && ph.lat !== undefined);
          var links = geo ? mapLinks(ph.lat, ph.lng, (it.name || '盘点位置') + (it.code ? ' ' + it.code : '')) : null;
          photoMetas.push({
            id: ph.id, itemId: ph.itemId, fileName: ph.fileName, ts: ph.ts,
            lat: geo ? ph.lat : null, lng: geo ? ph.lng : null, acc: geo ? ph.acc : null, addr: ph.addr || '',
            size: ph.size, watermarked: !!ph.watermarked, wmTitle: ph.wmTitle || '', path: p, company: company
          });
          prows.push([it.company || '', it.kind || '', it.code || '', it.name || '', it.model || '', it.location || '', ph.fileName,
            fmtDateTime(ph.ts), geo ? ph.lat : '', geo ? ph.lng : '', geo && ph.acc !== null && ph.acc !== undefined ? ph.acc : '',
            ph.addr || '', geo ? '是' : '否', ph.watermarked ? '是' : '否', ph.wmTitle || '', links ? links.amap : '', links ? links.baidu : '', links ? links.google : '']);
          count++;
          if (count % 25 === 0) { el('busyTxt').textContent = '「' + compDir + '」已处理 ' + count + ' 张照片'; await sleep(0); }
        }
      }
      // 按类别各生成一份盘点表：标题 = 公司名称 + 类别 + 盘点（如“XX有限公司固定资产盘点”）
      var kindOrder = ['固定资产', '存货', '在建工程'];
      var kinds = Object.keys(groups).sort(function (a, b) {
        var ia = kindOrder.indexOf(a), ib = kindOrder.indexOf(b);
        if (ia < 0) ia = 99; if (ib < 0) ib = 99;
        return ia - ib || a.localeCompare(b, 'zh');
      });
      var tableNames = [];
      var aud0 = (S.settings.auditor || '').trim(), sup0 = (S.settings.supervisor || '').trim();
      for (var ki = 0; ki < kinds.length; ki++) {
        var kind = kinds[ki], g2 = groups[kind];
        var title = compDir + kindLabel(kind);
        var cutoff = '';
        for (var c0 = 0; c0 < g2.items.length; c0++) { if (g2.items[c0].cutoff) { cutoff = g2.items[c0].cutoff; break; } }
        if (kind === '在建工程') g2.geoAddr = geoAddrOf;
        var srows = kind === '存货' ? exportTableINV(g2, compDir, cutoff) : (kind === '在建工程' ? exportTableCIP(g2, compDir, cutoff) : exportTableFA(g2, compDir, cutoff));
        var info = '盘点截止日：' + (fmtDateCN(cutoff || S.settings.baseDate || '') || '—') + '        公司名称：' + compDir + '        类别：' + kind + '        盘点人：' + (aud0 || '—') + '        监盘人：' + (sup0 || '—');
        var xlsx = await P.buildXlsx([{ name: title, title: title, info: info, rows: srows, freezeRows: 3 }]);
        entries.push({ name: compDir + '/' + safeName(title) + '.xlsx', data: xlsx });
        tableNames.push(safeName(title) + '.xlsx');
      }
      entries.push({ name: compDir + '/照片清单.csv', data: P.enc(P.buildCsv(prows)) });
      entries.push({ name: compDir + '/备份/items.json', data: P.enc(JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), company: company, settings: Object.assign({}, S.settings, { geoKey: '', overseaKey: '' }), items: its })) });
      entries.push({ name: compDir + '/备份/photos.json', data: P.enc(JSON.stringify(photoMetas)) });
      el('busyTxt').textContent = '正在压缩打包…';
      await sleep(30);
      var zip = await P.makeZip(entries);
      await saveAndroidFile(zip, compDir + '_盘点导出_' + fmtTs(Date.now()) + '.zip');
      toast('已保存至 下载/现场盘点助手：「' + compDir + '」导出包（' + its.length + ' 条、' + count + ' 张照片；' + tableNames.join('、') + '）', 4400);
    } catch (e) { alert('导出「' + compDir + '」失败：' + (e && e.message || e)); }
    setBusy('');
  }
  async function exportAllCompanies() {
    var list = companyList();
    for (var i = 0; i < list.length; i++) {
      await exportCompany(list[i].company);
      await sleep(700);
    }
  }

  async function restoreFromZip(file) {
    if (!file) return;
    setBusy('正在读取备份…');
    try {
      var z = await P.unzip(new Uint8Array(await file.arrayBuffer()));
      var names = z.names();
      var itemsPath = z.has('备份/items.json') ? '备份/items.json' : (names.filter(function (n) { return /(^|\/)备份\/items\.json$/.test(n); })[0] || '');
      if (!itemsPath) throw new Error('这不是本应用导出的备份包（缺少 备份/items.json）');
      var bakDir = itemsPath.replace(/items\.json$/, '');
      var bak = JSON.parse(P.dec(await z.read(itemsPath)));
      var pjsonPath = bakDir + 'photos.json';
      var metas = z.has(pjsonPath) ? JSON.parse(P.dec(await z.read(pjsonPath))) : [];
      var items = bak.items || [];
      if (!items.length) throw new Error('备份包里没有记录');
      if (!confirm('将恢复 ' + items.length + ' 条记录、' + metas.length + ' 张照片；同编号记录以备份为准，是否继续？')) { setBusy(''); return; }
      var compOf = {};
      items.forEach(function (it) { compOf[it.id] = safeName(it.company) || '未填公司'; it.photos = it.photos || []; });
      el('busyTxt').textContent = '正在恢复记录…';
      for (var i = 0; i < items.length; i++) await dbPut('items', items[i]);
      if (bak.settings) {
        var bk = bak.settings;
        S.settings = Object.assign({}, SET_DEFAULT, bk, { geoKey: S.settings.geoKey, geoProvider: S.settings.geoProvider, overseaProvider: S.settings.overseaProvider, overseaKey: S.settings.overseaKey });
        await saveSettings();
      }
      var okPh = 0, missPh = 0;
      for (var j = 0; j < metas.length; j++) {
        var m = metas[j];
        var path = '';
        if (m.path && z.has(m.path)) path = m.path;
        if (!path) {
          var p2 = '盘点照片/' + (compOf[m.itemId] || '未填公司') + '/' + m.fileName;
          if (z.has(p2)) path = p2;
        }
        if (!path && m.fileName) {
          path = names.filter(function (n) { return n.length > m.fileName.length && n.slice(-m.fileName.length - 1) === '/' + m.fileName; })[0] || '';
        }
        if (!path) { missPh++; continue; }
        var bytes = await z.read(path);
        var blob = new Blob([bytes], { type: 'image/jpeg' });
        var mrec = {
          id: m.id, itemId: m.itemId, fileName: m.fileName, ts: m.ts,
          lat: m.lat === undefined ? null : m.lat, lng: m.lng === undefined ? null : m.lng, acc: m.acc === undefined ? null : m.acc,
          addr: m.addr || '', size: m.size || blob.size, watermarked: !!m.watermarked, wmTitle: m.wmTitle || ''
        };
        await dbPut('pmeta', mrec);
        await dbPut('photos', Object.assign({}, mrec, { blob: blob }));
        okPh++;
        if (okPh % 20 === 0) { el('busyTxt').textContent = '正在恢复照片… ' + okPh + ' / ' + metas.length; await sleep(0); }
      }
      await loadAll(); renderList(); el('helpView').classList.add('hidden');
      toast('恢复完成：记录 ' + items.length + ' 条，照片 ' + okPh + ' 张' + (missPh ? '（缺 ' + missPh + ' 张）' : ''), 3600);
    } catch (e) { alert('恢复失败：' + (e && e.message || e)); }
    setBusy('');
  }

  async function clearAllData() {
    if (!confirm('确定清空全部盘点数据（记录 + 照片）？此操作不可恢复，建议先导出备份。')) return;
    if (!confirm('再次确认：所有未导出的现场照片与实盘结果都会丢失，继续清空？')) return;
    await dbClear('items'); await dbClear('photos'); await dbClear('pmeta');
    S.photoCache = {}; revokeThumbs();
    await loadAll(); renderList(); el('helpView').classList.add('hidden');
    toast('已清空全部数据');
  }

  /* ================= 说明页 ================= */
  async function openHelp() {
    var usage = '';
    try {
      if (navigator.storage && navigator.storage.estimate) {
        var est = await navigator.storage.estimate();
        usage = '已用约 ' + (est.usage / 1048576).toFixed(1) + ' MB，可用配额约 ' + (est.quota / 1048576).toFixed(0) + ' MB';
      }
    } catch (e) { }
    var pc = 0; S.items.forEach(function (i) { pc += (i.photos || []).length; });
    var pmeta = [];
    try { pmeta = await dbGetAll('pmeta'); } catch (e) { }
    var geoN = 0, pendN = 0, wmN = 0;
    pmeta.forEach(function (p) {
      var hasLat = p.lat !== null && p.lat !== undefined;
      if (hasLat) { geoN++; if (!p.addr) pendN++; }
      if (p.watermarked) wmN++;
    });
    var st = S.settings;
    var locLine = S.lastLoc
      ? '当前定位：' + S.lastLoc.lat.toFixed(6) + ', ' + S.lastLoc.lng.toFixed(6) + ' ±' + Math.round(S.lastLoc.acc) + 'm' + (S.lastLoc.addr ? '　' + esc(S.lastLoc.addr) : '（地址待解析）')
      : '当前未取得定位';
    el('hBody').innerHTML =
      '<div class="help-card"><h4>① 导入盘点表（可一次选多个文件，不限表格格式）</h4>点首页「导入盘点表」可<b>同时选中多个 .xlsx / .csv</b>（固定资产+存货分文件、多个公司都可以）。<b>表里有什么列就收什么列</b>：能对上的列（名称、编号、规格型号、部门/地点、数量、单位、实盘数量、盘点状态、备注；中英文表头如 <code>Name / Fixed asset number / Department / Asset group</code> 均可）自动对上，<b>对不上的列默认原样保留为「附加列」</b>（详情页可看、导出 Excel 里原样带出）；不要的列选「不导入」。<br>' +
      '<b>导入时按类别查看</b>：同时导入固定资产/存货/在建工程多张表时，导入预览顶部有「全部 / 固定资产 / 存货 / 在建工程」页签，点哪一个哪一个变蓝、只显示对应盘点表的字段映射；每张表的「数据类别」也是蓝色标签，点一下就能改。导入完成回到首页，若本批只有一种类别，类别会自动从「全部」切到该类别。<br>' +
      '<b>按类别自动换现场表单</b>：<b>存货</b>（实盘数量、件数×每件含量、长度/重量/体积、毛重/皮重、测量方法、全盘抽盘、质量状态、货权、标签核对、异常标记）；<b>在建工程</b>（工程状态、形象进度%、综合完工度%及分部进度、是否达到预定可使用状态、建设地点（自动取定位地址）、是否长时间停工、停工天数（天）及原因、试运行时点、访谈与已见资料、照片索引号自动记录）；<b>固定资产</b>保持实盘数量/状态/备注。<br>' +
      '<b>公司名称（每个表）与盘点截止日（每批）为必填</b>：App 会先从表标题/文件名里自动认（如「南京中星电子有限公司」「截止到2026年6月30日」）并预填；认不出或不对时，<b>必须手动填写/选择后才能点「确认导入」</b>，绝不留空。填好的公司名称、截止日期会<b>写回导出的 Excel</b>（「公司名称」「截止日期」列）。<br>' +
      '<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:10px"><a href="./template.xlsx" download="固定资产盘点表模板.xlsx" style="color:#2a6db5;font-weight:600">固定资产模板.xlsx</a>' +
      '<a href="./template-inv.xlsx" download="存货盘点表模板.xlsx" style="color:#2a6db5;font-weight:600">存货盘点表模板.xlsx</a>' +
      '<a href="./template-cip.xlsx" download="在建工程盘点表模板.xlsx" style="color:#2a6db5;font-weight:600">在建工程盘点表模板.xlsx</a></div></div>' +

      '<div class="help-card"><h4>② 现场盘点：拍照自动加水印（不显示经纬度）</h4>点任意条目进入详情：<b>拍照</b>（后置相机，可连拍多张，序号递增）或<b>从相册</b>选已有照片。照片压缩到长边 1600px 后，把下列信息烧录在照片底部（白字半透明黑底），再存到本机：<br>' +
      '<code>报表截止日：×年×月×日</code><br><code>公司名称　资产/存货名称（规格型号）</code><br><code>编号 · 地点</code><br><code>实盘时间（拍照当天时间）· 盘点人</code><br><code>位置地址（联网解析后；未解析时显示“地址待解析”）</code><br>水印与界面均<b>不显示经纬度</b>；水印直接写入 JPEG，删除即与原图一并删除。拍摄时未联网则水印只写“地址待解析”，地址仍会在联网后补入导出表。</div>' +

      '<div class="help-card"><h4>③ 照片命名规则</h4><code>公司名称_资产/存货名称（规格型号）_序号_日期-时间.jpg</code><br>例：<code>中星微_贴片机（ASM-AD838）_1_20261223-154012.jpg</code>；文件名中 <code>\\ / : * ? " &lt; &gt; |</code> 会替换为 <code>-</code>。</div>' +

      '<div class="help-card"><h4>④ 实盘结果与地图</h4>详情页填「实盘数量」自动判定 账实相符 / 盘亏 / 盘盈 / 已盘，可手改「待查」并写备注。有定位的照片，缩略图左上角有<b>定位</b>按钮：点它可选高德或百度地图查看拍摄点。界面与水印只显示地址；导出的「照片清单」为便于核对仍保留经度、纬度、精度列及高德/百度地图链接。</div>' +

      '<div class="help-card"><h4>⑤ 盘点日期与水印设置</h4>' +
      '<div class="form-grid">' +
      '<div class="fld full"><label>盘点日期 / 报表截止日（水印黄色标题取它，如 2026-06-30 → “报表截止日：2026年6月30日盘点”）</label><input type="date" id="sBaseDate" value="' + esc(st.baseDate || '') + '"></div>' +
      '<div class="fld full"><label>水印前缀文字（默认“报表截止日：”，想改成“盘点截止日：”直接改这里）</label><input type="text" id="sWmPrefix" value="' + esc(st.wmPrefix === undefined || st.wmPrefix === null ? '报表截止日：' : st.wmPrefix) + '" placeholder="报表截止日："></div>' +
      '<div class="fld full"><label>水印标题（<b style="color:#b5271a">通常请留空</b>：留空=自动「前缀+盘点日期」（如 报表截止日：2026年6月30日）；填了就完全按你填的显示、不再加前缀）</label><input type="text" id="sWmTitle" value="' + esc(st.wmTitle || '') + '" placeholder="' + esc(watermarkTitle()) + '"></div>' +
      '<div class="fld"><label>盘点人（水印显示，可留空）</label><input type="text" id="sAuditor" value="' + esc(st.auditor || '') + '" placeholder="如：张三"></div>' +
      '<div class="fld"><label>监盘人（导出盘点表签字栏用）</label><input type="text" id="sSupervisor" value="' + esc(st.supervisor || '') + '" placeholder="如：李四（可留空）"></div>' +
      '<div class="fld"><label>照片水印</label><select id="sWmOn"><option value="1"' + (st.watermark ? ' selected' : '') + '>开启（推荐）</option><option value="0"' + (!st.watermark ? ' selected' : '') + '>关闭</option></select></div>' +
      '</div><div class="foot-note" style="margin-top:6px">当前水印标题：<b>' + esc(watermarkTitle()) + '</b>；实盘时间始终取拍照当天手机时间。' + (st.wmTitle && String(st.wmTitle).trim() && !isDateOnlyTitle(st.wmTitle) ? '<br><span style="color:#b5271a">注意：你填了自定义“水印标题”，黄色行会按它原样显示、不再自动加“' + esc((st.wmPrefix || '报表截止日：')) + '”前缀。只想改日期请清空“水印标题”并改上面的“盘点日期”。</span>' : '<br>想改日期：改上面的“盘点日期”；想让黄色行带“报表截止日：”前缀：请保持“水印标题”框为空。') +
      (wmN !== pc ? '（历史照片中带水印 ' + wmN + ' / ' + pc + ' 张，设置只影响之后拍摄的照片）' : '') + '</div>' +
      '<button class="act" id="hSaveSet">保存水印设置</button></div>' +

      '<div class="help-card"><h4>⑥ 地图地址解析（经纬度 → 中文地址，可选）</h4>' +
      '<div class="foot-note">按定位坐标<b>自动切换</b>：在中国大陆/港澳台用下面的境内 Key（百度或腾讯）；到境外（如新加坡、伦敦、东京）<b>默认自动改用 OpenStreetMap（免 Key，无需装 App）</b>。不填境内 Key 也能用，只是境外以外的地址为空、水印只显示坐标。</div>' +
      '<div class="form-grid" style="margin-top:8px">' +
      '<div class="fld"><label>境内服务商（大陆/港澳台）</label><select id="sGeoProv"><option value="baidu"' + (st.geoProvider !== 'tencent' ? ' selected' : '') + '>百度地图</option><option value="tencent"' + (st.geoProvider === 'tencent' ? ' selected' : '') + '>腾讯位置服务</option></select></div>' +
      '<div class="fld"><label>境内 Web 服务 Key</label><input type="text" id="sGeoKey" value="' + esc(st.geoKey || '') + '" placeholder="粘贴 AK / Key" autocomplete="off" spellcheck="false"></div>' +
      '<div class="fld"><label>境外地址解析（自动切换）</label><select id="sOverseaProv"><option value="osm"' + ((st.overseaProvider || 'osm') !== 'off' ? ' selected' : '') + '>开启：OpenStreetMap（免 Key，默认）</option><option value="off"' + (st.overseaProvider === 'off' ? ' selected' : '') + '>关闭（境外只留坐标）</option></select></div>' +
      '</div>' +
      '<div class="foot-note" style="margin-top:4px">境外默认自动使用 OpenStreetMap（无需 Key、无需装 App）；到境外时直接可用。如遇网络无法访问 OSM，可在本页选「关闭」，境外只记录坐标。</div>' +
      '<div class="foot-note" id="geoPending" style="margin-top:6px">带定位照片 ' + geoN + ' 张，待补全地址 ' + pendN + ' 张' + (S.geoErr ? '　最近错误：' + esc(S.geoErr) : '') + '</div>' +
      '<div class="foot-note" style="margin-top:4px">' + locLine + '</div>' +
      '<button class="act" id="hSaveGeo">保存 Key 并补全地址</button>' +
      '<button class="act" id="hResolve" style="background:#4a6a8f">立即补全待解析地址（' + pendN + ' 张）</button>' +
      '<button class="act" id="hMapNow" style="background:#5b7c9e">在地图中查看当前位置</button></div>' +

      '<div class="help-card"><h4>批量导入资产照片</h4>在首页点「导入资产照片」，先选公司，再多选相册照片或选择照片文件夹。文件夹读取当前层的图片。选择「盘点表序号」或「盘点表资产名称」，核对预览后确认。<br>文件名去掉扩展名后与原表值匹配，例如 004.jpg 或 防水淋雨试验箱.jpg。同一资产有多张照片时，可用 004_1.jpg、004_2.jpg 或 防水淋雨试验箱 (1).jpg。序号的前导零按原表保留。同公司序号或名称重复时，该照片会跳过。<br>批量导入的照片保存为 JPEG，并关联到资产详情、照片清单和导出包。导入时保留画面已有水印，记录导入时间。现场拍照可使用定位及水印设置。</div>' +

      '<div class="help-card"><h4>搜索与公司管理</h4>在首页搜索框输入原盘点表的序号、名称、资产编号、型号或地点，可快速查找资产；序号完全匹配的资产排在前面，名称或编号等包含相同内容的记录也会显示。点资产卡片进入详情后可拍照。搜索结果同时受公司、类别和盘点状态筛选影响。<br>若旧记录未显示序号，可重新导入原表并选择“保留已有记录”，补充原表序号。<br>点公司选择框后，长按公司名称或点“删除”，确认后删除该公司本机记录和照片，建议先导出备份。</div>' +

      '<div class="help-card"><h4>⑦ 导出盘点照片（按公司下载）</h4>数据只在本机，必须导出才能进底稿。点首页「导出盘点照片」→ 选择公司<b>单独生成并下载</b>一个压缩包（也可「全部公司逐个下载」，文件保存在手机「下载/现场盘点助手」）。<br>包名：<code>公司名称_盘点导出_日期-时间.zip</code>；解压后是<b>以公司名称命名的文件夹</b>，内含：<br>' +
      '<code>公司名称/公司名称固定资产盘点.xlsx</code>（按类别各出一份：存货→<code>公司名称存货盘点.xlsx</code>、在建工程→<code>公司名称在建工程盘点.xlsx</code>；第 1 行大标题「公司名称+类别+盘点」，第 2 行盘点截止日/公司/类别/盘点人/监盘人，第 3 行列表头：存货带数量/金额/差异/批次/效期/质量/货权/实测长宽重/测量方法等 30+ 列；在建工程带期初/期末金额、状态、进度/完工度、分部进度、是否达可使用状态、停工原因、访谈与证据等；含全部附加列）<br><code>公司名称/照片.jpg…</code>（已烧录水印，文件名带公司+资产名）<br><code>公司名称/照片清单.csv</code><br><code>公司名称/备份/…</code>（供恢复用）<br>首页公司下拉框可随时<b>切换公司</b>查看与盘点；建议每完成一个公司就导出一次。</div>' +

      '<div class="help-card"><h4>⑧ 换手机 / 清缓存后恢复</h4>点下方「从导出包恢复」选之前的 zip。当前：<b>' + S.items.length + ' 条记录、' + pc + ' 张照片</b>' + (usage ? '；' + usage : '') + '。</div>' +

      '<div class="help-card"><h4>维护（当前版本：' + APP_VER + '）</h4>' +
      '<button class="act" id="hRestore">从导出包（zip）恢复数据</button>' +
      '<button class="act" id="hReload" style="background:#4a6a8f">重新加载当前版本</button>' +
      '<button class="danger" id="hClear" style="margin-top:8px">清空全部数据（记录 + 照片）</button>' +
      '<div class="foot-note" style="margin-top:8px">页面和模板已内置，可离线打开。定位需允许位置权限；离线时用 GPS 定位（室内可能较慢或失败，不影响拍照与记录）。</div></div>';
    el('helpView').classList.remove('hidden');
  }

  async function saveWmSettings() {
    var d = el('sBaseDate'), t = el('sWmTitle'), a = el('sAuditor'), w = el('sWmOn');
    if (!d) return;
    S.settings.baseDate = d.value || '';
    var typedTitle = (t.value || '').trim();
    var dateOnly = isDateOnlyTitle(typedTitle);
    S.settings.wmTitle = dateOnly ? '' : typedTitle;
    var pf = el('sWmPrefix'); if (pf) S.settings.wmPrefix = (pf.value || '').trim() || '报表截止日：';
    S.settings.auditor = (a.value || '').trim();
    var sv = el('sSupervisor'); if (sv) S.settings.supervisor = (sv.value || '').trim();
    S.settings.watermark = w.value !== '0';
    await saveSettings();
    toast('已保存：水印标题「' + watermarkTitle() + '」' + (dateOnly ? '（水印标题框里只填了日期，已忽略，改由“前缀+盘点日期”自动生成）' : ''), 4200);
    openHelp();
  }
  async function saveGeoSettings() {
    var p = el('sGeoProv'), k = el('sGeoKey'), op = el('sOverseaProv'), ok = el('sOverseaKey');
    S.settings.geoProvider = p.value === 'tencent' ? 'tencent' : 'baidu';
    S.settings.geoKey = (k.value || '').trim();
    if (op) S.settings.overseaProvider = op.value === 'off' ? 'off' : 'osm';
    S.settings.overseaDefault = 1;
    S.geoErr = '';
    await saveSettings();
    toast(canGeo() ? '地址服务已保存，开始补全地址…' : '已保存（未配置地址 Key / 境外服务为关闭）');
    if (canGeo()) {
      if (S.lastLoc && !S.lastLoc.addr) resolveCurAddr();
      fillPendingAddresses(true);
    } else openHelp();
  }
  function openNowMap() {
    if (!S.lastLoc) { toast('当前没有定位，请先点顶部「重定位」'); return; }
    var links = mapLinks(S.lastLoc.lat, S.lastLoc.lng, '当前位置');
    if (!isDomesticCoord(Number(S.lastLoc.lat), Number(S.lastLoc.lng))) { location.assign(links.google); return; }
    var useAmap = confirm('查看当前位置：\n点「确定」用高德地图，点「取消」用百度地图');
    location.assign(useAmap ? links.amap : links.baidu);
  }

  /* ================= 事件绑定 ================= */
  function bind() {
    bindBatchPhotos();
    el('btnReloc').addEventListener('click', locate);
    el('locPill').addEventListener('click', locate);

    el('btnImport').onclick = () => el('importSources').showModal();
    el('cancelSource').onclick = () => el('importSources').close();
    el('pickLocal').addEventListener('click', function () { el('importSources').close(); el('inFile').value = ''; el('inFile').click(); });
    el('inFile').addEventListener('change', function (e) { handleImportFiles(e.target.files); });
    el('btnExport').addEventListener('click', openExport);
    el('btnHelp').addEventListener('click', openHelp);
    el('hBack').addEventListener('click', function () { el('helpView').classList.add('hidden'); });
    el('eBack').addEventListener('click', function () { el('exportView').classList.add('hidden'); });
    el('eBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-exp]');
      if (b) { exportCompany(b.dataset.exp); return; }
      if (e.target.id === 'eAll') exportAllCompanies();
    });

    el('fCompany').addEventListener('click', function () { fillCompanies(); el('companyDialog').showModal(); });
    el('companyClose').addEventListener('click', function () { el('companyDialog').close(); });
    var companyPressTimer = null, companyLongPressed = false, pressX = 0, pressY = 0;
    var companyList = el('companyList');
    companyList.addEventListener('pointerdown', function (e) {
      var choice = e.target.closest('.company-choice');
      companyLongPressed = false;
      if (!choice || !choice.dataset.company || e.button !== 0) return;
      pressX = e.clientX; pressY = e.clientY;
      companyPressTimer = setTimeout(function () {
        companyLongPressed = true;
        deleteCompany(choice.dataset.company);
      }, 650);
    });
    companyList.addEventListener('pointermove', function (e) {
      if (Math.abs(e.clientX - pressX) > 10 || Math.abs(e.clientY - pressY) > 10) clearTimeout(companyPressTimer);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (type) {
      companyList.addEventListener(type, function () { clearTimeout(companyPressTimer); });
    });
    companyList.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    companyList.addEventListener('click', function (e) {
      var del = e.target.closest('[data-delete-company]');
      if (del) { deleteCompany(del.dataset.deleteCompany); return; }
      var choice = e.target.closest('.company-choice');
      if (!choice || companyLongPressed) { companyLongPressed = false; return; }
      S.filter.company = choice.dataset.company || '';
      fillCompanies(); renderList(); el('companyDialog').close();
    });
    el('fSort').addEventListener('change', function (e) { S.sort = e.target.value; renderList(); });
    el('fKw').addEventListener('input', function (e) { S.filter.kw = e.target.value; renderList(); });
    el('fKind').addEventListener('click', function (e) {
      var b = e.target.closest('.chip'); if (!b) return;
      setKindFilter(b.dataset.k); renderList();
    });
    el('fStatus').addEventListener('click', function (e) {
      var b = e.target.closest('.chip'); if (!b) return;
      Array.prototype.forEach.call(el('fStatus').children, function (c) { c.classList.toggle('on', c === b); });
      S.filter.status = b.dataset.s; renderList();
    });
    el('list').addEventListener('click', function (e) {
      if (e.target.id === 'btnMore') { showMore(false); return; }
      var card = e.target.closest('.card'); if (card && card.dataset.open) openDetail(card.dataset.open);
    });

    el('dBack').addEventListener('click', closeDetail);
    el('dPrev').addEventListener('click', goPrevNext.bind(null, -1));
    el('dNext').addEventListener('click', goPrevNext.bind(null, 1));

    el('dBody').addEventListener('click', function (e) {
      var mbtn = e.target.closest('[data-map]');
      if (mbtn) { openPhotoMap(mbtn.dataset.map); return; }
      var chb = e.target.closest('[data-cft]');
      if (chb) { toggleChip(chb); return; }
      var delb = e.target.closest('[data-del]');
      if (!delb && e.target && e.target.tagName === 'IMG' && e.target.closest('.pht')) {
        var pbox = e.target.closest('.pht'), dbtn = pbox.querySelector('[data-del]');
        if (dbtn) { openViewer(dbtn.dataset.del); return; }
      }
      var t = e.target.closest('[data-act],[data-del]'); if (!t) return;
      if (t.dataset.del) { onDeletePhoto(t.dataset.del); return; }
      var act = t.dataset.act, it = S.byId[S.curId]; if (!it) return;
      if (act === 'cam') { el('inCam').value = ''; el('inCam').click(); }
      else if (act === 'album') { el('inAlbum').value = ''; el('inAlbum').click(); }
      else if (act === 'same') {
        if (it.bookQty === null || it.bookQty === undefined || it.bookQty === '') { toast('该条没有账面数量，请手动填写实盘数'); return; }
        it.done = Number(it.bookQty); it.status = '账实相符';
        var inp = el('inDone'); if (inp) inp.value = it.done;
        refreshStatusDom(it); saveItem(it);
      } else if (act === 'zero') {
        it.done = 0; it.status = computeStatus(it);
        var inp2 = el('inDone'); if (inp2) inp2.value = 0;
        refreshStatusDom(it); saveItem(it);
      } else if (act === 'reset') {
        it.done = null; it.status = '未盘';
        var inp3 = el('inDone'); if (inp3) inp3.value = '';
        refreshStatusDom(it); saveItem(it);
      } else if (act === 'calcPack' || act === 'calcNet' || act === 'syncProg' || act === 'calcComp' || act === 'useLoc') {
        quickAct(act);
      }
    });
    el('dBody').addEventListener('change', function (e) {
      var t = e.target;
      if (t.dataset && t.dataset.cf) { onCfField(t.dataset.cf, t); return; }
      if (t.dataset && t.dataset.f) onDetailField(t.dataset.f, t);
    });
    // 失焦兜底保存（textarea 在部分浏览器上 change 触发不及时）
    el('dBody').addEventListener('focusout', function (e) {
      if (e.target && e.target.dataset && e.target.dataset.f === 'note') onDetailField('note', e.target);
    });

    el('viewerClose').addEventListener('click', closeViewer);
    el('viewer').addEventListener('click', function (e) { if (e.target && e.target.id === 'viewer') closeViewer(); });
    el('inCam').addEventListener('change', function (e) { onPickPhotos(e.target.files); });
    el('inAlbum').addEventListener('change', function (e) { onPickPhotos(e.target.files); });

    el('iBack').addEventListener('click', function () { S.importCtx = null; el('importView').classList.add('hidden'); });
    bindImportEvents();

    el('hBody').addEventListener('click', function (e) {
      var id = e.target && e.target.id;
      if (id === 'hRestore') { el('inZip').value = ''; el('inZip').click(); }
      else if (id === 'hClear') clearAllData();
      else if (id === 'hReload') location.reload();
      else if (id === 'hSaveSet') saveWmSettings();
      else if (id === 'hSaveGeo') saveGeoSettings();
      else if (id === 'hResolve') fillPendingAddresses(true);
      else if (id === 'hMapNow') openNowMap();
    });
    el('inZip').addEventListener('change', function (e) { restoreFromZip(e.target.files && e.target.files[0]); });
  }

  function goPrevNext(delta) {
    var idx = S.viewIds.indexOf(S.curId);
    var ni = idx + delta;
    if (ni < 0 || ni >= S.viewIds.length) return;
    S.curId = S.viewIds[ni];
    renderDetail();
  }

  /* ================= 启动 ================= */
  async function boot() {
    tick(); setInterval(tick, 500);
    bind();
    window.addEventListener('stocktake-location', function () {
      if (StocktakeLocation.granted()) locate();
      else { S.locStatus = 'fail'; S.locErr = 1; paintLoc(); }
    });
    paintLoc(); locate();
    setInterval(function () { if (!document.hidden) locate(); }, 120000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) locate(); });
    try {
      await openDB();
      await loadSettings();
      if (S.settings.filterKind) setKindFilter(S.settings.filterKind, true);
      if (S.settings.wmTitle && isDateOnlyTitle(S.settings.wmTitle)) { S.settings.wmTitle = ''; await saveSettings(); }
      await migratePmeta();
      await loadAll();
    } catch (e) {
      alert('打开本地数据库失败：' + (e && e.message || e) + '\n请检查手机可用存储空间后重新打开。');
    }
    renderList();
    let incomingWork = Promise.resolve();
    window.receiveStocktake = ids => {
      incomingWork = incomingWork.then(async () => {
        if (el('importSources').open) el('importSources').close();
        const files = [];
        for (const id of ids) {
          const r = await fetch('/shared/' + id);
          if (!r.ok) throw new Error('来源应用未授予文件读取权限，请先下载附件，再用其他应用打开。');
          const name = decodeURIComponent(r.headers.get('X-Filename'));
          files.push(new File([await r.blob()], name));
        }
        if (S.importCtx && !confirm('用新收到的文件替换当前导入预览？')) return;
        await handleImportFiles(files);
      }).catch(e => alert(e.message));
    };
    StocktakeLocation.ready();
    window.addEventListener('online', function () { if (canGeo()) fillPendingAddresses(false); });
    setTimeout(function () { if (canGeo() && navigator.onLine !== false) fillPendingAddresses(false); }, 2500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
