window.OHV_ROSTER = window.OHV_ROSTER || {};

(function (R) {
  // Blue-accented OHV Property Roster icon
  try {
    var c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#080d18'; ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = 'rgba(59, 130, 246, 0.5)'; ctx.lineWidth = 10;
    ctx.strokeRect(24, 24, 464, 464);
    ctx.beginPath(); ctx.moveTo(106, 178); ctx.lineTo(256, 78); ctx.lineTo(406, 178);
    ctx.lineWidth = 22; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#3b82f6'; ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 134px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('OHV', 256, 286);
    ctx.fillStyle = '#60a5fa';
    ctx.font = '700 26px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('PROPERTY ROSTER', 256, 418);

    var iconUrl = c.toDataURL('image/png');
    var aIcon = document.getElementById('dynamic-apple-icon');
    var fIcon = document.getElementById('dynamic-favicon');
    var pImg = document.getElementById('icon-preview-img');
    if (aIcon) aIcon.href = iconUrl;
    if (fIcon) fIcon.href = iconUrl;
    if (pImg) pImg.src = iconUrl;

    var manifest = {
      name: 'Ohvertime Properties LLC — Property Roster',
      short_name: 'OHV Roster',
      start_url: '.',
      display: 'standalone',
      background_color: '#080d18',
      theme_color: '#080d18',
      icons: [{ src: iconUrl, sizes: '512x512', type: 'image/png', purpose: 'any maskable' }]
    };
    var mEl = document.getElementById('dynamic-manifest');
    if (mEl) mEl.href = 'data:application/manifest+json;charset=utf-8,' + encodeURIComponent(JSON.stringify(manifest));
  } catch (e) {}

  var memFallback = {};
  R.safeStorage = {
    get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return memFallback[k] || null; } },
    set: function (k, v) { try { window.localStorage.setItem(k, v); } catch (e) { memFallback[k] = v; } },
    remove: function (k) { try { window.localStorage.removeItem(k); } catch (e) { delete memFallback[k]; } }
  };

  var dbInstance = null;
  R.idbAvailable = true;
  var memStore = { properties: {}, photos: {} };

  R.openDB = function () {
    return new Promise(function (resolve) {
      if (!window.indexedDB) { R.idbAvailable = false; return resolve(null); }
      try {
        var req = indexedDB.open('OhvertimeRosterDB', 1);
        req.onupgradeneeded = function (e) {
          var db = e.target.result;
          if (!db.objectStoreNames.contains('properties')) db.createObjectStore('properties', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
        };
        req.onsuccess = function (e) { dbInstance = e.target.result; resolve(dbInstance); };
        req.onerror = function () { R.idbAvailable = false; resolve(null); };
      } catch (err) { R.idbAvailable = false; resolve(null); }
    });
  };

  R.getAllProperties = function () {
    return new Promise(function (resolve) {
      if (!dbInstance) return resolve(Object.values(memStore.properties));
      var tx = dbInstance.transaction('properties', 'readonly');
      var req = tx.objectStore('properties').getAll();
      req.onsuccess = function () { resolve(req.result || []); };
      req.onerror = function () { resolve([]); };
    });
  };

  R.putProperty = function (prop) {
    return new Promise(function (resolve) {
      memStore.properties[prop.id] = prop;
      if (!dbInstance) return resolve();
      var tx = dbInstance.transaction('properties', 'readwrite');
      tx.objectStore('properties').put(prop);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { resolve(); };
    });
  };

  R.deleteProperty = function (id) {
    return new Promise(function (resolve) {
      delete memStore.properties[id];
      Object.keys(memStore.photos).forEach(function (k) { if (memStore.photos[k].propId === id) delete memStore.photos[k]; });
      if (!dbInstance) return resolve();
      var tx = dbInstance.transaction(['properties', 'photos'], 'readwrite');
      tx.objectStore('properties').delete(id);
      var pStore = tx.objectStore('photos');
      var curReq = pStore.openCursor();
      curReq.onsuccess = function (e) {
        var c = e.target.result;
        if (c) { if (c.value.propId === id) c.delete(); c.continue(); }
      };
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { resolve(); };
    });
  };

  R.replaceAllProperties = function (list) {
    return new Promise(function (resolve) {
      memStore.properties = {};
      list.forEach(function (p) { memStore.properties[p.id] = p; });
      if (!dbInstance) return resolve();
      var tx = dbInstance.transaction('properties', 'readwrite');
      var store = tx.objectStore('properties');
      store.clear();
      list.forEach(function (p) { store.put(p); });
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { resolve(); };
    });
  };

  R.putPhoto = function (photoObj) {
    return new Promise(function (resolve) {
      memStore.photos[photoObj.id] = photoObj;
      if (!dbInstance) return resolve();
      var tx = dbInstance.transaction('photos', 'readwrite');
      tx.objectStore('photos').put(photoObj);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { resolve(); };
    });
  };

  R.deletePhoto = function (photoId) {
    return new Promise(function (resolve) {
      delete memStore.photos[photoId];
      if (!dbInstance) return resolve();
      var tx = dbInstance.transaction('photos', 'readwrite');
      tx.objectStore('photos').delete(photoId);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { resolve(); };
    });
  };

  R.getAllPhotos = function () {
    return new Promise(function (resolve) {
      if (!dbInstance) return resolve(Object.values(memStore.photos));
      var tx = dbInstance.transaction('photos', 'readonly');
      var req = tx.objectStore('photos').getAll();
      req.onsuccess = function () { resolve(req.result || []); };
      req.onerror = function () { resolve([]); };
    });
  };
})(window.OHV_ROSTER);
