// Store complete downloads through MediaStore. Only one small slice crosses the bridge at a time.
async function saveAndroidFile(blob, name) {
  if (!StocktakeFiles.begin(name, blob.size)) throw new Error('无法创建下载文件，请检查存储空间或等待当前导出完成。');
  try {
    const chunkSize = 192 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const part = blob.slice(offset, offset + chunkSize);
      const encoded = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(part);
      });
      if (!StocktakeFiles.append(encoded)) throw new Error('写入下载文件失败');
    }
    if (!StocktakeFiles.finish()) throw new Error('保存未完成，请检查存储空间');
  } catch (err) {
    StocktakeFiles.abort();
    throw err;
  }
}

document.addEventListener('click', async event => {
  const link = event.target.closest('a[download]');
  if (!link) return;
  event.preventDefault();
  try {
    const response = await fetch(link.href);
    if (!response.ok) throw new Error('无法读取模板');
    await saveAndroidFile(await response.blob(), link.download);
    alert('模板已保存至 下载/现场盘点助手');
  } catch (err) { alert(err.message); }
});

window.stocktakeBack = () => {
  if (document.getElementById('photoImport').open) { document.getElementById('photoImportClose').click(); return true; }
  if (document.getElementById('companyDialog').open) { document.getElementById('companyDialog').close(); return true; }
  if (document.getElementById('importSources').open) { document.getElementById('importSources').close(); return true; }
  const layers = [['viewer','viewerClose'], ['helpView','hBack'], ['exportView','eBack'],
                  ['importView','iBack'], ['detail','dBack']];
  for (const [layer, close] of layers) {
    if (!document.getElementById(layer).classList.contains('hidden')) {
      document.getElementById(close).click();
      return true;
    }
  }
  return false;
};
