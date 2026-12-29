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

const androidPickers = {
  tables: 'inFile', backup: 'inZip', camera: 'inCam', album: 'inAlbum', batchPhotos: 'inBatchPhotos'
};

window.StocktakePlatform = {
  downloadLocation: '下载/现场盘点助手',
  pick(kind) {
    const input = document.getElementById(androidPickers[kind]);
    input.value = '';
    input.click();
  },
  onPick(kind, listener) {
    document.getElementById(androidPickers[kind]).addEventListener('change', event => listener(event.target.files));
  },
  saveFile: saveAndroidFile,
  hasLocationPermission: () => StocktakeLocation.granted(),
  requestLocationPermission: () => StocktakeLocation.request(),
  onLocationPermission: listener => window.addEventListener('stocktake-location', listener),
  canLocate: () => Boolean(window.isSecureContext && navigator.geolocation),
  locate: (...args) => navigator.geolocation.getCurrentPosition(...args),
  resolveAddress: (url, options) => fetch('/address?url=' + encodeURIComponent(url), options),
  openMap: url => location.assign(url),
  pickPhotoFolder: () => StocktakePhotoFolders.pick(),
  releasePhotoFolder: () => StocktakePhotoFolders.clear(),
  onPhotoFolder: listener => { window.receivePhotoFolder = listener; },
  async readFolderPhoto(id) {
    const response = await fetch('/folder-photo/' + encodeURIComponent(id));
    if (!response.ok) throw new Error('无法读取照片');
    return response.blob();
  },
  onBack: listener => { window.stocktakeBack = listener; },
  onSharedTables(listener) {
    let queue = Promise.resolve();
    window.receiveStocktake = ids => {
      queue = queue.then(async () => {
        const files = [];
        for (const id of ids) {
          const response = await fetch('/shared/' + encodeURIComponent(id));
          if (!response.ok) throw new Error('来源应用未授予文件读取权限，请先下载附件，再用其他应用打开。');
          files.push(new File([await response.blob()], decodeURIComponent(response.headers.get('X-Filename'))));
        }
        return listener(files);
      }).catch(error => alert(error.message));
    };
    StocktakeLocation.ready();
  }
};
