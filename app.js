(function (R) {
  var warn = document.getElementById('script-warning');
  if (!R || !R.openDB) return;
  if (warn) warn.style.display = 'none';

  var SYNC_CODE_KEY = 'ohvertime_roster_sync_code_v1';
  var SHARED_PROPS_KEY = 'ohvertime_shared_properties_v1';
  var RECEIPT_APP_URL = 'https://antonioraph.github.io/rent_receipt/';
  var CLOUD_BASE_URL = 'https://ohvertime-ledger-default-rtdb.firebaseio.com/rosters';

  var properties = [];
  var allPhotos = [];
  var syncCode = R.safeStorage.get(SYNC_CODE_KEY) || '';
  var syncTimer = null;

  function currentMonthKey() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }
  function todayISO() {
    var d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0];
  }
  function formatMoney(n) {
    return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }
  function escapeHTML(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function formatTenantNames(p) {
    if (p.occupancy !== 'Occupied') return 'Vacant';
    var names = [];
    if (p.tenant && p.tenant.trim()) names.push(p.tenant.trim());
    if (Array.isArray(p.coTenants)) {
      p.coTenants.forEach(function (ct) {
        if (ct && ct.name && ct.name.trim()) names.push(ct.name.trim());
      });
    }
    return names.length ? names.join(' & ') : 'Unnamed';
  }
  function addCoTenantRow(data) {
    var wrap = document.getElementById('cotenants-container');
    if (!wrap) return;
    var row = document.createElement('div');
    row.className = 'cotenant-row';
    row.style.cssText = 'display:grid;grid-template-columns:1fr auto;gap:6px;padding-top:6px;border-top:1px solid var(--border);';
    row.innerHTML =
      '<div style="display:grid;grid-template-columns:1fr;gap:6px;">' +
        '<input type="text" class="ct-name" placeholder="Co-tenant full name" value="' + escapeHTML(data && data.name ? data.name : '') + '" />' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">' +
          '<input type="tel" class="ct-phone" placeholder="Phone (optional)" value="' + escapeHTML(data && data.phone ? data.phone : '') + '" />' +
          '<input type="email" class="ct-email" placeholder="Email (optional)" value="' + escapeHTML(data && data.email ? data.email : '') + '" />' +
        '</div>' +
      '</div>' +
      '<button type="button" class="chip-btn" style="align-self:start;color:#fca5a5;" onclick="this.parentElement.remove()">&#10005;</button>';
    wrap.appendChild(row);
  }
  function ordinalDay(n) {
    var d = Number(n || 1);
    var mod100 = d % 100;
    if (mod100 >= 11 && mod100 <= 13) return d + 'th';
    switch (d % 10) {
      case 1: return d + 'st';
      case 2: return d + 'nd';
      case 3: return d + 'rd';
      default: return d + 'th';
    }
  }
  function showToast(msg, isError) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.style.background = isError ? '#ef4444' : '#10b981';
    t.style.color = isError ? '#fff' : '#052e16';
    t.style.display = 'block';
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(function () { t.style.display = 'none'; }, 2400);
  }

  function buildReceiptLink(p) {
    var params = new URLSearchParams({
      property: p.address || '',
      tenant: formatTenantNames(p),
      amount: String(p.rent || ''),
      date: todayISO()
    });
    return RECEIPT_APP_URL + '?' + params.toString();
  }

  function publishSharedAddresses() {
    var addrs = properties.map(function (p) { return p.address; }).filter(Boolean);
    R.safeStorage.set(SHARED_PROPS_KEY, JSON.stringify(addrs));
    var roster = properties.map(function (p) {
      return { property: p.address, tenant: formatTenantNames(p), rent: Number(p.rent || 800) };
    }).filter(function (r) { return r.property; });
    R.safeStorage.set('ohvertime_shared_roster_v1', JSON.stringify(roster));
  }

  function getRentStatus(p) {
    if (p.occupancy !== 'Occupied') return { code: 'Vacant', label: 'Vacant / Turn', badge: 'b-vacant' };
    var mo = currentMonthKey();
    if (p.paidMonths && p.paidMonths[mo]) return { code: 'Paid', label: 'Paid (' + mo + ')', badge: 'b-paid' };
    var todayDay = new Date().getDate();
    var dueDay = Number(p.dueDay || 1);
    var grace = Number(p.graceDays || 5);
    var ord = ordinalDay(dueDay);
    if (todayDay > dueDay + grace) return { code: 'Late', label: 'Past Due (Due ' + ord + ')', badge: 'b-late' };
    return { code: 'Due', label: 'Due ' + ord, badge: 'b-due' };
  }

  function getLeaseBadge(leaseEnd) {
    if (!leaseEnd) return '<span class="badge b-lease">Month-to-Month</span>';
    var days = Math.ceil((new Date(leaseEnd + 'T00:00:00') - new Date()) / 86400000);
    if (days < 0) return '<span class="badge b-late">Lease Expired</span>';
    if (days <= 60) return '<span class="badge b-due">Ends in ' + days + 'd</span>';
    return '<span class="badge b-lease">Ends ' + leaseEnd + '</span>';
  }

  function updateSyncHeaderUI(statusText) {
    var pill = document.getElementById('header-sync-pill'), lbl = document.getElementById('header-sync-label');
    if (syncCode) { pill.classList.add('online'); lbl.textContent = statusText || syncCode; }
    else { pill.classList.remove('online'); lbl.textContent = R.idbAvailable ? 'IndexedDB' : 'Local'; }
  }

  function scheduleCloudSync() {
    if (!syncCode) return;
    updateSyncHeaderUI('Syncing...');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { pushToCloud(); }, 1100);
  }

  async function pushToCloud(specificPhotoObj, deletedPhotoId) {
    if (!syncCode) return;
    try {
      var res = await fetch(CLOUD_BASE_URL + '/' + encodeURIComponent(syncCode) + '/roster.json', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updatedAt: Date.now(), properties: properties })
      });
      if (!res.ok) throw new Error('Sync failed');
      if (specificPhotoObj) {
        await fetch(CLOUD_BASE_URL + '/' + encodeURIComponent(syncCode) + '/photos/' + encodeURIComponent(specificPhotoObj.id) + '.json', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(specificPhotoObj)
        });
      }
      if (deletedPhotoId) {
        await fetch(CLOUD_BASE_URL + '/' + encodeURIComponent(syncCode) + '/photos/' + encodeURIComponent(deletedPhotoId) + '.json', { method: 'DELETE' });
      }
      updateSyncHeaderUI(syncCode);
      document.getElementById('sync-last-status').textContent = 'Synced at ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      updateSyncHeaderUI('Offline');
      document.getElementById('sync-last-status').textContent = 'Offline — saved in IndexedDB';
    }
  }

  async function pullFromCloud(codeToPull, quiet) {
    codeToPull = codeToPull || syncCode;
    if (!codeToPull) return false;
    try {
      var res = await fetch(CLOUD_BASE_URL + '/' + encodeURIComponent(codeToPull) + '/roster.json');
      if (!res.ok) throw new Error('Network error');
      var data = await res.json();
      if (!data) { await pushToCloud(); return true; }
      if (Array.isArray(data.properties)) {
        properties = data.properties;
        await R.replaceAllProperties(properties);
        publishSharedAddresses();
      }
      var pRes = await fetch(CLOUD_BASE_URL + '/' + encodeURIComponent(codeToPull) + '/photos.json');
      if (pRes.ok) {
        var pMap = await pRes.json();
        if (pMap && typeof pMap === 'object') {
          var keys = Object.keys(pMap);
          for (var i = 0; i < keys.length; i++) {
            if (pMap[keys[i]] && pMap[keys[i]].dataUrl) await R.putPhoto(pMap[keys[i]]);
          }
          allPhotos = await R.getAllPhotos();
        }
      }
      renderRoster();
      updateSyncHeaderUI(codeToPull);
      document.getElementById('sync-last-status').textContent = 'Synced at ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (!quiet) showToast('Synced with cloud');
      return true;
    } catch (e) {
      updateSyncHeaderUI('Offline');
      if (!quiet) showToast('Could not reach cloud (using IndexedDB)', true);
      return false;
    }
  }

  function switchTab(tab) {
    ['roster', 'form', 'tools'].forEach(function (t) {
      document.getElementById('tab-' + t).classList.toggle('hidden', t !== tab);
      document.getElementById('nav-' + t).classList.toggle('active', t === tab);
    });
    if (tab === 'roster') renderRoster();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openFormForEdit(prop) {
    document.getElementById('form-heading').textContent = prop ? 'Edit Property & Tenant' : 'Add Property / Rental Unit';
    document.getElementById('prop-id').value = prop ? prop.id : '';
    document.getElementById('prop-address').value = prop ? prop.address : '';
    document.getElementById('prop-unit').value = prop ? (prop.unit || '') : '';
    document.getElementById('prop-occupancy').value = prop ? prop.occupancy : 'Occupied';
    document.getElementById('prop-tenant').value = prop ? (prop.tenant || '') : '';
    document.getElementById('prop-phone').value = prop ? (prop.phone || '') : '';
    document.getElementById('prop-email').value = prop ? (prop.email || '') : '';
    document.getElementById('prop-rent').value = prop ? prop.rent : '';
    document.getElementById('prop-deposit').value = prop ? (prop.deposit || '') : '';
    document.getElementById('prop-due-day').value = prop ? String(prop.dueDay || 1) : '1';
    document.getElementById('prop-grace').value = prop ? String(prop.graceDays !== undefined ? prop.graceDays : 5) : '5';
    document.getElementById('prop-lease-start').value = prop ? (prop.leaseStart || '') : '';
    document.getElementById('prop-lease-end').value = prop ? (prop.leaseEnd || '') : '';
    document.getElementById('prop-notes').value = prop ? (prop.notes || '') : '';
    var ctWrap = document.getElementById('cotenants-container');
    if (ctWrap) {
      ctWrap.innerHTML = '';
      if (prop && Array.isArray(prop.coTenants)) {
        prop.coTenants.forEach(function (ct) { addCoTenantRow(ct); });
      }
    }
    switchTab('form');
  }

  function renderRoster() {
    var q = document.getElementById('filter-search').value.trim().toLowerCase();
    var stFilter = document.getElementById('filter-status').value;
    var occCount = 0, totalRent = 0, paidRent = 0, totalDep = 0, alertCount = 0;

    properties.forEach(function (p) {
      totalDep += Number(p.deposit || 0);
      if (p.occupancy === 'Occupied') {
        occCount++;
        totalRent += Number(p.rent || 0);
        var st = getRentStatus(p);
        if (st.code === 'Paid') paidRent += Number(p.rent || 0);
        if (p.leaseEnd) {
          var days = Math.ceil((new Date(p.leaseEnd + 'T00:00:00') - new Date()) / 86400000);
          if (days <= 60) alertCount++;
        }
      }
    });

    document.getElementById('kpi-units').textContent = properties.length;
    document.getElementById('kpi-occ-sub').textContent = occCount + ' occupied';
    document.getElementById('kpi-rent').textContent = formatMoney(totalRent);
    document.getElementById('kpi-collected-sub').textContent = formatMoney(paidRent) + ' paid this mo';
    document.getElementById('kpi-deposits').textContent = formatMoney(totalDep);
    document.getElementById('kpi-alerts').textContent = alertCount;

    var filtered = properties.filter(function (p) {
      var st = getRentStatus(p);
      if (stFilter === 'Occupied' && p.occupancy !== 'Occupied') return false;
      if (stFilter === 'Vacant' && p.occupancy !== 'Vacant') return false;
      if (stFilter === 'Unpaid' && !(p.occupancy === 'Occupied' && st.code !== 'Paid')) return false;
      var ctText = Array.isArray(p.coTenants) ? p.coTenants.map(function (c) { return (c.name || '') + ' ' + (c.phone || ''); }).join(' ') : '';
      if (q && ![p.address, p.unit, p.tenant, ctText, p.phone, p.notes].filter(Boolean).join(' ').toLowerCase().includes(q)) return false;
      return true;
    });

    var listEl = document.getElementById('roster-list');
    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty-state">No properties match your filter.<br>Tap <strong>+ Unit</strong> at the top right to add a rental property.</div>';
      return;
    }

    listEl.innerHTML = filtered.map(function (p) {
      var st = getRentStatus(p);
      var unitPhotos = allPhotos.filter(function (ph) { return ph.propId === p.id; });
      var coverHtml = unitPhotos.length ? '<img src="' + unitPhotos[0].dataUrl + '" class="prop-cover" data-gallery-id="' + escapeHTML(p.id) + '" alt="Property photo" />' : '';
      var phoneClean = (p.phone || '').replace(/[^0-9+]/g, '');
      var callBtn = phoneClean ? '<a href="tel:' + phoneClean + '" class="chip-btn">&#128222; Call</a><a href="sms:' + phoneClean + '" class="chip-btn">&#128172; Text</a>' : '';
      var payToggle = p.occupancy === 'Occupied'
        ? '<button type="button" class="chip-btn pay" data-action="toggle-pay" data-id="' + escapeHTML(p.id) + '">' + (st.code === 'Paid' ? '&#10003; Paid (Undo)' : 'Mark Paid') + '</button>'
        : '';
      var receiptBtn = p.occupancy === 'Occupied'
        ? '<a href="' + escapeHTML(buildReceiptLink(p)) + '" class="chip-btn pay">&#129534; Receipt</a>'
        : '';

      return '<div class="prop-card">' + coverHtml + '<div class="prop-body">' +
        '<div class="prop-top"><div><h3 class="prop-addr">' + escapeHTML(p.address) + '</h3>' +
        '<div class="prop-unit">' + escapeHTML(p.unit || 'Rental Unit') + '</div></div>' +
        '<span class="badge ' + st.badge + '">' + st.label + '</span></div>' +
        '<div class="badges">' + (p.occupancy === 'Occupied' ? getLeaseBadge(p.leaseEnd) : '') +
        '<span class="badge b-vacant">' + unitPhotos.length + ' photo' + (unitPhotos.length === 1 ? '' : 's') + '</span></div>' +
        '<div class="info-grid">' +
        '<div><div class="info-lbl">Tenant</div><div class="info-val">' + escapeHTML(formatTenantNames(p)) + '</div></div>' +
        '<div><div class="info-lbl">Monthly Rent</div><div class="info-val" style="color:#34d399;">' + formatMoney(p.rent) + '/mo</div></div>' +
        '<div><div class="info-lbl">Deposit Held</div><div class="info-val">' + formatMoney(p.deposit || 0) + '</div></div>' +
        '<div><div class="info-lbl">Lease Term</div><div class="info-val">' + escapeHTML((p.leaseStart || '—') + ' to ' + (p.leaseEnd || 'MTM')) + '</div></div>' +
        '</div>' +
        (p.notes ? '<div style="font-size:0.78rem;color:var(--muted);margin-bottom:8px;">' + escapeHTML(p.notes) + '</div>' : '') +
        '<div class="action-bar">' + payToggle + receiptBtn + callBtn +
        '<button type="button" class="chip-btn brand" data-action="photos" data-id="' + escapeHTML(p.id) + '">&#128247; Photos (' + unitPhotos.length + ')</button>' +
        '<button type="button" class="chip-btn" data-action="edit" data-id="' + escapeHTML(p.id) + '">Edit</button>' +
        '<button type="button" class="chip-btn" data-action="delete" data-id="' + escapeHTML(p.id) + '">Delete</button>' +
        '</div></div></div>';
    }).join('');
  }

  function openGalleryModal(propId) {
    var prop = properties.find(function (p) { return p.id === propId; });
    if (!prop) return;
    document.getElementById('gallery-prop-id').value = propId;
    document.getElementById('gallery-title').textContent = prop.address + ' — Photos';
    var unitPhotos = allPhotos.filter(function (ph) { return ph.propId === propId; });
    var grid = document.getElementById('gallery-grid');
    grid.innerHTML = unitPhotos.length
      ? unitPhotos.map(function (ph) {
        return '<div class="photo-tile"><img src="' + ph.dataUrl + '" data-view-photo="' + escapeHTML(ph.id) + '" alt="Unit photo" />' +
          '<button type="button" data-del-photo="' + escapeHTML(ph.id) + '">&#10005;</button></div>';
      }).join('')
      : '<div style="grid-column:1/-1;text-align:center;padding:20px;color:var(--muted);font-size:0.8rem;">No photos yet. Tap Add above to snap exterior, interior, or move-in condition photos.</div>';
    document.getElementById('gallery-modal').classList.add('open');
  }

  async function openSyncModal() {
    document.getElementById('idb-counts-text').textContent = properties.length + ' properties \u2022 ' + allPhotos.length + ' photos stored locally';
    if (navigator.storage && navigator.storage.estimate) {
      try {
        var est = await navigator.storage.estimate(), used = est.usage || 0, quota = est.quota || 0;
        document.getElementById('idb-used-text').textContent = 'Used: ' + (used > 1048576 ? (used / 1048576).toFixed(2) + ' MB' : Math.max(1, Math.round(used / 1024)) + ' KB');
        document.getElementById('idb-quota-text').textContent = 'Available: ' + (quota > 1073741824 ? (quota / 1073741824).toFixed(1) + ' GB' : Math.round(quota / 1048576) + ' MB');
        document.getElementById('idb-meter-fill').style.width = (quota > 0 ? Math.min(100, Math.max(2, (used / quota) * 100)) : 4).toFixed(1) + '%';
      } catch (e) {}
    }
    if (navigator.storage && navigator.storage.persisted) {
      try { document.getElementById('idb-persist-badge').textContent = (await navigator.storage.persisted()) ? 'Storage Locked (Persistent)' : 'Standard Browser Quota'; } catch (e) {}
    }
    document.getElementById('sync-active-box').classList.toggle('hidden', !syncCode);
    document.getElementById('sync-setup-box').classList.toggle('hidden', Boolean(syncCode));
    if (syncCode) document.getElementById('active-sync-code-display').textContent = syncCode;
    document.getElementById('sync-modal').classList.add('open');
  }

  function bindEvents() {
    document.getElementById('btn-add-cotenant').addEventListener('click', function () {
      addCoTenantRow();
    });
    document.getElementById('header-sync-pill').addEventListener('click', openSyncModal);
    document.getElementById('btn-top-sync').addEventListener('click', openSyncModal);
    document.getElementById('btn-top-add').addEventListener('click', function () { openFormForEdit(null); });
    document.getElementById('btn-cancel-form').addEventListener('click', function () { switchTab('roster'); });

    document.getElementById('nav-roster').addEventListener('click', function () { switchTab('roster'); });
    document.getElementById('nav-form').addEventListener('click', function () { openFormForEdit(null); });
    document.getElementById('nav-tools').addEventListener('click', function () { switchTab('tools'); });

    document.getElementById('filter-search').addEventListener('input', renderRoster);
    document.getElementById('filter-status').addEventListener('change', renderRoster);

    document.getElementById('roster-list').addEventListener('click', async function (e) {
      var cover = e.target.closest('img[data-gallery-id]');
      if (cover) { openGalleryModal(cover.getAttribute('data-gallery-id')); return; }
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var act = btn.getAttribute('data-action'), id = btn.getAttribute('data-id');
      var prop = properties.find(function (p) { return p.id === id; });
      if (!prop) return;

      if (act === 'toggle-pay') {
        var mo = currentMonthKey();
        prop.paidMonths = prop.paidMonths || {};
        var markingPaid = !prop.paidMonths[mo];
        if (markingPaid) prop.paidMonths[mo] = todayISO();
        else delete prop.paidMonths[mo];
        await R.putProperty(prop);
        if (syncCode) scheduleCloudSync();
        renderRoster();
        if (markingPaid && confirm('Marked Rent Paid for ' + mo + '. Open Rent Receipt generator pre-filled for ' + formatTenantNames(prop) + '?')) {
          window.location.href = buildReceiptLink(prop);
          return;
        }
        showToast(markingPaid ? 'Marked Rent Paid for ' + mo : 'Marked Unpaid');
      } else if (act === 'photos') {
        openGalleryModal(id);
      } else if (act === 'edit') {
        openFormForEdit(prop);
      } else if (act === 'delete') {
        if (!confirm('Delete ' + prop.address + ' and all its stored photos?')) return;
        properties = properties.filter(function (p) { return p.id !== id; });
        allPhotos = allPhotos.filter(function (ph) { return ph.propId !== id; });
        await R.deleteProperty(id);
        publishSharedAddresses();
        if (syncCode) scheduleCloudSync();
        renderRoster();
        showToast('Property removed');
      }
    });

    document.getElementById('property-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var existingId = document.getElementById('prop-id').value;
      var existing = existingId ? properties.find(function (p) { return p.id === existingId; }) : null;
      var obj = {
        id: existingId || ('prop_' + Date.now()),
        address: document.getElementById('prop-address').value.trim(),
        unit: document.getElementById('prop-unit').value.trim(),
        occupancy: document.getElementById('prop-occupancy').value,
        tenant: document.getElementById('prop-tenant').value.trim(),
        phone: document.getElementById('prop-phone').value.trim(),
        email: document.getElementById('prop-email').value.trim(),
        rent: parseFloat(document.getElementById('prop-rent').value) || 0,
        deposit: parseFloat(document.getElementById('prop-deposit').value) || 0,
        dueDay: parseInt(document.getElementById('prop-due-day').value, 10) || 1,
        graceDays: parseInt(document.getElementById('prop-grace').value, 10) || 5,
        leaseStart: document.getElementById('prop-lease-start').value,
        leaseEnd: document.getElementById('prop-lease-end').value,
        notes: document.getElementById('prop-notes').value.trim(),
        coTenants: Array.from(document.querySelectorAll('#cotenants-container .cotenant-row')).map(function (row) {
          return {
            name: row.querySelector('.ct-name').value.trim(),
            phone: row.querySelector('.ct-phone').value.trim(),
            email: row.querySelector('.ct-email').value.trim()
          };
        }).filter(function (ct) { return ct.name; }),
        paidMonths: existing && existing.paidMonths ? existing.paidMonths : {}
      };
      if (existing) {
        var idx = properties.findIndex(function (p) { return p.id === existingId; });
        properties[idx] = obj;
      } else {
        properties.push(obj);
      }
      await R.putProperty(obj);
      publishSharedAddresses();
      if (syncCode) scheduleCloudSync();
      showToast('Property & Tenant saved');
      switchTab('roster');
    });

    document.getElementById('btn-close-gallery').addEventListener('click', function () { document.getElementById('gallery-modal').classList.remove('open'); renderRoster(); });
    document.getElementById('btn-add-gallery-photo').addEventListener('click', function () { document.getElementById('gallery-photo-input').click(); });
    document.getElementById('gallery-photo-input').addEventListener('change', function (e) {
      var files = Array.from(e.target.files || []), propId = document.getElementById('gallery-prop-id').value;
      if (!files.length || !propId) return;
      files.forEach(function (file, i) {
        var reader = new FileReader();
        reader.onload = function (ev) {
          var img = new Image();
          img.onload = async function () {
            var maxDim = 1200, w = img.width, h = img.height;
            if (w > maxDim || h > maxDim) { if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; } else { w = Math.round((w * maxDim) / h); h = maxDim; } }
            var c = document.createElement('canvas'); c.width = w; c.height = h;
            var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
            var photoObj = { id: 'ph_' + Date.now() + '_' + i, propId: propId, addedAt: todayISO(), dataUrl: c.toDataURL('image/jpeg', 0.75) };
            allPhotos.push(photoObj);
            await R.putPhoto(photoObj);
            if (syncCode) pushToCloud(photoObj);
            openGalleryModal(propId);
            showToast('Photo saved to IndexedDB');
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
      e.target.value = '';
    });

    document.getElementById('gallery-grid').addEventListener('click', async function (e) {
      var img = e.target.closest('img[data-view-photo]');
      if (img) {
        var ph = allPhotos.find(function (x) { return x.id === img.getAttribute('data-view-photo'); });
        if (ph) { document.getElementById('photo-view-img').src = ph.dataUrl; document.getElementById('photo-view-modal').classList.add('open'); }
        return;
      }
      var delBtn = e.target.closest('button[data-del-photo]');
      if (delBtn) {
        var phId = delBtn.getAttribute('data-del-photo'), propId = document.getElementById('gallery-prop-id').value;
        allPhotos = allPhotos.filter(function (x) { return x.id !== phId; });
        await R.deletePhoto(phId);
        if (syncCode) pushToCloud(null, phId);
        openGalleryModal(propId);
        showToast('Photo deleted');
      }
    });

    document.getElementById('btn-close-photoview').addEventListener('click', function () { document.getElementById('photo-view-modal').classList.remove('open'); });
    document.getElementById('btn-close-sync').addEventListener('click', function () { document.getElementById('sync-modal').classList.remove('open'); });
    document.getElementById('btn-tool-sync').addEventListener('click', openSyncModal);
    document.getElementById('btn-sync-now').addEventListener('click', async function () { await pullFromCloud(syncCode, true); await pushToCloud(); openSyncModal(); showToast('Cloud Sync Complete'); });
    document.getElementById('btn-copy-sync').addEventListener('click', function () { if (syncCode && navigator.clipboard) navigator.clipboard.writeText(syncCode); showToast('Copied ' + syncCode); });
    document.getElementById('btn-disconnect-sync').addEventListener('click', function () { if (confirm('Disconnect Cloud Sync?')) { syncCode = ''; R.safeStorage.remove(SYNC_CODE_KEY); updateSyncHeaderUI(); openSyncModal(); } });
    document.getElementById('btn-create-sync').addEventListener('click', async function () {
      var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', rand = '';
      for (var i = 0; i < 4; i++) rand += chars[Math.floor(Math.random() * chars.length)];
      syncCode = 'OHV-ROSTER-' + rand; R.safeStorage.set(SYNC_CODE_KEY, syncCode);
      await pushToCloud();
      for (var k = 0; k < allPhotos.length; k++) await pushToCloud(allPhotos[k]);
      openSyncModal(); showToast('Sync Code Created: ' + syncCode);
    });
    document.getElementById('btn-join-sync').addEventListener('click', async function () {
      var raw = document.getElementById('join-sync-input').value.trim().toUpperCase();
      if (!raw || raw.length < 6) { showToast('Enter a valid Sync Code', true); return; }
      syncCode = raw; R.safeStorage.set(SYNC_CODE_KEY, syncCode);
      if (await pullFromCloud(syncCode, false)) openSyncModal();
    });

    document.getElementById('btn-tool-csv').addEventListener('click', function () {
      if (!properties.length) { showToast('No properties to export', true); return; }
      var lines = ['Company,Address,Unit,Status,Tenant,Phone,Email,Monthly Rent,Deposit Held,Due Day,Lease Start,Lease End,Current Month Status,Notes'];
      properties.forEach(function (p) {
        var st = getRentStatus(p);
        lines.push(['Ohvertime Properties LLC', p.address, p.unit || '', p.occupancy, p.occupancy === 'Occupied' ? formatTenantNames(p) : '', p.phone || '', p.email || '', Number(p.rent || 0).toFixed(2), Number(p.deposit || 0).toFixed(2), p.dueDay || 1, p.leaseStart || '', p.leaseEnd || '', st.label, p.notes || ''].map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','));
      });
      var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' }), url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = 'Ohvertime_Rent_Roll_' + todayISO() + '.csv'; a.click(); URL.revokeObjectURL(url);
      showToast('Rent Roll CSV exported');
    });

    document.getElementById('btn-tool-json').addEventListener('click', function () {
      var blob = new Blob([JSON.stringify({ company: 'Ohvertime Properties LLC', exportedAt: new Date().toISOString(), properties: properties, photos: allPhotos }, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'ohvertime_roster_backup_' + todayISO() + '.json'; a.click(); URL.revokeObjectURL(url);
      showToast('Roster JSON backup saved');
    });

    document.getElementById('input-import-json').addEventListener('change', function (e) {
      var file = e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = async function (ev) {
        try {
          var data = JSON.parse(ev.target.result);
          if (Array.isArray(data.properties)) { properties = data.properties; await R.replaceAllProperties(properties); publishSharedAddresses(); }
          if (Array.isArray(data.photos)) {
            for (var i = 0; i < data.photos.length; i++) await R.putPhoto(data.photos[i]);
            allPhotos = await R.getAllPhotos();
          }
          if (syncCode) scheduleCloudSync();
          renderRoster(); showToast('Roster backup restored');
        } catch (err) { showToast('Invalid JSON backup', true); }
      };
      reader.readAsText(file);
    });
  }

  (async function init() {
    bindEvents();
    await R.openDB();
    if (navigator.storage && navigator.storage.persist) { try { await navigator.storage.persist(); } catch (e) {} }
    properties = await R.getAllProperties();
    allPhotos = await R.getAllPhotos();

    if (!properties.length) {
      var seed = {
        id: 'prop_church_102',
        address: '102 Church St, Bethesda, OH',
        unit: 'Single Family Residence',
        occupancy: 'Occupied',
        tenant: 'Tylee Davis',
        phone: '',
        email: '',
        rent: 800,
        deposit: 800,
        dueDay: 1,
        graceDays: 5,
        leaseStart: '',
        leaseEnd: '',
        notes: 'Bethesda rental unit',
        coTenants: [],
        paidMonths: {}
      };
      properties.push(seed);
      await R.putProperty(seed);
    }

    publishSharedAddresses();
    renderRoster();
    updateSyncHeaderUI();
    if (syncCode) pullFromCloud(syncCode, true);
  })();
})(window.OHV_ROSTER);
