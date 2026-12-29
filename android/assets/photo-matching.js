/* Match photo filenames against the selected company's inventory. */
(function () {
  'use strict';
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

  window.StocktakePhotoMatching = { match: matchPhotoFiles };
})();
