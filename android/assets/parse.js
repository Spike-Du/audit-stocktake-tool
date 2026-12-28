/* parse.js — 离线解析/打包工具：zip / xlsx 读取、csv 解析、zip 与 xlsx 生成（零第三方依赖） */
(function (global) {
  'use strict';

  var TE = new TextEncoder();
  var TD = new TextDecoder('utf-8');
  function enc(s) { return TE.encode(s); }
  function dec(b) { return TD.decode(b); }

  function unesc(s) {
    return s.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, function (m, e) {
      if (e === 'amp') return '&';
      if (e === 'lt') return '<';
      if (e === 'gt') return '>';
      if (e === 'quot') return '"';
      if (e === 'apos') return "'";
      if (e.charAt(0) === '#') {
        if (e.charAt(1) === 'x' || e.charAt(1) === 'X') return String.fromCodePoint(parseInt(e.slice(2), 16));
        return String.fromCodePoint(parseInt(e.slice(1), 10));
      }
      return m;
    });
  }

  async function inflateRaw(u8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前浏览器内核不支持解压（需 Chrome/Edge 103 及以上），请更新浏览器或改用 CSV 导入');
    }
    var st = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(st).arrayBuffer());
  }

  /* ---------------- zip 读取 ---------------- */
  async function unzip(u8) {
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var eocd = -1, min = Math.max(0, u8.length - 65557);
    for (var i = u8.length - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('文件不是有效的 xlsx / zip 格式');
    var n = dv.getUint16(eocd + 10, true), cdOff = dv.getUint32(eocd + 16, true);
    var map = new Map(), p = cdOff;
    for (var k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      var method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true),
        nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true),
        lho = dv.getUint32(p + 42, true);
      var name = dec(u8.subarray(p + 46, p + 46 + nlen));
      map.set(name, { method: method, csize: csize, lho: lho });
      p += 46 + nlen + elen + clen;
    }
    async function read(name) {
      var e = map.get(name);
      if (!e) throw new Error('压缩包缺少条目: ' + name);
      var nl = dv.getUint16(e.lho + 26, true), el = dv.getUint16(e.lho + 28, true);
      var start = e.lho + 30 + nl + el;
      var raw = u8.subarray(start, start + e.csize);
      if (e.method === 0) return raw;
      if (e.method === 8) return await inflateRaw(raw);
      throw new Error('不支持的压缩方式(' + e.method + '): ' + name);
    }
    return {
      names: function () { return Array.from(map.keys()); },
      has: function (nm) { return map.has(nm); },
      read: read
    };
  }

  /* ---------------- xlsx 读取 ---------------- */
  function extractText(xml) {
    var out = '', m, re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    while ((m = re.exec(xml))) out += unesc(m[1]);
    return out;
  }
  function colIndex(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }
  function parseSheetXml(xml, shared) {
    var rows = [], rm, rowRe = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
    while ((rm = rowRe.exec(xml))) {
      var body = rm[1] || '';
      var cells = {}, maxc = -1, cm, cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      while ((cm = cRe.exec(body))) {
        var attrs = cm[1] || '', inner = cm[2] || '';
        var rmatch = /\br="([A-Z]+)\d+"/.exec(attrs);
        if (!rmatch) continue;
        var ci = colIndex(rmatch[1]);
        var tmatch = /\bt="([^"]+)"/.exec(attrs), t = tmatch ? tmatch[1] : 'n';
        var vmatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
        var val = '';
        if (t === 'inlineStr') val = extractText(inner);
        else if (t === 's') {
          var idx = vmatch ? parseInt(vmatch[1], 10) : -1;
          val = (idx >= 0 && shared[idx] !== undefined) ? shared[idx] : '';
        } else if (vmatch) val = unesc(vmatch[1]);
        if (t === 'b') val = val === '1' ? 'TRUE' : (val === '0' ? 'FALSE' : val);
        cells[ci] = val;
        if (ci > maxc) maxc = ci;
      }
      var arr = [];
      for (var i = 0; i <= maxc; i++) arr.push(cells[i] !== undefined ? cells[i] : '');
      rows.push(arr);
    }
    return rows;
  }
  async function parseXlsx(u8) {
    var z = await unzip(u8);
    var shared = [], m, re;
    if (z.has('xl/sharedStrings.xml')) {
      var sx = dec(await z.read('xl/sharedStrings.xml'));
      re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
      while ((m = re.exec(sx))) shared.push(extractText(m[1]));
    }
    var wb = dec(await z.read('xl/workbook.xml'));
    var rels = {};
    if (z.has('xl/_rels/workbook.xml.rels')) {
      var rxTxt = dec(await z.read('xl/_rels/workbook.xml.rels'));
      var rx = /<Relationship\b[^>]*\/>/g, rm;
      while ((rm = rx.exec(rxTxt))) {
        var a = rm[0], id = /\bId="([^"]+)"/.exec(a), tg = /\bTarget="([^"]+)"/.exec(a);
        if (id && tg) rels[id[1]] = tg[1];
      }
    }
    var sheets = [], shRe = /<sheet\b[^>]*\/>/g, sm;
    while ((sm = shRe.exec(wb))) {
      var s = sm[0], nm = /\bname="([^"]*)"/.exec(s), rid = /\br:id="([^"]+)"/.exec(s);
      if (!nm || !rid) continue;
      var target = rels[rid[1]] || '';
      if (!target) continue;
      var path = target.charAt(0) === '/' ? target.slice(1) : (/^xl\//.test(target) ? target : 'xl/' + target);
      if (!z.has(path)) continue;
      sheets.push({ name: unesc(nm[1]), rows: parseSheetXml(dec(await z.read(path)), shared) });
    }
    if (!sheets.length) throw new Error('xlsx 中未找到工作表');
    return sheets;
  }

  /* ---------------- csv ---------------- */
  function parseCsvText(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    var head = text.split(/\r?\n/).find(function (l) { return l.trim() !== ''; }) || '';
    var counts = { ',': 0, '\t': 0, ';': 0 };
    var inQ = false;
    for (var i = 0; i < head.length; i++) {
      var ch = head.charAt(i);
      if (ch === '"') inQ = !inQ;
      else if (!inQ && counts[ch] !== undefined) counts[ch]++;
    }
    var delim = ',';
    if (counts['\t'] > counts[delim]) delim = '\t';
    if (counts[';'] > counts[delim]) delim = ';';
    var rows = [], row = [], cur = '';
    inQ = false;
    for (var j = 0; j < text.length; j++) {
      var c = text.charAt(j);
      if (inQ) {
        if (c === '"') {
          if (text.charAt(j + 1) === '"') { cur += '"'; j++; } else inQ = false;
        } else cur += c;
      } else if (c === '"' && cur === '') inQ = true;
      else if (c === delim) { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
      else if (c === '\r') {
        if (text.charAt(j + 1) !== '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
      } else cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  function decodeTextAuto(u8) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
    catch (e) {
      try { return new TextDecoder('gbk').decode(u8); } catch (e2) { return dec(u8); }
    }
  }

  /* ---------------- 表头识别与字段映射 ---------------- */
  var FIELDS = [
    { key: 'company', label: '公司名称', aliases: ['公司名称', '公司全称', '公司简称', '所属公司', '被审计单位', '被审计单位名称', '单位名称', '企业名称', '主体名称', '公司', '主体', 'company', 'companyname', 'entity'] },
    { key: 'kind', label: '类别', aliases: ['资产类别', '存货类别', '报表项目', '项目类别', '资产分类', '存货分类', '资产组', '类别', '分类', '科目名称', '科目', 'assetgroup', 'assetcategory', 'category', 'type'] },
    { key: 'code', label: '编号/编码', aliases: ['固定资产编号', '资产编号', '资产编码', '资产代码', '卡片编号', '卡片号', '存货编码', '存货代码', '存货编号', '物料编码', '物料代码', '物料编号', '工程编号', '工程编码', '项目编号', '项目编码', '编号', '编码', '代码', 'fixedassetnumber', 'assetnumber', 'assetcode', 'assetno', 'code'] },
    { key: 'name', label: '资产/存货名称', aliases: ['固定资产名称', '资产名称', '存货名称', '物料名称', '设备名称', '工程名称', '项目名称', '存货品名', '名称', '品名', 'assetname', 'assetdescription', 'description', 'name'] },
    { key: 'model', label: '规格型号', aliases: ['规格型号', '规格及型号', '品牌型号', '型号规格', '规格/型号', '规格', '型号', 'model', 'specification', 'spec'] },
    { key: 'location', label: '存放地点/部门', aliases: ['存放地点', '存放位置', '使用地点', '安装地点', '工程地点', '建设地点', '建设地址', '保管地点', '存放地', '使用部门', '管理部门', '使用科室', '部门', '地点', '位置', '仓库', '库位', '坐落', 'department', 'dept', 'location'] },
    { key: 'bookQty', label: '账面数量', aliases: ['账面数量', '账面数', '账面结存数量', '结存数量', '库存数量', '账面库存数量', '数量', 'quantity', 'qty'] },
    { key: 'unit', label: '单位', aliases: ['计量单位', '单位', 'unit'] },
    { key: 'done', label: '实盘数量', aliases: ['实盘数量', '实盘数', '盘点数量', '盘点数', '实际数量', '实盘', 'physicalcount'] },
    { key: 'status', label: '盘点状态', aliases: ['盘点状态', '盘点结果', '状态', '结果', 'status', 'result'] },
    { key: 'note', label: '备注', aliases: ['备注', '盘点说明', '盘点评语', '差异原因', '差异说明', '原因/备注', '原因', '说明', 'remarks', 'remark', 'comment'] }
  ];
  // 现场/扩展字段（存货、在建工程专用）：仍走同一套表头匹配与“原列保留”机制
  var CF_FIELDS = [
    // —— 通用 / 存货 ——
    { key: 'cf.entity', label: '主体/账套', aliases: ['主体', '会计主体', '账套', '核算主体'] },
    { key: 'cf.category', label: '存货类别', aliases: ['存货类别', '存货大类', '存货分类', '物料类别', '物料类型'] },
    { key: 'cf.amount', label: '账面金额', aliases: ['账面金额', '账面余额', '金额'] },
    { key: 'cf.bin', label: '库位/货位', aliases: ['库位/货位', '库位', '货位'] },
    { key: 'cf.batch', label: '批次/批号', aliases: ['批次/批号', '批次', '批号', '批次号'] },
    { key: 'cf.expiry', label: '有效期/生产日期', aliases: ['有效期/生产日期', '有效期至', '有效期', '保质期', '生产日期'] },
    { key: 'cf.custody', label: '货权', aliases: ['货权', '权属', '货权归属', '所有权'] },
    { key: 'cf.quality', label: '质量状态', aliases: ['质量状态', '品质状态', '质量状况', '库存状态'] },
    { key: 'cf.auxLen', label: '实盘长度(m)', aliases: ['实盘长度(m)', '实盘长度', '长度(m)', '长度'] },
    { key: 'cf.auxWeight', label: '实盘重量(kg)', aliases: ['实盘重量(kg)', '实盘重量', '重量(kg)', '重量', '净重'] },
    { key: 'cf.auxVol', label: '实盘体积(m³)', aliases: ['实盘体积(m³)', '实盘体积', '体积(m³)', '体积'] },
    { key: 'cf.packQty', label: '实盘件数(箱/托)', aliases: ['实盘件数(箱/托)', '实盘件数', '件数', '箱数', '托数'] },
    { key: 'cf.perPack', label: '每件含量/换算系数', aliases: ['每件含量/换算系数', '每件含量', '换算系数', '包装规格', '每箱数量', '每件数量'] },
    { key: 'cf.grossW', label: '毛重(kg)', aliases: ['毛重(kg)', '毛重'] },
    { key: 'cf.tareW', label: '皮重(kg)', aliases: ['皮重(kg)', '皮重'] },
    { key: 'cf.measure', label: '测量方法', aliases: ['测量方法', '计量方法', '盘点方法'] },
    { key: 'cf.mode', label: '盘点方式(全盘/抽盘)', aliases: ['盘点方式', '全盘/抽盘', '全盘或抽盘'] },
    { key: 'cf.labelOk', label: '标签核对', aliases: ['标签核对', '标签是否一致', '标签一致性'] },
    { key: 'cf.flags', label: '异常标记', aliases: ['异常标记', '异常情况', '异常'] },
    // —— 在建工程 ——
    { key: 'cf.state', label: '工程状态', aliases: ['工程状态', '项目状态', '建设状态'] },
    { key: 'cf.prog', label: '形象进度%', aliases: ['形象进度%', '形象进度', '工程进度%', '工程进度', '进度%', '进度'] },
    { key: 'cf.comp', label: '综合完工度%', aliases: ['综合完工度%', '综合完工度', '完工度%', '完工度', '完工进度'] },
    { key: 'cf.pBase', label: '分部-基础%', aliases: ['分部-基础%', '基础进度%', '基础%'] },
    { key: 'cf.pMain', label: '分部-主体%', aliases: ['分部-主体%', '主体进度%', '主体%'] },
    { key: 'cf.pInstall', label: '分部-设备安装%', aliases: ['分部-设备安装%', '设备安装进度%', '设备安装%'] },
    { key: 'cf.pDebug', label: '分部-调试收尾%', aliases: ['分部-调试收尾%', '调试收尾%', '调试验收%'] },
    { key: 'cf.reached', label: '是否达到预定可使用状态', aliases: ['是否达到预定可使用状态', '达到预定可使用状态', '是否达到可使用状态'] },
    { key: 'cf.longStop', label: '是否长时间停工', aliases: ['是否长时间停工', '长时间停工'] },
    { key: 'cf.stopDays', label: '停工天数（天）', aliases: ['停工天数（天）', '停工天数', '停工多少天', '停工日数', '停工天数(天)'] },
    { key: 'cf.stopReason', label: '停工原因分析', aliases: ['停工原因分析', '停工原因'] },
    { key: 'cf.useDate', label: '投入使用时点', aliases: ['投入使用时点', '投入使用日期', '预计投入使用时点'] },
    { key: 'cf.runTest', label: '是否试运行/试生产', aliases: ['是否试运行/试生产', '是否试运行', '试运行', '试生产'] },
    { key: 'cf.docs', label: '已见资料', aliases: ['已见资料', '已见资料（多选）', '查看资料', '现场资料'] },
    { key: 'cf.interviewee', label: '访谈对象', aliases: ['访谈对象', '被访谈人', '受访人'] },
    { key: 'cf.interview', label: '访谈要点', aliases: ['访谈要点', '访谈记录', '访谈内容'] },
    { key: 'cf.visitRef', label: '实地察看记录索引号', aliases: ['实地察看记录索引号', '察看记录索引号', '记录索引号', '照片索引号'] },
    { key: 'cf.beginAmt', label: '期初金额（含本期新增）', aliases: ['期初金额（含本期新增）', '期初金额(含本期新增)', '期初金额'] },
    { key: 'cf.endAmt', label: '期末金额', aliases: ['期末金额', '期末账面金额'] },
    { key: 'cf.beginDate', label: '建设期开始', aliases: ['建设期开始', '建设开始', '开工日期'] },
    { key: 'cf.ignore', label: '差异/盈亏（自动计算，不导入）', aliases: ['序号', '行号', '差异', '差异数量', '盈亏（＋/－）', '盈亏(＋/－)', '盈亏'] }
  ];
  var ALL_FIELDS = FIELDS.concat(CF_FIELDS);
  function norm(s) { return String(s == null ? '' : s).replace(/[\s\u3000]+/g, '').replace(/^[*※]+/, '').toLowerCase(); }
  function bestField(h) {
    var best = null;
    for (var i = 0; i < ALL_FIELDS.length; i++) {
      var f = ALL_FIELDS[i];
      for (var j = 0; j < f.aliases.length; j++) {
        var a = f.aliases[j], sc = 0;
        if (h === a) sc = 200 - j;
        else if (h.indexOf(a) >= 0) sc = 50 + Math.min(a.length, 20);
        else if (a.indexOf(h) >= 0 && h.length >= 2) sc = 30 + Math.min(h.length, 20);
        if (sc && (!best || sc > best.score)) best = { key: f.key, label: f.label, score: sc };
      }
    }
    return best;
  }
  function mapColumns(headerRow) {
    var cols = [];
    for (var i = 0; i < headerRow.length; i++) {
      var raw = String(headerRow[i] == null ? '' : headerRow[i]).replace(/\s+/g, ' ').trim();
      var h = norm(raw), f = h ? bestField(h) : null;
      cols.push({ idx: i, header: raw, field: f ? f.key : '', score: f ? f.score : 0 });
    }
    var bestCol = {};
    cols.forEach(function (c) {
      if (!c.field || c.field === 'cf.ignore') return;
      if (!bestCol[c.field] || c.score > bestCol[c.field].score) bestCol[c.field] = c;
    });
    cols.forEach(function (c) { if (c.field && c.field !== 'cf.ignore' && bestCol[c.field] !== c) c.field = ''; });
    return cols;
  }
  function detectTable(rows) {
    var best = { row: -1, score: 0 }, limit = Math.min(rows.length, 15);
    for (var r = 0; r < limit; r++) {
      var row = rows[r] || [], keys = {}, sc = 0;
      for (var c = 0; c < row.length; c++) {
        var h = norm(row[c]);
        if (!h) continue;
        var f = bestField(h);
        if (f && (!keys[f.key] || keys[f.key] < f.score)) keys[f.key] = f.score;
      }
      for (var k in keys) sc += keys[k];
      if (keys.name) sc += 60;
      if (keys.code) sc += 20;
      if (keys.company) sc += 20;
      if (sc > best.score) best = { row: r, score: sc };
    }
    var headerRow = best.row >= 0 && best.score >= 110 ? best.row : 0;
    var cols = mapColumns(rows[headerRow] || []);
    return { headerRow: headerRow, cols: cols };
  }
  function guessKind(text) {
    text = String(text || '');
    if (/在建|工程物资|工程/.test(text)) return '在建工程';
    if (/存货|库存|原材料|材料|商品|周转|包装物|在产品|半成品|低值/.test(text)) return '存货';
    if (/固定|设备|机器|房屋|建筑物|车辆|电子|器具|家具/.test(text)) return '固定资产';
    return '';
  }

  /* ---------------- zip 生成 ---------------- */
  var CRC_T = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function toU8(data) {
    if (ArrayBuffer.isView(data)) return Promise.resolve(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    if (data && typeof data.arrayBuffer === 'function') return data.arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(new Uint8Array(fr.result)); };
      fr.onerror = function () { rej(fr.error); };
      fr.readAsArrayBuffer(data);
    });
  }
  async function makeZip(entries) {
    var parts = [], central = [], offset = 0, nameEnc = new TextEncoder();
    var now = new Date();
    var dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
    var dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var nameB = nameEnc.encode(e.name);
      var data = await toU8(e.data);
      var crc = crc32(data), sz = data.length;
      var lh = new Uint8Array(30 + nameB.length), lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, sz, true); lv.setUint32(22, sz, true);
      lv.setUint16(26, nameB.length, true); lv.setUint16(28, 0, true);
      lh.set(nameB, 30);
      parts.push(lh, data);
      var ch = new Uint8Array(46 + nameB.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true); cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, sz, true); cv.setUint32(24, sz, true);
      cv.setUint16(28, nameB.length, true); cv.setUint32(42, offset, true);
      ch.set(nameB, 46);
      central.push(ch);
      offset += lh.length + sz;
    }
    var cdSize = 0;
    central.forEach(function (c) { cdSize += c.length; });
    var eocd = new Uint8Array(22), ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [eocd]), { type: 'application/zip' });
  }

  /* ---------------- xlsx 生成 ---------------- */
  function colName(i) {
    var s = ''; i++;
    while (i > 0) { var r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }
  function escXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  }
  var XL_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="4">' +
    '<font><sz val="11"/><name val="\u5b8b\u4f53"/><charset val="134"/></font>' +
    '<font><b/><sz val="11"/><name val="\u5b8b\u4f53"/><charset val="134"/></font>' +
    '<font><b/><sz val="16"/><name val="\u5b8b\u4f53"/><charset val="134"/></font>' +
    '<font><sz val="10"/><color rgb="FF555555"/><name val="\u5b8b\u4f53"/><charset val="134"/></font>' +
    '</fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F1"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left style="thin"><color rgb="FF808080"/></left><right style="thin"><color rgb="FF808080"/></right><top style="thin"><color rgb="FF808080"/></top><bottom style="thin"><color rgb="FF808080"/></bottom><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="5">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="\u5e38\u89c4" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';
  async function buildXlsx(rowsOrSheets, sheetName) {
    var sheets;
    if (Array.isArray(rowsOrSheets) && rowsOrSheets.length && rowsOrSheets[0] && Array.isArray(rowsOrSheets[0].rows)) {
      sheets = rowsOrSheets.map(function (s) { return Object.assign({}, s, { rows: s.rows || [] }); });
    } else {
      sheets = [{ name: sheetName || 'Sheet1', rows: rowsOrSheets || [] }];
    }
    var head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    var nsMain = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    var nsRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    var nsPkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
    var wbSheets = '', wbRels = '', ctOverrides = '';
    var files = [];
    sheets.forEach(function (sh, si) {
      var hasTitle = !!sh.title, hasInfo = !!sh.info;
      var styled = sh.styled !== undefined ? !!sh.styled : (hasTitle || hasInfo);
      var allRows = [];
      if (hasTitle) allRows.push([sh.title]);
      if (hasInfo) allRows.push([sh.info]);
      (sh.rows || []).forEach(function (r) { allRows.push(r || []); });
      var nCols = 0;
      allRows.forEach(function (r) { if (r.length > nCols) nCols = r.length; });
      var widths = [];
      var widthRows = allRows.slice((hasTitle ? 1 : 0) + (hasInfo ? 1 : 0));
      for (var c = 0; c < nCols; c++) {
        var w = 6;
        widthRows.forEach(function (r) {
          var v = r[c]; if (v === null || v === undefined) return;
          var s2 = String(v), l = 0;
          for (var i = 0; i < s2.length; i++) l += s2.charCodeAt(i) > 255 ? 2 : 1;
          if (l > w) w = l;
        });
        widths.push(Math.min(46, Math.max(7, w + 2)));
      }
      var headerIdx = (hasTitle ? 1 : 0) + (hasInfo ? 1 : 0);
      var body = '';
      for (var ri = 0; ri < allRows.length; ri++) {
        var row = allRows[ri] || [], cells = '';
        var isTitle = hasTitle && ri === 0;
        var isInfo = hasInfo && ri === (hasTitle ? 1 : 0);
        var isHeader = styled && ri === headerIdx;
        var lim = styled ? nCols : row.length;
        for (var ci = 0; ci < lim; ci++) {
          var v = row[ci];
          var ref = colName(ci) + (ri + 1);
          var st = '';
          if (styled) st = isTitle ? ' s="2"' : isInfo ? ' s="3"' : isHeader ? ' s="1"' : ' s="4"';
          if (v === null || v === undefined || v === '') {
            if (styled && !isTitle && !isInfo) cells += '<c r="' + ref + '"' + st + '/>';
            continue;
          }
          if (typeof v === 'number' && isFinite(v)) cells += '<c r="' + ref + '"' + st + '><v>' + v + '</v></c>';
          else cells += '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + escXml(v) + '</t></is></c>';
        }
        if (cells) body += '<row r="' + (ri + 1) + '">' + cells + '</row>';
      }
      var freeze = sh.freezeRows !== undefined ? sh.freezeRows : (styled && hasTitle ? headerIdx + 1 : 0);
      var sheetViews = '';
      if (freeze > 0) {
        var tl = 'A' + (freeze + 1);
        sheetViews = '<sheetViews><sheetView workbookViewId="0"><pane ySplit="' + freeze + '" topLeftCell="' + tl + '" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="' + tl + '" sqref="' + tl + '"/></sheetView></sheetViews>';
      }
      var colsXml = '';
      if (styled && nCols) colsXml = '<cols>' + widths.map(function (w2, i2) { return '<col min="' + (i2 + 1) + '" max="' + (i2 + 1) + '" width="' + w2 + '" customWidth="1"/>'; }).join('') + '</cols>';
      var merges = '';
      if (hasTitle || hasInfo) {
        var mc = [];
        if (hasTitle) mc.push('<mergeCell ref="A1:' + colName(Math.max(0, nCols - 1)) + '1"/>');
        if (hasInfo) { var ir = hasTitle ? 2 : 1; mc.push('<mergeCell ref="A' + ir + ':' + colName(Math.max(0, nCols - 1)) + ir + '"/>'); }
        merges = '<mergeCells count="' + mc.length + '">' + mc.join('') + '</mergeCells>';
      }
      var xml = head + '<worksheet xmlns="' + nsMain + '">' + sheetViews + (styled ? '<sheetFormatPr defaultRowHeight="19"/>' : '') + colsXml + '<sheetData>' + body + '</sheetData>' + merges + '</worksheet>';
      files.push({ name: 'xl/worksheets/sheet' + (si + 1) + '.xml', text: xml });
      var sn = escXml(String(sh.name || ('Sheet' + (si + 1))).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31)) || ('Sheet' + (si + 1));
      wbSheets += '<sheet name="' + sn + '" sheetId="' + (si + 1) + '" r:id="rId' + (si + 1) + '"/>';
      wbRels += '<Relationship Id="rId' + (si + 1) + '" Type="' + nsRel + '/worksheet" Target="worksheets/sheet' + (si + 1) + '.xml"/>';
      ctOverrides += '<Override PartName="/xl/worksheets/sheet' + (si + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    });
    var styleRid = 'rId' + (sheets.length + 1);
    var meta = [
      {
        name: '[Content_Types].xml', text: head +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
          ctOverrides + '</Types>'
      },
      {
        name: '_rels/.rels', text: head +
          '<Relationships xmlns="' + nsPkg + '"><Relationship Id="rId1" Type="' + nsRel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'
      },
      {
        name: 'xl/workbook.xml', text: head +
          '<workbook xmlns="' + nsMain + '" xmlns:r="' + nsRel + '"><sheets>' + wbSheets + '</sheets></workbook>'
      },
      {
        name: 'xl/_rels/workbook.xml.rels', text: head +
          '<Relationships xmlns="' + nsPkg + '">' + wbRels + '<Relationship Id="' + styleRid + '" Type="' + nsRel + '/styles" Target="styles.xml"/></Relationships>'
      },
      { name: 'xl/styles.xml', text: XL_STYLES }
    ];
    var allFiles = meta.concat(files.map(function (f) { return { name: f.name, data: enc(f.text) }; }));
    var zip = await makeZip(allFiles.map(function (f) {
      return f.data ? f : { name: f.name, data: enc(f.text) };
    }));
    return new Uint8Array(await zip.arrayBuffer());
  }

  /* ---------------- csv 生成 ---------------- */
  function buildCsv(rows) {
    function cell(v) {
      if (v === null || v === undefined) return '';
      var s = String(v);
      if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
      return s;
    }
    return '\uFEFF' + rows.map(function (r) { return (r || []).map(cell).join(','); }).join('\r\n') + '\r\n';
  }

  global.ParseKit = {
    enc: enc, dec: dec, unesc: unesc, inflateRaw: inflateRaw,
    unzip: unzip, parseXlsx: parseXlsx, parseSheetXml: parseSheetXml,
    parseCsvText: parseCsvText, decodeTextAuto: decodeTextAuto,
    FIELDS: FIELDS, CF_FIELDS: CF_FIELDS, norm: norm, bestField: bestField, mapColumns: mapColumns, detectTable: detectTable, guessKind: guessKind,
    crc32: crc32, makeZip: makeZip, buildXlsx: buildXlsx, buildCsv: buildCsv, colName: colName, escXml: escXml
  };
})(typeof window !== 'undefined' ? window : globalThis);
