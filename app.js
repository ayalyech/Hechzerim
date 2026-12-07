/* כוח לעובדים - החזרים – אפליקציית ווב (PWA) */
(function () {
  'use strict';
  const K = window.Kabalot;
  const APP_VERSION = '1.3';
  const $app = document.getElementById('app');

  // ================================================================ storage (IndexedDB)
  const DB_NAME = 'kabalot';
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains('records')) d.createObjectStore('records', { keyPath: 'id' });
          if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' });
          if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let result;
      Promise.resolve(fn(s)).then((r) => { result = r; });
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('aborted'));
    });
  }
  const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const getAll = (store) => tx(store, 'readonly', (s) => reqP(s.getAll()));
  const getOne = (store, key) => tx(store, 'readonly', (s) => reqP(s.get(key)));
  const put = (store, value) => tx(store, 'readwrite', (s) => { s.put(value); });
  const del = (store, key) => tx(store, 'readwrite', (s) => { s.delete(key); });

  async function getMeta(key, def) {
    const r = await getOne('meta', key);
    return r ? r.value : def;
  }
  const setMeta = (key, value) => put('meta', { key, value });

  async function requestPersist() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        if (await navigator.storage.persisted()) return true;
        return await navigator.storage.persist();
      }
    } catch (e) { /* ignore */ }
    return false;
  }
  async function isPersisted() {
    try { return navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { return null; }
  }

  // ================================================================ state
  const state = {
    records: [],
    settings: { name: '', role: '', jobPercent: 1 },
    lastBackup: null,
    view: 'list',
    editing: null,       // draft object
    query: '',
    typeFilter: null,
    dialog: null,        // 'export' | 'settings' | 'delete' | 'noReceipt' | 'restore'
    exportOpts: null,
    exportResult: null,  // { file: File, url }
    restoreData: null,
  };
  const thumbUrls = {}; // fileId -> objectURL

  async function load() {
    state.records = await getAll('records');
    state.settings = await getMeta('settings', state.settings);
    state.lastBackup = await getMeta('lastBackup', null);
  }

  // ================================================================ helpers
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const money = (v) => '₪' + (v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtNum = (v) => (Math.round(v * 100) / 100).toString();
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const fmtDate = (s) => { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };
  const monthLabel = (key) => { const [y, m] = key.split('-').map(Number); return `${K.HEBREW_MONTHS[m - 1]} ${y}`; };
  const parseAmount = (s) => {
    let t = String(s || '').replace(/[\s₪]/g, '');
    t = t.includes('.') ? t.replace(/,/g, '') : t.replace(/,/g, '.');
    const v = parseFloat(t);
    return isFinite(v) ? v : null;
  };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const isStandalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  let toastTimer = null;
  function toast(msg, ms) {
    let el = document.querySelector('.toast');
    if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), ms || 2600);
  }

  const ICONS = {
    share: '<svg viewBox="0 0 24 24"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11A2.99 2.99 0 1 0 15 5c0 .24.04.47.09.7L8.04 9.81a3 3 0 1 0 0 4.38l7.12 4.16c-.05.21-.08.43-.08.65A2.92 2.92 0 1 0 18 16.08z"/></svg>',
    settings: '<svg viewBox="0 0 24 24"><path d="M19.14 12.94a7.07 7.07 0 0 0 0-1.88l2.03-1.58a.5.5 0 0 0 .12-.61l-1.92-3.32a.5.5 0 0 0-.59-.22l-2.39.96a7 7 0 0 0-1.62-.94l-.36-2.54a.5.5 0 0 0-.5-.41h-3.84a.5.5 0 0 0-.49.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.5.5 0 0 0-.59.22L2.7 8.87a.5.5 0 0 0 .12.61l2.03 1.58a7.07 7.07 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.25.41.49.41h3.84c.24 0 .45-.17.49-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.5.5 0 0 0-.12-.61l-2.03-1.58zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M4 11h12.17l-5.59-5.59L12 4l8 8-8 8-1.41-1.41L16.17 13H4z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
  };

  // ================================================================ files
  async function processImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const max = 2000;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
      return blob ? { blob, mime: 'image/jpeg', ext: 'jpg' } : null;
    } catch (e) {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function importFile(file) {
    let entry = null;
    if (file.type.startsWith('image/')) entry = await processImage(file);
    if (!entry) {
      const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
      entry = { blob: file, mime: file.type || 'application/octet-stream', ext };
    }
    const id = uid();
    await put('files', { id, blob: entry.blob, mime: entry.mime, ext: entry.ext });
    return { fileId: id, fileMime: entry.mime, fileExt: entry.ext };
  }

  async function fileUrl(fileId) {
    if (!fileId) return null;
    if (thumbUrls[fileId]) return thumbUrls[fileId];
    const f = await getOne('files', fileId);
    if (!f) return null;
    thumbUrls[fileId] = URL.createObjectURL(f.blob);
    return thumbUrls[fileId];
  }

  async function deleteFile(fileId) {
    if (!fileId) return;
    if (thumbUrls[fileId]) { URL.revokeObjectURL(thumbUrls[fileId]); delete thumbUrls[fileId]; }
    await del('files', fileId);
  }

  /** ממלא תמונות ממוזערות אחרי רינדור. */
  async function hydrateThumbs() {
    for (const el of document.querySelectorAll('[data-thumb]')) {
      const id = el.getAttribute('data-thumb');
      const mime = el.getAttribute('data-mime') || '';
      if (!mime.startsWith('image/')) continue;
      const url = await fileUrl(id);
      if (url && el.isConnected) el.innerHTML = `<img src="${url}" alt="">`;
    }
  }

  // ================================================================ render: list
  function render() {
    if (state.view === 'edit') renderEdit(); else renderList();
    renderDialog();
    hydrateThumbs();
  }

  function filtered() {
    const q = state.query.trim().toLowerCase();
    return state.records
      .filter((r) => !state.typeFilter || r.type === state.typeFilter)
      .filter((r) => !q || [r.description, r.origin, r.destination, r.budget, r.notes, r.type].some((f) => (f || '').toLowerCase().includes(q)))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.serial || 0) - (a.serial || 0)));
  }

  function renderList() {
    const now = today();
    const monthRecs = state.records.filter((r) => K.monthKey(r.date) === K.monthKey(now));
    const est = K.estimate(monthRecs, state.settings.jobPercent);
    const list = filtered();
    const counts = {};
    state.records.forEach((r) => { counts[r.type] = (counts[r.type] || 0) + 1; });
    const types = K.TRAVEL_TYPES.concat(K.EXPENSE_TYPES).filter((t) => counts[t]);

    let banners = '';
    if (!isStandalone()) {
      banners += isIOS()
        ? `<div class="banner"><b>להתקנה באייפון:</b> לחצו על כפתור השיתוף <b>⬆︎</b> בתחתית Safari ← <b>"הוסף למסך הבית"</b>, ופתחו את האפליקציה מהאייקון.<br>הנתונים נשמרים לאורך זמן רק כשעובדים מהאייקון, ולא בלשונית של Safari.</div>`
        : `<div class="banner"><b>מומלץ להתקין:</b> בתפריט הדפדפן בחרו "התקנת אפליקציה" או "הוספה למסך הבית", ועבדו מהאייקון.</div>`;
    }
    const daysSinceBackup = state.lastBackup ? (Date.now() - state.lastBackup) / 86400000 : Infinity;
    if (state.records.length >= 3 && daysSinceBackup > 30) {
      banners += `<div class="banner">${state.lastBackup ? 'עבר יותר מחודש מהגיבוי האחרון.' : 'עדיין לא נשמר גיבוי.'} מומלץ לשמור גיבוי ב-iCloud / "קבצים": <a href="#" data-act="openSettings" class="accent"><b>גיבוי עכשיו</b></a></div>`;
    }

    let body = '';
    if (!list.length) {
      body = `<div class="empty">${state.records.length ? 'לא נמצאו רשומות תואמות.' : 'עדיין אין רשומות.<br>לחצו על "נסיעה / הוצאה" כדי להוסיף נסיעה או לצלם חשבונית.'}</div>`;
    } else {
      ['TRAVEL', 'EXPENSE'].forEach((sheet) => {
        const items = list.filter((r) => K.sheetOf(r.type) === sheet);
        if (!items.length) return;
        body += `<div class="group"><h2>${sheet === 'TRAVEL' ? 'החזרי נסיעות' : 'החזרי הוצאות'}</h2><span class="accent"><b>${money(items.reduce((s, r) => s + K.refund(r), 0))}</b></span></div>`;
        items.forEach((r) => { body += recordCard(r); });
      });
    }

    $app.innerHTML = `
      <div class="bar">
        <h1>כוח לעובדים - החזרים</h1>
        <button class="icon-btn" data-act="openExport" aria-label="מילוי טופס">${ICONS.share}</button>
        <button class="icon-btn" data-act="openSettings" aria-label="הגדרות">${ICONS.settings}</button>
      </div>
      <main>
        ${banners}
        <div class="card summary">
          <div class="small">החזר משוער ל${monthLabel(K.monthKey(now))}</div>
          <div class="big">${money(est.total)}</div>
          <div class="small">נסיעות ${money(est.travel)} − קיזוז ${money(est.offset)} = ${money(est.travelAfter)}</div>
          <div class="small">הוצאות ${money(est.expenses)} · ${monthRecs.length} רשומות החודש</div>
        </div>
        <input class="search" type="search" placeholder="חיפוש לפי מטרה, יעד, תקציב…" value="${esc(state.query)}" data-input="query">
        ${types.length ? `<div class="chips">
          <button class="chip ${!state.typeFilter ? 'on' : ''}" data-act="filter" data-v="">הכל (${state.records.length})</button>
          ${types.map((t) => `<button class="chip ${state.typeFilter === t ? 'on' : ''}" data-act="filter" data-v="${esc(t)}">${esc(t)} (${counts[t]})</button>`).join('')}
        </div>` : ''}
        ${body}
      </main>
      <button class="fab" data-act="new">＋ נסיעה / הוצאה</button>`;
  }

  function thumbHtml(r, cls) {
    if (!r.fileId) return `<div class="thumb ${cls || ''}">${K.needsReceipt(r.type) ? 'אין<br>קבלה' : 'רכב<br>פרטי'}</div>`;
    if (r.fileMime === 'application/pdf') return `<div class="thumb pdf ${cls || ''}">PDF</div>`;
    return `<div class="thumb ${cls || ''}" data-thumb="${esc(r.fileId)}" data-mime="${esc(r.fileMime)}"></div>`;
  }

  function recordCard(r) {
    const detail = K.sheetOf(r.type) === 'TRAVEL'
      ? [r.origin, r.destination].filter(Boolean).join(' ← ')
      : (r.budget ? 'תקציב: ' + r.budget : '');
    return `<div class="card row" data-act="open" data-id="${esc(r.id)}">
      ${thumbHtml(r)}
      <div class="grow">
        <div class="title">${esc(r.description || r.type)}</div>
        <div class="sub">${fmtDate(r.date)} · ${esc(r.type)}</div>
        ${detail ? `<div class="sub" style="color:var(--text)">${esc(detail)}</div>` : ''}
        <span class="status st-${r.status}">${K.STATUSES[r.status]}</span>
      </div>
      <div class="amount">${money(K.refund(r))}${K.usesKm(r.type) ? `<div class="small muted" style="font-weight:400">${fmtNum(r.km)} ק"מ</div>` : ''}</div>
    </div>`;
  }

  // ================================================================ render: edit
  function newDraft() {
    return { id: null, sheet: 'TRAVEL', type: '', date: today(), description: '', origin: '', destination: '', km: '', cost: '', budget: '', status: 'PENDING', notes: '', fileId: null, fileMime: null, fileExt: null, error: null, busy: false };
  }
  function draftFrom(r) {
    return Object.assign(newDraft(), r, {
      sheet: K.sheetOf(r.type),
      km: r.km ? fmtNum(r.km) : '',
      cost: r.cost ? fmtNum(r.cost) : '',
      origFileId: r.fileId,
    });
  }

  function knownBudgets() {
    const c = {};
    state.records.forEach((r) => { const b = (r.budget || '').trim(); if (b) c[b] = (c[b] || 0) + 1; });
    return Object.keys(c).sort((a, b) => c[b] - c[a]);
  }

  function renderEdit() {
    const d = state.editing;
    const travel = d.sheet === 'TRAVEL';
    const types = travel ? K.TRAVEL_TYPES : K.EXPENSE_TYPES;
    const km = K.usesKm(d.type);
    const rate = K.kmRate(d.type, parseInt(d.date.slice(0, 4), 10));
    const budgets = knownBudgets().slice(0, 8);

    let preview;
    if (!d.fileId) preview = `<div class="preview small-h">לא צורף קובץ</div>`;
    else if (d.fileMime === 'application/pdf') preview = `<div class="preview" data-act="viewFile" style="cursor:pointer;color:var(--danger);font-weight:700">PDF – לחצו לפתיחה</div>`;
    else preview = `<div class="preview" data-act="viewFile" data-thumb="${esc(d.fileId)}" data-mime="${esc(d.fileMime)}" style="cursor:pointer"></div>`;

    $app.innerHTML = `
      <div class="bar">
        <button class="icon-btn" data-act="cancel" aria-label="חזרה">${ICONS.back}</button>
        <h1>${d.id ? 'עריכה' : 'רשומה חדשה'}</h1>
        ${d.id ? `<button class="icon-btn" data-act="askDelete" aria-label="מחיקה">${ICONS.trash}</button>` : ''}
      </div>
      <main>
        <div class="seg">
          <button class="${travel ? 'on' : ''}" data-act="sheet" data-v="TRAVEL">נסיעה</button>
          <button class="${!travel ? 'on' : ''}" data-act="sheet" data-v="EXPENSE">הוצאה</button>
        </div>
        <label class="f"><span>סוג ההחזר *</span>
          <select data-field="type">
            <option value="" ${!d.type ? 'selected' : ''} disabled>בחרו…</option>
            ${types.map((t) => `<option ${d.type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
          </select></label>
        <label class="f"><span>תאריך *</span><input type="date" data-field="date" value="${esc(d.date)}"></label>
        <label class="f"><span>${travel ? 'מטרה *' : 'מהות ההוצאה *'}</span>
          <input data-field="description" value="${esc(d.description)}" placeholder="${travel ? 'פגישה, ישיבת ועד, סיור שטח…' : 'מה נקנה ולאיזו מטרה'}"></label>
        ${travel ? `
          <div class="pair">
            <label class="f"><span>מוצא *</span><input data-field="origin" value="${esc(d.origin)}"></label>
            <label class="f"><span>יעד *</span><input data-field="destination" value="${esc(d.destination)}"></label>
          </div>
          <button class="btn text" data-act="swap" style="margin:-6px 0 8px">⇄ החלפת מוצא ויעד (לנסיעה חזרה)</button>
        ` : `
          <label class="f"><span>תקציב לשיוך *</span><input data-field="budget" value="${esc(d.budget)}" autocomplete="off">
            <div class="hint">כתבו את שם התקציב תמיד באותו אופן</div></label>
          ${budgets.length ? `<div class="bchips">${budgets.map((b) => `<button class="chip" data-act="budget" data-v="${esc(b)}">${esc(b)}</button>`).join('')}</div>` : ''}
        `}
        ${d.type ? (km ? `
          <label class="f"><span>ק"מ *</span><input data-field="km" inputmode="decimal" value="${esc(d.km)}"></label>
          <div class="calc" id="kmCalc">תעריף ${rate.toFixed(2)} ₪ לק"מ · החזר מחושב: <b>${money((parseAmount(d.km) || 0) * rate)}</b></div>
        ` : `
          <label class="f"><span>עלות (₪) *</span><input data-field="cost" inputmode="decimal" value="${esc(d.cost)}">
            <div class="hint">הסכום ששולם, כפי שמופיע בקבלה</div></label>
        `) : ''}

        <div class="card">
          <b>צילום / קובץ החשבונית</b>
          ${km ? '<div class="hint">בנסיעה ברכב פרטי אין צורך בקבלה.</div>' : d.type === 'תחבורה ציבורית' ? '<div class="hint">אפשר לצרף קבלה או את פירוט הנסיעות החודשי מהרב-קו.</div>' : ''}
          ${preview}
          ${d.busy ? '<div style="text-align:center;margin-bottom:8px"><span class="spinner"></span></div>' : ''}
          <div class="btns">
            <button class="btn primary" data-act="camera">📷 צילום</button>
            <button class="btn" data-act="pickFile">📎 קובץ / תמונה</button>
          </div>
          ${d.fileId ? '<button class="btn text err" data-act="removeFile" style="margin-top:6px">הסרת הקובץ</button>' : ''}
        </div>

        <label class="f"><span>סטטוס</span>
          <select data-field="status">${Object.keys(K.STATUSES).map((k) => `<option value="${k}" ${d.status === k ? 'selected' : ''}>${K.STATUSES[k]}</option>`).join('')}</select></label>
        <label class="f"><span>הערה פנימית</span><textarea data-field="notes">${esc(d.notes)}</textarea>
          <div class="hint">לשימושכם בלבד – לא נכנסת לטופס</div></label>
      </main>
      <div class="savebar"><div class="inner">
        ${d.error ? `<div class="err" style="margin-bottom:6px">${esc(d.error)}</div>` : ''}
        <button class="btn primary" data-act="save" ${d.busy ? 'disabled' : ''}>שמירה</button>
      </div></div>`;
  }

  function validate(d) {
    const travel = d.sheet === 'TRAVEL';
    if (!d.type) return 'יש לבחור סוג החזר';
    if (!d.date) return 'יש לבחור תאריך';
    if (!d.description.trim()) return travel ? 'יש למלא מטרה' : 'יש למלא את מהות ההוצאה';
    if (travel && !d.origin.trim()) return 'יש למלא מוצא';
    if (travel && !d.destination.trim()) return 'יש למלא יעד';
    if (!travel && !d.budget.trim()) return 'יש למלא תקציב לשיוך';
    if (K.usesKm(d.type) && !((parseAmount(d.km) || 0) > 0)) return 'יש למלא מספר ק"מ';
    if (!K.usesKm(d.type) && !((parseAmount(d.cost) || 0) > 0)) return 'יש למלא עלות';
    return null;
  }

  async function saveDraft() {
    const d = state.editing;
    const travel = d.sheet === 'TRAVEL';
    const existing = d.id ? state.records.find((r) => r.id === d.id) : null;
    const serial = existing ? existing.serial : state.records.reduce((m, r) => Math.max(m, r.serial || 0), 0) + 1;
    const rec = {
      id: d.id || uid(), serial, date: d.date, type: d.type,
      description: d.description.trim(),
      origin: travel ? d.origin.trim() : '', destination: travel ? d.destination.trim() : '',
      km: K.usesKm(d.type) ? Math.round((parseAmount(d.km) || 0) * 100) / 100 : 0,
      cost: K.usesKm(d.type) ? 0 : Math.round((parseAmount(d.cost) || 0) * 100) / 100,
      budget: travel ? '' : d.budget.trim(),
      status: d.status, notes: d.notes.trim(),
      fileId: d.fileId, fileMime: d.fileMime, fileExt: d.fileExt,
      createdAt: existing ? existing.createdAt : Date.now(),
    };
    await put('records', rec);
    if (d.origFileId && d.origFileId !== d.fileId) await deleteFile(d.origFileId);
    if (state.records.length === 0) requestPersist();
    state.records = await getAll('records');
    state.editing = null;
    state.view = 'list';
    state.dialog = null;
    render();
  }

  async function discardDraftFile() {
    const d = state.editing;
    if (d && d.fileId && d.fileId !== d.origFileId) await deleteFile(d.fileId);
  }

  // ================================================================ export
  function exportDefaults() {
    const cur = K.monthKey(today());
    const prev = (() => { const [y, m] = cur.split('-').map(Number); const d = new Date(y, m - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
    const withData = new Set(state.records.map((r) => K.monthKey(r.date)));
    const month = withData.has(cur) ? cur : withData.has(prev) ? prev : ([...withData].sort().pop() || cur);
    return { month, status: 'ALL', earlier: null, withFiles: true, markSubmitted: false, busy: false, error: null };
  }

  function exportSelection(o) {
    const earlierPending = {};
    state.records.forEach((r) => {
      const m = K.monthKey(r.date);
      if (m < o.month && r.status === 'PENDING') (earlierPending[m] = earlierPending[m] || []).push(r);
    });
    if (o.earlier === null) o.earlier = Object.keys(earlierPending);
    const inc = new Set(o.earlier);
    const selected = state.records.filter((r) => {
      const m = K.monthKey(r.date);
      if (m === o.month) return o.status === 'ALL' || (o.status === 'UNPAID' ? r.status !== 'PAID' : r.status === 'PENDING');
      return m < o.month && inc.has(m) && r.status === 'PENDING';
    });
    return { selected, earlierPending };
  }

  function renderExport() {
    const o = state.exportOpts;
    const res = state.exportResult;
    const { selected, earlierPending } = exportSelection(o);
    const est = K.estimate(selected, state.settings.jobPercent);
    const cur = K.monthKey(today());
    const months = [...new Set(state.records.map((r) => K.monthKey(r.date)).concat([cur]))].sort().reverse().slice(0, 8);
    const travelN = selected.filter((r) => K.sheetOf(r.type) === 'TRAVEL').length;
    const missing = selected.filter((r) => !r.fileId && K.needsReceipt(r.type)).length;
    const ep = Object.keys(earlierPending).sort().reverse();

    if (res) {
      const size = res.mailFiles.reduce((t, f) => t + f.size, 0) / 1048576;
      const canAll = canShareFiles(res.mailFiles);
      const canZip = res.attachments.length && canShareFiles([res.file]);
      const direct = canAll || canZip;
      const mailto = 'mailto:?subject=' + encodeURIComponent(res.subject) + '&body=' + encodeURIComponent(res.body);
      const ua = navigator.userAgent;
      const tip = /iPhone|iPad/.test(ua)
        ? 'לצירוף אוטומטי פתחו את האפליקציה מ-Safari.'
        : /Android/.test(ua) ? 'לצירוף אוטומטי של כל הקבצים באנדרואיד – השתמשו באפליקציית האנדרואיד (קובץ ה-APK).' : '';
      const fileRow = (f, key) => `<a class="btn text" style="justify-content:flex-start;padding:4px 2px" href="${fileLink(res, f, key)}" download="${esc(f.name)}"${key === 'main' ? ' data-act="downloaded"' : ''}><bdi>${esc(f.name)}</bdi></a>`;
      const nFiles = res.attachments.length ? res.mailFiles.length : 1;
      const manual = `
          <div class="banner">
            ${direct ? 'שליחת הקבצים דרך חלון השיתוף לא הצליחה. אפשר לשלוח בשני שלבים:' : '<b>הדפדפן הזה לא יודע לצרף קבצים למייל אוטומטית.</b> שולחים בשני שלבים:'}
            <div style="margin-top:8px"><b>1.</b> מורידים את הקבצים לטלפון:</div>
            <button class="btn ${res.downloaded ? '' : 'primary'}" data-act="downloadAll" style="width:100%;margin-top:6px">⬇︎ הורדת ${nFiles > 1 ? 'כל ' + nFiles + ' הקבצים' : 'הקובץ'}${res.downloaded ? ' ✓' : ''}</button>
            <div style="margin-top:10px"><b>2.</b> פותחים מייל עם נושא וטקסט מוכנים, ומצרפים את הקבצים מתיקיית "הורדות" (סמל 📎 באפליקציית המייל):</div>
            <a class="btn ${res.downloaded ? 'primary' : ''}" href="${mailto}" style="width:100%;margin-top:6px">✉︎ פתיחת מייל חדש</a>
            ${tip ? `<div class="small" style="margin-top:8px">${tip}</div>` : ''}
            ${res.diag ? `<div class="small muted" style="margin-top:6px;direction:ltr;text-align:left">${esc(res.diag)}</div>` : ''}
          </div>`;
      return `<div class="sheet"><h3>הטופס מוכן</h3>
        <p class="small">${selected.length} רשומות · החזר משוער ${money(est.total)}<br>
          למייל: ${nFiles} קבצים (${size.toFixed(1)} MB)${res.attachments.length ? ' – קובץ ZIP, הטופס וכל חשבונית בנפרד' : ''}.</p>
        ${size > 20 ? '<div class="banner">הקבצים גדולים מ-20 MB, וחלק משרתי המייל לא יקבלו אותם. אפשר לשלוח רק את ה-ZIP, או לפצל את ההגשה.</div>' : ''}
        <div class="btns" style="flex-direction:column">
          ${direct && !res.shareFailed ? `<button class="btn primary" data-act="doMail">✉︎ שליחה במייל${canAll && res.attachments.length ? ' (ZIP + קבצים נפרדים)' : ''}</button>
            ${!canAll ? '<div class="small muted">הדפדפן מאפשר לצרף אוטומטית רק את קובץ ה-ZIP. לקבצים הנפרדים – הורידו אותם מהרשימה למטה.</div>' : ''}
            ${canAll && res.attachments.length ? '<button class="btn" data-act="doShare">שליחת קובץ ה-ZIP בלבד</button>' : ''}` : ''}
          ${!direct || res.shareFailed ? manual : ''}
        </div>
        <hr><b class="small">הורדה</b>
        <div style="display:flex;flex-direction:column">
          ${fileRow(res.file, 'main')}
          ${res.attachments.length ? fileRow(res.xlsxFile, 'xlsx') + res.attachments.map((a, i) => fileRow(a, 'a' + i)).join('') : ''}
        </div>
        <button class="btn text" data-act="closeDialog" style="width:100%;margin-top:8px">סגירה</button>
      </div>`;
    }
    return `<div class="sheet">
      <h3>מילוי טופס ההחזרים</h3>
      ${!state.settings.name || !state.settings.role ? '<div class="banner">שם ותפקיד לא הוגדרו, ולכן יישארו ריקים בגיליון המסכם. אפשר להגדיר אותם בהגדרות.</div>' : ''}
      <b>חודש לדיווח</b>
      ${months.map((m) => `<label class="opt"><input type="radio" name="em" data-act="exMonth" data-v="${m}" ${o.month === m ? 'checked' : ''}>${monthLabel(m)} (${state.records.filter((r) => K.monthKey(r.date) === m).length})</label>`).join('')}
      <hr><b>אילו רשומות מהחודש</b>
      ${[['ALL', 'כל הרשומות של החודש'], ['UNPAID', 'רק מה שטרם שולם'], ['PENDING', 'רק ממתינות להגשה']].map(([k, l]) =>
        `<label class="opt"><input type="radio" name="es" data-act="exStatus" data-v="${k}" ${o.status === k ? 'checked' : ''}>${l}</label>`).join('')}
      ${ep.length ? `<hr><b>לצרף רשומות מחודשים קודמים שטרם הוגשו</b>
        ${ep.map((m) => `<label class="opt"><input type="checkbox" data-act="exEarlier" data-v="${m}" ${o.earlier.includes(m) ? 'checked' : ''}>${monthLabel(m)} – ${earlierPending[m].length} רשומות (${money(earlierPending[m].reduce((s, r) => s + K.refund(r), 0))})</label>`).join('')}` : ''}
      <hr>
      <label class="opt"><input type="checkbox" data-act="exFiles" ${o.withFiles ? 'checked' : ''}>לצרף את החשבוניות – בקובץ ZIP וגם כל חשבונית כקובץ נפרד (כל חשבונית נקראת לפי קוד השורה שלה בטופס ותאריך: נ = נסיעות, ה = הוצאות)</label>
      <label class="opt"><input type="checkbox" data-act="exMark" ${o.markSubmitted ? 'checked' : ''}>לסמן את הרשומות כ"הוגש" לאחר הייצוא</label>
      <hr>
      <b>${travelN} נסיעות · ${selected.length - travelN} הוצאות</b>
      <div class="small">נסיעות ${money(est.travel)} − קיזוז ${money(est.offset)} = ${money(est.travelAfter)}</div>
      ${est.months > 1 ? `<div class="small err">הנסיעות הן מ-${est.months} חודשים שונים, ולכן הטופס יקזז ${est.months} × 246 ₪ (כפול אחוז משרה).</div>` : ''}
      <div class="small">הוצאות ${money(est.expenses)}</div>
      <div class="accent"><b>סה"כ החזר משוער: ${money(est.total)}</b></div>
      ${missing ? `<div class="small err">שימו לב: ל-${missing} רשומות חסרה קבלה.</div>` : ''}
      ${o.error ? `<div class="err" style="margin-top:8px">${esc(o.error)}</div>` : ''}
      <div class="btns" style="margin-top:14px">
        <button class="btn text" data-act="closeDialog">ביטול</button>
        <button class="btn primary" data-act="runExport" ${o.busy ? 'disabled' : ''}>${o.busy ? '<span class="spinner"></span>' : 'הכנת הטופס'}</button>
      </div>
    </div>`;
  }

  /** האם הדפדפן יודע לצרף את הקבצים האלה לשיתוף (פיירפוקס לאנדרואיד – לא; כרום לאנדרואיד – לא ל-ZIP/אקסל). */
  function canShareFiles(files) {
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
    try { return navigator.canShare({ files }); } catch (e) { return false; }
  }

  function downloadAll(res) {
    const list = res.attachments.length ? [res.file, res.xlsxFile].concat(res.attachments) : [res.file];
    list.forEach((f, i) => setTimeout(() => {
      const a = document.createElement('a');
      a.href = fileLink(res, f, f === res.file ? 'main' : 'dl' + i);
      a.download = f.name;
      document.body.appendChild(a); a.click(); a.remove();
    }, i * 700));
    res.downloaded = true;
    setTimeout(() => { afterExported(); render(); }, list.length * 700 + 200);
  }

  function shareDiag(res, err) {
    const cs = (files) => { try { return navigator.canShare ? String(navigator.canShare({ files })) : 'n/a'; } catch (e) { return 'err'; } };
    return [
      'share:' + (typeof navigator.share), 'canShare:' + (typeof navigator.canShare),
      'all:' + cs(res.mailFiles), 'zip:' + cs([res.file]), 'xlsx:' + cs([res.xlsxFile]),
      res.attachments[0] ? 'att:' + cs([res.attachments[0]]) : '',
      'standalone:' + isStandalone(), err ? 'error:' + (err.name || '') + ' ' + (err.message || '') : '',
      navigator.userAgent.replace(/^Mozilla\/5.0 /, ''),
    ].filter(Boolean).join(' | ');
  }

  function fileLink(res, f, key) {
    if (key === 'main') return res.url;
    if (!res.urls[key]) res.urls[key] = URL.createObjectURL(f);
    return res.urls[key];
  }

  let templateCache = null;
  async function template() {
    if (!templateCache) {
      const r = await fetch('form_template.xlsx', { cache: 'no-cache' }).catch(() => fetch('form_template.xlsx'));
      if (!r.ok) throw new Error('לא ניתן לטעון את תבנית הטופס');
      templateCache = await r.arrayBuffer();
    }
    return templateCache;
  }

  async function runExport() {
    const o = state.exportOpts;
    const { selected } = exportSelection(o);
    if (!selected.length) { o.error = 'אין רשומות לייצוא בבחירה הזו'; render(); return; }
    o.busy = true; o.error = null; render();
    try {
      const [y, m] = o.month.split('-').map(Number);
      const header = { name: state.settings.name, role: state.settings.role, jobPercent: state.settings.jobPercent, month: m, year: y };
      const { data, rows } = await K.fillForm(window.JSZip, await template(), header, selected, 'blob');
      const safeName = (state.settings.name || '').replace(/[\\/:*?"<>|]/g, '').trim();
      const base = `טופס החזרים ${String(m).padStart(2, '0')}-${y}${safeName ? ' - ' + safeName : ''}`;
      const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const xlsxFile = new File([data], base + '.xlsx', { type: XLSX_MIME });
      const attachments = [];
      if (o.withFiles) {
        for (const r of selected) {
          if (!r.fileId || !rows[r.id]) continue;
          const f = await getOne('files', r.fileId);
          if (!f) continue;
          const name = K.attachmentName(rows[r.id].sheet, rows[r.id].row, r.date, f.ext || r.fileExt);
          attachments.push(new File([f.blob], name, { type: f.mime || 'application/octet-stream' }));
        }
      }
      let file = xlsxFile;
      if (o.withFiles) {
        const zip = new window.JSZip();
        zip.file(xlsxFile.name, xlsxFile);
        attachments.forEach((a) => zip.file('חשבוניות/' + a.name, a));
        const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
        file = new File([blob], base + '.zip', { type: 'application/zip' });
      }
      // למייל: ה-ZIP + הטופס + כל חשבונית בפורמט המקורי שלה (תמונה / PDF)
      const mailFiles = o.withFiles ? [file, xlsxFile].concat(attachments) : [xlsxFile];
      const monthName = K.HEBREW_MONTHS[m - 1] + ' ' + y;
      state.exportResult = {
        file, xlsxFile, attachments, mailFiles,
        subject: `טופס בקשה להחזרים – ${monthName}${safeName ? ' – ' + safeName : ''}`,
        body: `שלום,\n\nמצורף טופס בקשה להחזרים לחודש ${monthName}` +
          (o.withFiles ? `, יחד עם ${attachments.length} חשבוניות (בנפרד וגם בקובץ ZIP).\nכל חשבונית נקראת לפי השורה שלה בטופס: נ = החזרי נסיעות, ה = החזרי הוצאות.` : '.') +
          `\n\nתודה,\n${state.settings.name || ''}`,
        url: URL.createObjectURL(file), urls: {}, ids: selected.map((r) => r.id),
      };

    } catch (e) {
      o.error = e.tooMany ? e.message + ' סננו לפי סטטוס או פצלו להגשות נפרדות.' : 'שגיאה ביצירת הטופס: ' + (e.message || e);
    }
    o.busy = false;
    render();
  }

  async function afterExported() {
    const res = state.exportResult;
    if (state.exportOpts.markSubmitted && res && !res.marked) {
      res.marked = true;
      for (const id of res.ids) {
        const r = state.records.find((x) => x.id === id);
        if (r && r.status === 'PENDING') { r.status = 'SUBMITTED'; await put('records', r); }
      }
      state.records = await getAll('records');
      toast('הרשומות סומנו כ"הוגש"');
    }
  }

  // ================================================================ settings + backup
  function renderSettings() {
    const s = state.settings;
    return `<div class="sheet">
      <h3>הגדרות</h3>
      <div class="small muted" style="margin-bottom:10px">הפרטים ימולאו בגיליון המסכם של הטופס.</div>
      <label class="f"><span>שם פרטי ושם משפחה</span><input id="setName" value="${esc(s.name)}"></label>
      <label class="f"><span>תפקיד (ענף/מטה/מערך)</span><input id="setRole" value="${esc(s.role)}"></label>
      <label class="f"><span>אחוז משרה (%)</span><input id="setPct" inputmode="decimal" value="${fmtNum(s.jobPercent * 100)}">
        <div class="hint">משפיע על הקיזוז החודשי (246 ₪ × אחוז משרה)</div></label>
      <div id="setErr" class="err small"></div>
      <div class="btns"><button class="btn text" data-act="closeDialog">ביטול</button><button class="btn primary" data-act="saveSettings">שמירה</button></div>
      <hr>
      <b>גיבוי ושחזור</b>
      <div class="small muted" style="margin:4px 0 10px">הגיבוי כולל את כל הרשומות והחשבוניות בקובץ אחד. שמרו אותו ב-iCloud Drive או ב"קבצים".
        ${state.lastBackup ? `<br>גיבוי אחרון: ${new Date(state.lastBackup).toLocaleDateString('he-IL')}` : '<br>עדיין לא נשמר גיבוי.'}</div>
      <div class="btns"><button class="btn" data-act="backup">שמירת גיבוי</button><button class="btn" data-act="restore">שחזור מגיבוי</button></div>
      <div id="persistInfo" class="small muted" style="margin-top:12px"></div>
      <div class="small muted" style="margin-top:4px">גרסה ${APP_VERSION} · ${state.records.length} רשומות</div>
    </div>`;
  }

  async function makeBackup() {
    toast('מכין גיבוי…', 10000);
    const zip = new window.JSZip();
    const files = await getAll('files');
    zip.file('data.json', JSON.stringify({ app: 'kabalot', version: 1, createdAt: Date.now(), settings: state.settings, records: state.records,
      files: files.map((f) => ({ id: f.id, mime: f.mime, ext: f.ext })) }, null, 1));
    files.forEach((f) => zip.file('files/' + f.id + '.' + (f.ext || 'bin'), f.blob));
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
    const file = new File([blob], `גיבוי החזרים ${today()}.zip`, { type: 'application/zip' });
    state.backupFile = { file, url: URL.createObjectURL(file) };
    state.dialog = 'backupReady';
    document.querySelector('.toast') && document.querySelector('.toast').remove();
    render();
  }

  function renderBackupReady() {
    const b = state.backupFile;
    return `<div class="sheet"><h3>הגיבוי מוכן</h3>
      <p class="small">${esc(b.file.name)} · ${(b.file.size / 1048576).toFixed(1)} MB<br>בחרו "שמירה בקבצים" ושמרו ב-iCloud Drive.</p>
      <div class="btns" style="flex-direction:column">
        ${navigator.canShare && navigator.canShare({ files: [b.file] }) ? '<button class="btn primary" data-act="shareBackup">שמירה / שיתוף</button>' : ''}
        <a class="btn" href="${b.url}" download="${esc(b.file.name)}" data-act="backupDownloaded">הורדה</a>
        <button class="btn text" data-act="closeDialog">סגירה</button>
      </div></div>`;
  }

  async function markBackedUp() {
    state.lastBackup = Date.now();
    await setMeta('lastBackup', state.lastBackup);
  }

  async function readBackup(file) {
    try {
      const zip = await window.JSZip.loadAsync(file);
      const dataFile = zip.file('data.json');
      if (!dataFile) throw new Error('זה לא קובץ גיבוי של האפליקציה');
      const data = JSON.parse(await dataFile.async('string'));
      if (data.app !== 'kabalot' || !Array.isArray(data.records)) throw new Error('זה לא קובץ גיבוי של האפליקציה');
      state.restoreData = { zip, data };
      state.dialog = 'restore';
    } catch (e) {
      toast('לא ניתן לקרוא את הגיבוי: ' + (e.message || e), 4000);
    }
    render();
  }

  function renderRestore() {
    const { data } = state.restoreData;
    const existing = new Set(state.records.map((r) => r.id));
    const newOnes = data.records.filter((r) => !existing.has(r.id)).length;
    return `<div class="sheet"><h3>שחזור מגיבוי</h3>
      <p>בגיבוי מ-${new Date(data.createdAt).toLocaleDateString('he-IL')} יש ${data.records.length} רשומות (${newOnes} מהן לא קיימות כאן).</p>
      <p class="small muted">רשומות שקיימות גם כאן יוחלפו בגרסה שבגיבוי. רשומות שאינן בגיבוי יישארו.</p>
      <div class="btns"><button class="btn text" data-act="closeDialog">ביטול</button><button class="btn primary" data-act="doRestore">שחזור</button></div>
    </div>`;
  }

  async function doRestore() {
    const { zip, data } = state.restoreData;
    toast('משחזר…', 20000);
    for (const f of data.files || []) {
      const entry = zip.file('files/' + f.id + '.' + (f.ext || 'bin'));
      if (!entry) continue;
      const blob = await entry.async('blob');
      await put('files', { id: f.id, blob: new Blob([blob], { type: f.mime }), mime: f.mime, ext: f.ext });
    }
    for (const r of data.records) await put('records', r);
    if (data.settings && !state.settings.name) { state.settings = data.settings; await setMeta('settings', state.settings); }
    state.records = await getAll('records');
    state.restoreData = null;
    state.dialog = null;
    requestPersist();
    toast(`שוחזרו ${data.records.length} רשומות`);
    render();
  }

  // ================================================================ dialogs
  function renderDialog() {
    let html = '';
    if (state.dialog === 'export') html = renderExport();
    else if (state.dialog === 'settings') html = renderSettings();
    else if (state.dialog === 'backupReady') html = renderBackupReady();
    else if (state.dialog === 'restore') html = renderRestore();
    else if (state.dialog === 'delete') html = `<div class="sheet"><h3>מחיקה</h3><p>למחוק את הרשומה ואת הקובץ המצורף? לא ניתן לבטל פעולה זו.</p>
      <div class="btns"><button class="btn text" data-act="closeDialog">ביטול</button><button class="btn danger" data-act="doDelete">מחיקה</button></div></div>`;
    else if (state.dialog === 'noReceipt') html = `<div class="sheet"><h3>לא צורפה קבלה</h3><p>לפי הנוהל, הוצאה ללא קבלה לא תוחזר עד להשלמתה. לשמור בכל זאת ולצרף אחר כך?</p>
      <div class="btns"><button class="btn" data-act="closeDialog">חזרה לצירוף</button><button class="btn primary" data-act="forceSave">שמירה בכל זאת</button></div></div>`;
    let ov = document.getElementById('overlay');
    if (!html) { if (ov) ov.remove(); return; }
    if (!ov) { ov = document.createElement('div'); ov.id = 'overlay'; ov.className = 'overlay'; document.body.appendChild(ov); }
    const scroll = ov.firstElementChild ? ov.firstElementChild.scrollTop : 0;
    ov.innerHTML = html;
    if (ov.firstElementChild) ov.firstElementChild.scrollTop = scroll;
    if (state.dialog === 'settings') {
      isPersisted().then((p) => {
        const el = document.getElementById('persistInfo');
        if (el) el.textContent = p === true ? 'אחסון קבוע: מאושר ✓' : p === false ? (isStandalone() ? 'אחסון קבוע: טרם אושר על ידי המערכת – מומלץ לגבות מדי פעם.' : 'האפליקציה פתוחה בדפדפן ולא מהאייקון – הנתונים עלולים להימחק.') : '';
      });
    }
  }

  function closeDialog() {
    if (state.exportResult) { URL.revokeObjectURL(state.exportResult.url); Object.values(state.exportResult.urls || {}).forEach((u) => URL.revokeObjectURL(u)); state.exportResult = null; }
    if (state.backupFile) { URL.revokeObjectURL(state.backupFile.url); state.backupFile = null; }
    state.dialog = null;
    state.restoreData = null;
    render();
  }

  // ================================================================ events
  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el) {
      if (ev.target.id === 'overlay' && state.dialog && !(state.exportOpts && state.exportOpts.busy)) closeDialog();
      return;
    }
    const act = el.getAttribute('data-act');
    const v = el.getAttribute('data-v');
    const d = state.editing;
    switch (act) {
      case 'new': state.editing = newDraft(); state.view = 'edit'; window.scrollTo(0, 0); render(); break;
      case 'open': state.editing = draftFrom(state.records.find((r) => r.id === el.getAttribute('data-id'))); state.view = 'edit'; window.scrollTo(0, 0); render(); break;
      case 'filter': state.typeFilter = v || null; render(); break;
      case 'cancel': await discardDraftFile(); state.editing = null; state.view = 'list'; render(); break;
      case 'sheet': if (d.sheet !== v) { d.sheet = v; d.type = ''; } render(); break;
      case 'swap': [d.origin, d.destination] = [d.destination, d.origin]; render(); break;
      case 'budget': d.budget = v; render(); break;
      case 'camera': document.getElementById('pickCamera').click(); break;
      case 'pickFile': document.getElementById('pickFile').click(); break;
      case 'removeFile': if (d.fileId !== d.origFileId) await deleteFile(d.fileId); d.fileId = d.fileMime = d.fileExt = null; render(); break;
      case 'viewFile': { const u = await fileUrl(d.fileId); if (u) window.open(u, '_blank'); break; }
      case 'save': {
        d.error = validate(d);
        if (d.error) { render(); break; }
        if (!d.fileId && K.needsReceipt(d.type)) { state.dialog = 'noReceipt'; render(); break; }
        await saveDraft(); break;
      }
      case 'forceSave': state.dialog = null; await saveDraft(); break;
      case 'askDelete': state.dialog = 'delete'; render(); break;
      case 'doDelete': {
        await discardDraftFile();
        await del('records', d.id);
        if (d.origFileId) await deleteFile(d.origFileId);
        state.records = await getAll('records');
        state.editing = null; state.view = 'list'; state.dialog = null; render(); break;
      }
      case 'openExport': state.exportOpts = exportDefaults(); state.exportResult = null; state.dialog = 'export'; render(); break;
      case 'openSettings': ev.preventDefault(); state.dialog = 'settings'; render(); break;
      case 'closeDialog': closeDialog(); break;
      case 'exMonth': state.exportOpts.month = v; state.exportOpts.earlier = null; render(); break;
      case 'exStatus': state.exportOpts.status = v; render(); break;
      case 'exEarlier': { const o = state.exportOpts; o.earlier = el.checked ? o.earlier.concat(v) : o.earlier.filter((x) => x !== v); render(); break; }
      case 'exFiles': state.exportOpts.withFiles = el.checked; break;
      case 'exMark': state.exportOpts.markSubmitted = el.checked; break;
      case 'runExport': await runExport(); break;
      case 'downloaded': setTimeout(afterExported, 500); break;
      case 'downloadAll': downloadAll(state.exportResult); render(); break;
      case 'doMail':
      case 'doShare': {
        const res = state.exportResult;
        const all = act === 'doMail' ? res.mailFiles : [res.file];
        // ננסה כמה צורות שליחה: Safari דוחה לפעמים שילוב מסוים של קבצים/טקסט
        const attempts = [
          { files: all, title: res.subject, text: res.body },
          { files: all },
        ];
        if (all.length > 1) attempts.push({ files: [res.file], title: res.subject, text: res.body }, { files: [res.file] });
        // רק צורות שהדפדפן מאשר שהוא יודע לצרף בהן קבצים (אחרת – למשל בפיירפוקס – הקבצים נעלמים בשקט)
        const ordered = attempts.filter((d) => canShareFiles(d.files));
        if (!ordered.length) { res.shareFailed = true; res.diag = shareDiag(res); render(); break; }
        let lastErr = null;
        for (const data of ordered) {
          try {
            await navigator.share(data);
            if (data.files.length < all.length) toast('נשלח רק קובץ ה-ZIP (הטלפון לא אפשר לשלוח את כל הקבצים בנפרד)', 4000);
            lastErr = null;
            await afterExported();
            break;
          } catch (e) {
            lastErr = e;
            if (e && e.name === 'AbortError') break; // המשתמש סגר את חלון השיתוף
          }
        }
        if (lastErr && lastErr.name !== 'AbortError') {
          res.shareFailed = true;
          res.diag = shareDiag(res, lastErr);
          render();
        }
        break;
      }
      case 'saveSettings': {
        const p = parseAmount(document.getElementById('setPct').value.replace('%', ''));
        if (p == null || p <= 0 || p > 100) { document.getElementById('setErr').textContent = 'יש להזין אחוז משרה בין 1 ל-100'; break; }
        state.settings = { name: document.getElementById('setName').value.trim(), role: document.getElementById('setRole').value.trim(), jobPercent: p / 100 };
        await setMeta('settings', state.settings);
        state.dialog = null; render(); toast('נשמר'); break;
      }
      case 'backup': await makeBackup(); break;
      case 'shareBackup': {
        try { await navigator.share({ files: [state.backupFile.file], title: state.backupFile.file.name }); await markBackedUp(); toast('הגיבוי נשמר'); }
        catch (e) { if (e && e.name !== 'AbortError') toast('השיתוף נכשל – נסו "הורדה"'); }
        break;
      }
      case 'backupDownloaded': setTimeout(markBackedUp, 500); break;
      case 'restore': document.getElementById('pickBackup').click(); break;
      case 'doRestore': await doRestore(); break;
    }
  });

  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el.getAttribute('data-input') === 'query') {
      state.query = el.value;
      const pos = el.selectionStart;
      renderList();
      hydrateThumbs();
      const n = document.querySelector('[data-input="query"]');
      n.focus();
      try { n.setSelectionRange(pos, pos); } catch (e) { /* search inputs on some browsers */ }
      return;
    }
    const f = el.getAttribute('data-field');
    if (!f || !state.editing) return;
    state.editing[f] = el.value;
    if (f === 'km') {
      const c = document.getElementById('kmCalc');
      const rate = K.kmRate(state.editing.type, parseInt(state.editing.date.slice(0, 4), 10));
      if (c) c.innerHTML = `תעריף ${rate.toFixed(2)} ₪ לק"מ · החזר מחושב: <b>${money((parseAmount(el.value) || 0) * rate)}</b>`;
    }
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    const f = el.getAttribute('data-field');
    if (f && state.editing) {
      state.editing[f] = el.value;
      // שינויים שמשנים את מבנה הטופס
      if (f === 'type' || f === 'date') render();
    }
  });

  async function onPicked(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file || !state.editing) return;
    const d = state.editing;
    d.busy = true; render();
    try {
      const res = await importFile(file);
      if (d.fileId && d.fileId !== d.origFileId) await deleteFile(d.fileId);
      Object.assign(d, res);
    } catch (e) {
      toast('שגיאה בצירוף הקובץ');
    }
    d.busy = false;
    render();
  }
  document.getElementById('pickCamera').addEventListener('change', (e) => onPicked(e.target));
  document.getElementById('pickFile').addEventListener('change', (e) => onPicked(e.target));
  document.getElementById('pickBackup').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) readBackup(f);
  });

  // ================================================================ start
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  load().then(() => {
    render();
    if (isStandalone() || state.records.length) requestPersist();
  }).catch((e) => {
    $app.innerHTML = `<div class="empty">שגיאה בטעינת הנתונים: ${esc(e.message || e)}</div>`;
  });
})();
