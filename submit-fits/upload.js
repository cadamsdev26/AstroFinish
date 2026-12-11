(() => {
  'use strict';

  const UPLOAD_API_BASE = 'https://astrofinish-fits-submit.kajucody.workers.dev';

  // On localhost only, ?api=http://127.0.0.1:8787 points the page at a local `wrangler dev` Worker for testing.
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const apiOverride = isLocal ? new URLSearchParams(location.search).get('api') : null;
  const API = String(apiOverride || UPLOAD_API_BASE).replace(/\/+$/, '');

  const ACCEPTED = ['.fits.gz', '.fit.gz', '.fts.gz', '.fits', '.fit', '.fts', '.zip', '.xisf', '.tiff', '.tif', '.dng', '.png', '.jpg', '.jpeg', '.webp'];
  const limits = { maxFileBytes: 2 * 1024 ** 3, maxTotalBytes: 4 * 1024 ** 3, maxFiles: 10 };
  const CONCURRENCY = 4;
  const MAX_ATTEMPTS = 6;
  const PAGE_TITLE = document.title;

  const $ = (id) => document.getElementById(id);
  const form = $('submitForm');
  const fileInput = $('fileInput');
  const dropzone = $('dropzone');
  const fileList = $('fileList');
  const submitButton = $('submitButton');
  const panel = $('panel');

  let serviceReady = false;
  let entries = []; // { id, file, ext, kind, header, headerState, error, thumbUrl, headerDone }
  let nextId = 1;

  // The full frame opens in place, keeping the current submission intact.
  const viewer = $('orionViewer');
  $('viewOrion').addEventListener('click', () => viewer.showModal());
  viewer.addEventListener('click', event => {
    if (event.target === viewer) viewer.close();
  });

  // ---------------- helpers ----------------
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
    const gb = bytes / 1024 ** 3;
    if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2).replace(/\.0+$/, '')} GB`;
    const mb = bytes / 1024 ** 2;
    if (mb >= 1) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '–';
    if (seconds < 5) return 'a moment';
    if (seconds < 60) return `${Math.round(seconds)} s`;
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    if (m < 60) return m < 10 && s ? `${m} m ${s} s` : `${m} min`;
    return `${Math.floor(m / 60)} h ${m % 60} m`;
  }

  function matchExt(name) {
    const lower = name.toLowerCase();
    return ACCEPTED.find((ext) => lower.endsWith(ext)) || null;
  }

  function kindFor(ext) {
    if (!ext) return 'bad';
    if (ext.includes('fit') || ext.includes('fts')) return 'fits';
    if (ext === '.zip') return 'zip';
    if (['.xisf', '.dng', '.tif', '.tiff'].includes(ext)) return 'raw';
    return 'img';
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const chip = (text, cls = '') => el('span', `fchip ${cls}`.trim(), text);

  function showBanner(html) {
    $('serviceBannerText').innerHTML = html;
    $('serviceBanner').classList.add('show');
  }

  // ---------------- FITS header reading ----------------
  async function readPrefix(file, maxBytes, gzip) {
    if (!gzip) return new Uint8Array(await file.slice(0, maxBytes).arrayBuffer());
    if (typeof DecompressionStream === 'undefined') return null;
    const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const out = new Uint8Array(maxBytes);
    let filled = 0;
    try {
      while (filled < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        const take = Math.min(value.length, maxBytes - filled);
        out.set(value.subarray(0, take), filled);
        filled += take;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    return out.subarray(0, filled);
  }

  function parseCardValue(raw) {
    let v = raw.trim();
    if (v.startsWith("'")) {
      let i = 1;
      let str = '';
      while (i < v.length) {
        if (v[i] === "'") {
          if (v[i + 1] === "'") { str += "'"; i += 2; continue; }
          break;
        }
        str += v[i];
        i += 1;
      }
      return str.trim();
    }
    const slash = v.indexOf('/');
    if (slash >= 0) v = v.slice(0, slash).trim();
    if (v === 'T') return true;
    if (v === 'F') return false;
    const n = Number(v);
    return v !== '' && Number.isFinite(n) ? n : v;
  }

  function detectGear(cards) {
    const text = ['TELESCOP', 'INSTRUME', 'ORIGIN', 'CREATOR', 'SOFTWARE', 'PROGRAM', 'SWCREATE']
      .map((k) => cards[k]).filter((v) => typeof v === 'string').join(' ').toUpperCase();
    if (!text) return null;
    if (/DWARF\s*(3|III)\b/.test(text)) return 'DWARF 3';
    if (/DWARF\s*(II|2)\b/.test(text)) return 'DWARF II';
    if (/SEESTAR\s*S\s*30/.test(text)) return 'Seestar S30';
    if (/SEESTAR\s*S?\s*50/.test(text)) return 'Seestar S50';
    if (/VESPERA|STELLINA|VAONIS/.test(text)) return 'Vespera / Stellina';
    if (/\bZWO\b|\bASI\s*\d|QHY|ATIK|TOUPTEK|PLAYERONE|MORAVIAN|\bSBIG\b/.test(text)) return 'Dedicated astro camera';
    return null;
  }

  async function readFitsHeader(file, ext) {
    const bytes = await readPrefix(file, 2880 * 24, ext.endsWith('.gz'));
    if (!bytes) return { note: 'compressed' };
    const text = new TextDecoder('latin1').decode(bytes);
    if (!text.startsWith('SIMPLE  =')) return { validFits: false };
    const cards = {};
    for (let i = 0; i + 80 <= text.length; i += 80) {
      const card = text.slice(i, i + 80);
      const key = card.slice(0, 8).trim();
      if (key === 'END') break;
      if (!key || card[8] !== '=') continue;
      if (!(key in cards)) cards[key] = parseCardValue(card.slice(10));
    }
    const header = {
      validFits: cards.SIMPLE === true,
      width: cards.NAXIS1,
      height: cards.NAXIS2,
      naxis: cards.NAXIS,
      naxis3: cards.NAXIS3,
      bitpix: cards.BITPIX,
      bayerpat: cards.BAYERPAT,
      instrument: cards.INSTRUME,
      telescope: cards.TELESCOP,
      object: cards.OBJECT,
      exptime: cards.EXPTIME ?? cards.EXPOSURE,
      filter: cards.FILTER,
      software: cards.SWCREATE || cards.CREATOR || cards.SOFTWARE || cards.PROGRAM || cards.ORIGIN,
      firmware: cards.FIRMWARE,
      dateObs: cards['DATE-OBS'],
      gain: cards.GAIN,
      detectedGear: detectGear(cards),
    };
    for (const k of Object.keys(header)) {
      if (header[k] === undefined || header[k] === null || header[k] === '') delete header[k];
    }
    return header;
  }

  function headerChips(header) {
    const out = [];
    if (!header) return out;
    if (header.validFits === false) {
      out.push(chip("Header didn't parse: that may be the bug", 'warn'));
      return out;
    }
    if (header.note === 'compressed') {
      out.push(chip('Compressed FITS', 'dim'));
      return out;
    }
    if (header.detectedGear) out.push(chip(header.detectedGear, 'gear'));
    else if (header.telescope || header.instrument) out.push(chip(String(header.telescope || header.instrument), 'gear'));
    if (header.width && header.height) out.push(chip(`${header.width} × ${header.height}`));
    const bits = Math.abs(Number(header.bitpix));
    if (bits) out.push(chip(Number(header.bitpix) < 0 ? `${bits}-bit float` : `${bits}-bit`));
    if (header.naxis3 === 3) out.push(chip('Color'));
    else if (header.bayerpat && header.naxis === 2) out.push(chip(`${header.bayerpat} raw`));
    else if (header.naxis === 2) out.push(chip('Mono'));
    if (header.filter) out.push(chip(String(header.filter)));
    const s = Number(header.exptime);
    if (s > 0) out.push(chip(s >= 120 ? `${(s / 60).toFixed(s >= 600 ? 0 : 1)} min` : `${s} s`));
    if (header.object) out.push(chip(String(header.object), 'ok'));
    return out;
  }

  // ---------------- auto-fill ----------------
  function checkChip(groupId, value, badgeId) {
    const input = document.querySelector(`#${groupId} input[value="${CSS.escape(value)}"]`);
    if (!input || input.checked) return;
    input.checked = true;
    if (badgeId) $(badgeId).classList.add('show');
  }

  // Keep manually corrected values when files are added or removed.
  let targetEdited = false;
  const editedGear = new Set();
  $('targetObject').addEventListener('input', () => { targetEdited = true; });
  $('gearChips').addEventListener('change', (event) => editedGear.add(event.target.value));
  function syncHeaders() {
    const headers = validEntries().map(e => e.header).filter(h => h?.validFits);
    const gears = new Set(headers.map(h => h.detectedGear).filter(Boolean));
    for (const input of $('gearChips').querySelectorAll('input')) {
      if (!editedGear.has(input.value) && input.id !== 'gearOther') input.checked = gears.has(input.value);
    }
    $('gearAuto').classList.toggle('show', gears.size > 0);
    const objects = [...new Set(headers.map(h => h.object).filter(Boolean))];
    if (!targetEdited) $('targetObject').value = objects.length === 1 ? String(objects[0]).slice(0,120) : '';
    $('setupNote').textContent = gears.size || objects.length === 1 ? 'From FITS' : 'Optional';
  }

  function detectDevice() {
    const ua = navigator.userAgent;
    if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/iPhone|iPod/.test(ua)) return 'iPhone';
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
    return null;
  }

  function applyDevice() {
    const device = detectDevice();
    if (device) checkChip('deviceChips', device, 'deviceAuto');
  }

  // ---------------- file list ----------------
  const validEntries = () => entries.filter((e) => !e.error);
  const totalBytes = () => validEntries().reduce((sum, e) => sum + e.file.size, 0);

  function validateEntry(entry) {
    if (entry.file.name.length > 200) return 'Shorten the file name to 200 characters';
    if (!entry.ext) return 'Not a supported file type';
    if (entry.file.size <= 0) return 'This file is empty';
    if (entry.file.size > limits.maxFileBytes) return `Over the ${formatBytes(limits.maxFileBytes)} limit`;
    return null;
  }

  function addFiles(fileArray) {
    $('filesError').classList.remove('show');
    let skipped = 0;
    for (const file of fileArray) {
      if (entries.some((e) => e.file.name === file.name && e.file.size === file.size && e.file.lastModified === file.lastModified)) continue;
      if (entries.length >= limits.maxFiles) { skipped += 1; continue; }
      const ext = matchExt(file.name);
      const entry = { id: nextId++, file, ext, kind: kindFor(ext), header: null, headerState: 'none', error: null, thumbUrl: null };
      entry.error = validateEntry(entry);
      if (entry.kind === 'img' && !entry.error && file.size < 40 * 1024 * 1024) entry.thumbUrl = URL.createObjectURL(file);
      entries.push(entry);
      if (entry.kind === 'fits' && !entry.error) {
        entry.headerState = 'reading';
        entry.headerDone = readFitsHeader(file, ext)
          .then((header) => { entry.header = header; entry.headerState = 'done'; if (entries.includes(entry)) syncHeaders(); })
          .catch(() => { entry.headerState = 'failed'; })
          .finally(() => replaceEntry(entry));
      }
      fileList.appendChild(renderEntry(entry));
    }
    if (skipped) {
      showFilesError(`You can send up to ${limits.maxFiles} files at once, so ${skipped} ${skipped === 1 ? 'was' : 'were'} left out. Zipping a session into one .zip works too.`);
    }
    refreshSummary();
  }

  function renderEntry(entry) {
    const li = el('li', `file${entry.error ? ' invalid' : ''}`);
    li.dataset.id = entry.id;

    const thumb = el('div', `thumb ${entry.kind}`);
    if (entry.thumbUrl) {
      const img = el('img');
      img.src = entry.thumbUrl;
      img.alt = '';
      thumb.appendChild(img);
    } else if (entry.kind === 'fits') {
      thumb.textContent = 'FITS';
    } else {
      thumb.textContent = entry.ext ? entry.ext.replace('.', '').toUpperCase().slice(0, 4) : '?';
    }

    const main = el('div', 'file-main');
    const name = el('div', 'file-name', entry.file.name);
    name.title = entry.file.name;
    const meta = el('div', 'file-meta');
    meta.appendChild(chip(formatBytes(entry.file.size), 'dim'));
    if (entry.error) meta.appendChild(chip(entry.error, 'warn'));
    else if (entry.headerState === 'reading') meta.appendChild(chip('Reading header…', 'shimmer'));
    else if (entry.headerState === 'failed') meta.appendChild(chip('Could not read header', 'warn'));
    else if (entry.headerState === 'done') headerChips(entry.header).forEach((c) => meta.appendChild(c));
    else if (entry.kind === 'zip') meta.appendChild(chip('Session archive', 'dim'));
    else if (entry.kind === 'img') meta.appendChild(chip('Screenshot / image', 'dim'));
    main.append(name, meta);

    const remove = el('button', 'remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${entry.file.name}`);
    remove.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    remove.addEventListener('click', () => removeEntry(entry.id));

    li.append(thumb, main, remove);
    return li;
  }

  function replaceEntry(entry) {
    const old = fileList.querySelector(`[data-id="${entry.id}"]`);
    if (!old) return;
    const fresh = renderEntry(entry);
    fresh.style.animation = 'none';
    old.replaceWith(fresh);
  }

  function removeEntry(id) {
    const entry = entries.find((e) => e.id === id);
    if (!entry) return;
    if (entry.thumbUrl) URL.revokeObjectURL(entry.thumbUrl);
    entries = entries.filter((e) => e.id !== id);
    syncHeaders();
    const li = fileList.querySelector(`[data-id="${id}"]`);
    if (li) {
      li.classList.add('leaving');
      setTimeout(() => li.remove(), 210);
    }
    $('filesError').classList.remove('show');
    refreshSummary();
  }

  function showFilesError(msg) {
    const err = $('filesError');
    err.textContent = msg;
    err.classList.add('show');
  }

  function refreshSummary() {
    const valid = validEntries();
    const total = totalBytes();
    const over = total > limits.maxTotalBytes;
    $('totals').classList.toggle('show', entries.length > 0);
    $('totalsCount').innerHTML = `<strong>${valid.length}</strong> of ${limits.maxFiles} files ready`;
    $('totalsSize').innerHTML = over
      ? `<span class="over">${formatBytes(total)}: over the ${formatBytes(limits.maxTotalBytes)} total</span>`
      : `<strong>${formatBytes(total)}</strong> total`;
    dropzone.classList.toggle('compact', entries.length > 0);
    $('chooseText').textContent = entries.length ? 'Add more files' : 'Choose files';
    fileInput.setAttribute('aria-label', $('chooseText').textContent);
    $('dzTitle').textContent = matchMedia('(pointer: coarse)').matches ? 'Add a capture' : 'Drop files here';
    const invalid = entries.length !== valid.length;
    const allowed = valid.length > 0 && !over && !invalid;
    $('fileCountTag').textContent = 'Edit files (' + valid.length + ')';
    $('continueButton').hidden = !entries.length;
    $('continueButton').disabled = !allowed;
    $('continueButton').firstChild.textContent = invalid ? 'Remove unsupported files ' : over ? 'Reduce total size ' : 'Continue ';
    submitButton.disabled = !allowed || !serviceReady;
    $('submitLabel').textContent = serviceReady
      ? 'Send ' + valid.length + (valid.length === 1 ? ' file' : ' files') + ' · ' + formatBytes(total)
      : 'Waiting for connection';
  }

  function goToStep(details) {
    $('filesCard').hidden = details;
    $('detailsCard').hidden = !details;
    const heading = $(details ? 'issueHeading' : 'filesHeading');
    heading.focus({ preventScroll: true });
    if (form.getBoundingClientRect().top < 0 || form.getBoundingClientRect().bottom > innerHeight) {
      form.scrollIntoView({ block: 'start' });
    }
  }

  $('continueButton').addEventListener('click', () => goToStep(true));
  $('editFiles').addEventListener('click', () => goToStep(false));

  // ---------------- drag & drop ----------------
  let dragDepth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e) || form.hidden) return;
    e.preventDefault();
    dragDepth += 1;
    dropzone.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropzone.classList.remove('dragging');
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropzone.classList.remove('dragging');
    if (!form.hidden) {
      addFiles(Array.from(e.dataTransfer.files || []));
      if ($('filesCard').hidden) goToStep(false);
    }
  });

  fileInput.addEventListener('change', () => {
    addFiles(Array.from(fileInput.files || []));
    fileInput.value = '';
  });

  $('gearOther').addEventListener('change', (e) => {
    $('otherGearBox').classList.toggle('open', e.target.checked);
    if (e.target.checked) $('otherGear').focus();
  });
  $('issueChips').addEventListener('change', event => {
    $('issueError').classList.remove('show');
    const sample = $('issueChips').querySelector('input[value="Just a test file / works fine"]');
    if (event.target === sample && sample.checked) {
      for (const issue of $('issueChips').querySelectorAll('input')) issue.checked = issue === sample;
    } else if (event.target !== sample) sample.checked = false;
  });
  $('contactEmail').addEventListener('input', () => $('emailError').classList.remove('show'));

  // ---------------- service health ----------------
  async function checkService() {
    $('reconnect').disabled = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${API}/api/health`, { cache: 'no-store', signal: controller.signal });
      const data = await res.json();
      if (!res.ok || !data.ok || data.storage !== 'r2') throw new Error('not ready');
      limits.maxFileBytes = data.maxFileBytes || limits.maxFileBytes;
      limits.maxTotalBytes = data.maxTotalBytes || limits.maxTotalBytes;
      limits.maxFiles = data.maxFiles || limits.maxFiles;
      $('serviceBanner').classList.remove('show');
      $('dzSub').textContent = `Up to ${limits.maxFiles} files · ${formatBytes(limits.maxFileBytes)} each · ${formatBytes(limits.maxTotalBytes)} total`;
      serviceReady = true;
      entries.forEach((e) => {
        const before = e.error;
        e.error = validateEntry(e);
        if (before !== e.error) replaceEntry(e);
      });
    } catch {
      serviceReady = false;
      showBanner('The uploader is unavailable. Retry or share a link through <a href="../feedback/">Feedback</a>.');
    } finally {
      clearTimeout(timeout);
      $('reconnect').disabled = false;
    }
    refreshSummary();
  }

  $('reconnect').addEventListener('click', checkService);
  window.addEventListener('online', () => { if (!serviceReady) checkService(); });

  // ---------------- upload engine ----------------
  const run = {
    active: false,
    cancelled: false,
    submissionId: null,
    token: null,
    xhrs: new Set(),
    loaded: new Map(), // "fileIndex:part" -> bytes sent for that piece
    totalBytes: 0,
    perFile: new Map(), // fileIndex -> { total, row, bar, state, done }
    parts: new Map(), // fileIndex -> [{ partNumber, etag }]
    samples: [],
    timer: null,
    wakeLock: null,
  };

  class UploadError extends Error {
    constructor(message, { fatal = false, status = 0 } = {}) {
      super(message);
      this.fatal = fatal;
      this.status = status;
    }
  }

  const apiUrl = (path) => `${API}${path}`;
  const sleep = (ms) => new Promise(resolve => {
    const id = setTimeout(done, ms);
    function done() { clearTimeout(id); window.removeEventListener('cancel-transfer', done); resolve(); }
    window.addEventListener('cancel-transfer', done, { once: true });
  });

  async function apiJson(path, body, { token } = {}) {
    let res;
    try {
      res = await fetch(apiUrl(path), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Upload-Token': token } : {}) },
        body: JSON.stringify(body ?? {}),
        signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(45000) : undefined,
      });
    } catch {
      throw new UploadError("Couldn't reach the uploader. Check your connection.");
    }
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON */ }
    if (!res.ok) {
      throw new UploadError(data.error || `Upload server error (${res.status}).`, { status: res.status, fatal: res.status < 500 && res.status !== 429 });
    }
    return data;
  }

  function putBlob(path, blob, key) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      run.xhrs.add(xhr);
      xhr.open('PUT', apiUrl(path));
      xhr.setRequestHeader('X-Upload-Token', run.token);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.responseType = 'json';
      xhr.timeout = 300000;
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) { run.loaded.set(key, e.loaded); scheduleRender(); }
      };
      const fail = (err) => { run.xhrs.delete(xhr); run.loaded.set(key, 0); scheduleRender(); reject(err); };
      xhr.onload = () => {
        const data = xhr.response || {};
        if (xhr.status >= 200 && xhr.status < 300) {
          run.xhrs.delete(xhr);
          run.loaded.set(key, blob.size);
          scheduleRender();
          resolve(data);
        } else {
          const fatal = [400, 401, 403, 404, 410, 413].includes(xhr.status);
          fail(new UploadError(data.error || `Upload failed (${xhr.status}).`, { fatal, status: xhr.status }));
        }
      };
      xhr.onerror = () => fail(new UploadError('Network hiccup.'));
      xhr.ontimeout = () => fail(new UploadError('That piece timed out.'));
      xhr.onabort = () => fail(new UploadError('Cancelled.', { fatal: true }));
      xhr.send(blob);
    });
  }

  function setRetryNote(text) {
    const note = $('retryNote');
    note.textContent = text;
    note.classList.toggle('show', Boolean(text));
  }

  function waitForOnline() {
    if (navigator.onLine !== false) return Promise.resolve();
    setRetryNote("You're offline. The upload picks back up on its own when your connection returns.");
    return new Promise(resolve => {
      function done() {
        window.removeEventListener('online', done);
        window.removeEventListener('cancel-transfer', done);
        resolve();
      }
      window.addEventListener('online', done);
      window.addEventListener('cancel-transfer', done);
    });
  }

  async function withRetry(task) {
    for (let attempt = 1; ; attempt += 1) {
      if (run.cancelled) throw new UploadError('Cancelled.', { fatal: true });
      try {
        const result = await task();
        if (attempt > 1) setRetryNote('');
        return result;
      } catch (err) {
        if (run.cancelled || err.fatal || attempt >= MAX_ATTEMPTS) throw err;
        const wait = Math.min(15000, 1000 * 2 ** (attempt - 1)) + Math.random() * 400;
        setRetryNote(err.status === 429 ? 'The uploader is busy. Retrying shortly…' : `Connection dropped. Resending that piece in ${Math.ceil(wait / 1000)} s (try ${attempt + 1} of ${MAX_ATTEMPTS}).`);
        await waitForOnline();
        if (!run.cancelled) await sleep(wait);
      }
    }
  }

  function buildTasks(initFiles, uploadEntries) {
    const tasks = [];
    for (const f of initFiles) {
      const file = uploadEntries[f.index].file;
      const base = `/api/submissions/${run.submissionId}/files/${f.index}`;
      if (f.mode === 'direct') {
        const key = `${f.index}:d`;
        tasks.push({ fileIndex: f.index, run: () => withRetry(() => putBlob(`${base}/direct`, file, key)) });
        continue;
      }
      run.parts.set(f.index, []);
      for (let p = 1; p <= f.totalParts; p += 1) {
        const start = (p - 1) * f.chunkSizeBytes;
        const blob = file.slice(start, Math.min(file.size, start + f.chunkSizeBytes));
        const key = `${f.index}:${p}`;
        tasks.push({
          fileIndex: f.index,
          run: async () => {
            const data = await withRetry(() => putBlob(`${base}/part?partNumber=${p}`, blob, key));
            run.parts.get(f.index).push({ partNumber: p, etag: data.etag });
          },
        });
      }
    }
    return tasks;
  }

  async function runPool(tasks) {
    let cursor = 0;
    let failure = null;
    const worker = async () => {
      while (!failure && !run.cancelled && cursor < tasks.length) {
        const task = tasks[cursor++];
        try {
          await task.run();
          markFileProgress(task.fileIndex);
        } catch (err) {
          failure = failure || err;
          // Stop the other in-flight pieces; their aborts settle as fatal errors.
          run.xhrs.forEach((x) => x.abort());
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
    if (failure) throw failure;
  }

  // ---------------- progress rendering ----------------
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; renderProgress(); });
  }

  function sentBytes() {
    let sum = 0;
    run.loaded.forEach((v) => { sum += v; });
    return Math.min(sum, run.totalBytes);
  }

  function fileSent(index) {
    let sum = 0;
    const prefix = `${index}:`;
    run.loaded.forEach((v, k) => { if (k.startsWith(prefix)) sum += v; });
    return sum;
  }

  function setRing(fraction) {
    $('ringBar').style.strokeDashoffset = String(477.5 * (1 - Math.max(0, Math.min(1, fraction))));
  }

  function renderProgress() {
    if (!run.active || panel.classList.contains('finishing')) return;
    const sent = sentBytes();
    const frac = run.totalBytes ? sent / run.totalBytes : 0;
    const pct = Math.min(99, Math.floor(frac * 100));
    $('transferProgress').value = pct;
    setRing(frac);
    $('ringPct').innerHTML = `${pct}<small>%</small>`;
    $('statSent').textContent = formatBytes(sent);
    run.perFile.forEach((info, index) => {
      const f = info.total ? Math.min(fileSent(index), info.total) / info.total : 1;
      info.bar.style.width = `${(f * 100).toFixed(1)}%`;
      if (!info.done) info.state.textContent = `${Math.floor(f * 100)}%`;
    });
    document.title = `${pct}% · Uploading to AstroFinish`;
  }

  function markFileProgress(index) {
    const info = run.perFile.get(index);
    if (!info || info.done || fileSent(index) < info.total) return;
    info.done = true;
    info.row.classList.add('done');
    info.state.textContent = 'Sent ✓';
  }

  function tickSpeed() {
    const now = performance.now();
    const sent = sentBytes();
    run.samples.push({ t: now, b: sent });
    while (run.samples.length > 2 && now - run.samples[0].t > 8000) run.samples.shift();
    const first = run.samples[0];
    const dt = (now - first.t) / 1000;
    if (dt < 1.2) return;
    const rate = (sent - first.b) / dt;
    $('statSpeed').textContent = rate > 0 ? `${formatBytes(rate)}/s` : '–';
    $('statEta').textContent = rate > 0 ? formatDuration((run.totalBytes - sent) / rate) : '–';
  }

  function buildProgressList(uploadEntries) {
    const list = $('progressList');
    list.innerHTML = '';
    run.perFile.clear();
    uploadEntries.forEach((entry, index) => {
      const row = renderEntry(entry);
      row.style.animationDelay = `${index * 50}ms`;
      const state = el('span', 'state', '0%');
      const prog = el('div', 'file-progress');
      const bar = el('span');
      prog.appendChild(bar);
      row.append(state, prog);
      list.appendChild(row);
      run.perFile.set(index, { total: entry.file.size, row, bar, state, done: false });
    });
  }

  // ---------------- panel states ----------------
  function showPanel(state) {
    panel.className = `panel show ${state}`;

    $('transferProgress').hidden = !['uploading','finishing'].includes(state);
    $('cancelButton').hidden = state !== 'uploading';
    $('retryButton').hidden = state !== 'failed';
    $('editButton').hidden = state !== 'failed';
    $('anotherButton').hidden = state !== 'success';
  }

  async function acquireWakeLock() {
    try {
      if ('wakeLock' in navigator && (!run.wakeLock || run.wakeLock.released)) {
        run.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch { /* optional nicety */ }
  }

  function releaseWakeLock() {
    try { run.wakeLock?.release(); } catch { /* ignore */ }
    run.wakeLock = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (run.active && document.visibilityState === 'visible') acquireWakeLock();
  });

  window.addEventListener('beforeunload', (e) => {
    if (!run.active) return;
    e.preventDefault();
    e.returnValue = '';
  });

  function collectForm() {
    const checked = (name) => Array.from(form.querySelectorAll(`input[name="${name}"]:checked`)).map((i) => i.value);
    return {
      issueTypes: checked('issue'),
      gear: checked('gear'),
      otherGear: $('gearOther').checked ? $('otherGear').value.trim() : '',
      devices: checked('device'),
      targetObject: $('targetObject').value.trim(),
      appVersion: $('appVersion').value.trim(),
      notes: $('notes').value.trim(),
      contactEmail: $('contactEmail').value.trim(),
      allowRegressionFixture: $('allowFixture').checked,
      source: 'website',
      _honey: $('honey').value,
    };
  }

  function focusError(card) {
    card.querySelector('input')?.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'center' });
  }

  function validate(meta) {
    if (!validEntries().length) { showFilesError('Add at least one file to upload.'); focusError($('filesCard')); return false; }
    if (totalBytes() > limits.maxTotalBytes) { showFilesError(`Together these are over the ${formatBytes(limits.maxTotalBytes)} limit. Remove a file or send it separately.`); focusError($('filesCard')); return false; }
    if (!meta.issueTypes.length) { $('issueError').classList.add('show'); focusError($('issueCard')); return false; }
    if (meta.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(meta.contactEmail)) { $('emailError').classList.add('show'); focusError($('contactCard')); return false; }
    return true;
  }

  let lastMeta = null;

  async function startUpload(meta) {
    if (run.active) return;
    run.active = true;
    submitButton.disabled = true;
    const uploadEntries = validEntries();
    form.hidden = true;

    Object.assign(run, {
      active: true,
      cancelled: false,
      submissionId: null,
      token: null,
      totalBytes: uploadEntries.reduce((s, e) => s + e.file.size, 0),
      samples: [],
    });
    run.loaded.clear();
    run.parts.clear();

    buildProgressList(uploadEntries);
    $('panelTitle').textContent = 'Uploading your files…';
    $('panelLead').textContent = 'If the connection drops, AstroFinish retries the affected parts automatically.';
    $('transferProgress').value = 0;
    $('ringSub').textContent = 'Preparing';
    $('ringPct').innerHTML = '0<small>%</small>';
    $('statSent').textContent = '0 MB';
    $('statSpeed').textContent = '–';
    $('statEta').textContent = '–';
    setRetryNote('');
    setRing(0);
    showPanel('uploading');
    window.scrollTo({ top: Math.max(0, panel.getBoundingClientRect().top + window.scrollY - 16), behavior: 'smooth' });
    panel.focus({ preventScroll: true });
    acquireWakeLock();
    run.timer = setInterval(tickSpeed, 700);

    try {
      // Display progress immediately even if mobile storage is still reading a header.
      await Promise.all(uploadEntries.map(e => e.headerDone).filter(Boolean));
      if (run.cancelled) return;
      meta = collectForm();
      lastMeta = meta;
      const init = await withRetry(() => apiJson('/api/submissions/init', {
        ...meta,
        files: uploadEntries.map((e) => ({
          name: e.file.name,
          size: e.file.size,
          type: e.file.type,
          fitsHeader: e.header && e.header.note !== 'compressed' ? e.header : null,
        })),
      }));
      run.submissionId = init.submissionId;
      run.token = init.uploadToken;
      if (run.cancelled) return;
      $('ringSub').textContent = 'Uploading';

      await runPool(buildTasks(init.files, uploadEntries));
      if (run.cancelled) return;

      showPanel('finishing');
      $('transferProgress').value = 99;
      $('ringSub').textContent = 'Finishing';
      $('panelTitle').textContent = 'Checking your files…';
      $('panelLead').textContent = 'Confirming that every file arrived in full.';
      $('ringPct').innerHTML = '99<small>%</small>';
      $('statEta').textContent = 'a moment';
      setRing(0.995);

      const result = await withRetry(() => apiJson(`/api/submissions/${run.submissionId}/complete`, {
        files: init.files.filter((f) => f.mode === 'multipart').map((f) => ({ index: f.index, parts: run.parts.get(f.index) })),
      }, { token: run.token }));

      if (!result.ok || result.submissionId !== run.submissionId) throw new UploadError('Missing receipt.');
      finishSuccess(result, meta, uploadEntries);
    } catch (err) {
      if (!run.cancelled) finishFailure(err);
    } finally {
      clearInterval(run.timer);
      releaseWakeLock();
      if (run.cancelled) {
        if (run.submissionId && run.token) apiJson('/api/submissions/' + run.submissionId + '/abort', {}, { token: run.token }).catch(() => {});
        $('cancelButton').disabled = false;
        backToForm();
      }
    }
  }

  function finishSuccess(result, meta, uploadEntries) {
    run.active = false;
    document.title = 'Sent! · AstroFinish';
    setRing(1);
    run.perFile.forEach((info) => {
      info.done = true;
      info.row.classList.add('done');
      info.state.textContent = 'Sent ✓';
      info.bar.style.width = '100%';
    });
    showPanel('success');
    $('panelTitle').textContent = 'Files received. Thank you!';
    $('panelLead').textContent = `${uploadEntries.length} ${uploadEntries.length === 1 ? 'file' : 'files'} (${formatBytes(run.totalBytes)}) landed safely in private storage.`;
    $('receiptId').textContent = result.submissionId;
    const next = $('nextUp');
    next.innerHTML = '';
    [
      'Save this ID if you want to follow up through Feedback.',
      meta.contactEmail
        ? `I can reach you at ${meta.contactEmail} if I have questions.`
        : null,
      meta.allowRegressionFixture ? "You allowed a private copy for future testing." : 'Your uploads expire after 60 days.',
    ].filter(Boolean).forEach((t) => next.appendChild(el('li', '', t)));
  }

  function finishFailure(err) {
    run.active = false;
    document.title = 'Upload stopped · AstroFinish';
    showPanel('failed');
    $('ringSub').textContent = 'Stopped';
    $('panelTitle').textContent = "That upload didn't finish";
    const expired = err.status === 410 || err.status === 404;
    $('panelLead').textContent = err.status === 409 ? err.message : expired
      ? 'The upload session timed out. Tap "Try again" to start a fresh one. Your files and answers are still here.'
      : `${err.message || 'Something went wrong.'} Your files and answers are still here. Tap "Try again" to start the upload over.`;
    setRetryNote('');
    if (run.submissionId && run.token) {
      apiJson(`/api/submissions/${run.submissionId}/abort`, {}, { token: run.token }).catch(() => {});
    }
  }

  function cancelUpload() {
    if (!run.active || run.cancelled) return;
    run.cancelled = true;
    run.active = false;
    $('cancelButton').disabled = true;
    $('panelTitle').textContent = 'Canceling upload…';
    window.dispatchEvent(new Event('cancel-transfer'));
    run.xhrs.forEach(x => x.abort());
  }

  function backToForm() {
    panel.className = 'panel';
    form.hidden = false;
    document.title = PAGE_TITLE;
    refreshSummary();
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function resetAll() {
    entries.forEach((e) => e.thumbUrl && URL.revokeObjectURL(e.thumbUrl));
    entries = [];
    fileList.innerHTML = '';
    form.reset();
    $('otherGearBox').classList.remove('open');
    editedGear.clear();
    targetEdited = false;
    syncHeaders();
    $('setupCard').open = false;
    $('detailsCard').hidden = true;
    $('filesCard').hidden = false;
    $('progressList').replaceChildren();
    $('nextUp').replaceChildren();
    $('receiptId').textContent = '';
    run.token = null;
    run.perFile.clear();
    lastMeta = null;
    applyDevice();
    backToForm();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------------- wiring ----------------
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!serviceReady || run.active || $('detailsCard').hidden || submitButton.disabled) return;
    const meta = collectForm();
    if (!validate(meta)) return;
    lastMeta = meta;
    startUpload(meta);
  });

  $('cancelButton').addEventListener('click', cancelUpload);
  $('retryButton').addEventListener('click', () => { if (lastMeta) startUpload(lastMeta); });
  $('editButton').addEventListener('click', backToForm);
  $('anotherButton').addEventListener('click', resetAll);
  $('copyId').addEventListener('click', async () => {
    const btn = $('copyId');
    try { await navigator.clipboard.writeText($('receiptId').textContent); btn.textContent = 'Copied ✓'; }
    catch { btn.textContent = 'Press & hold to copy'; }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1800);
  });

  applyDevice();
  refreshSummary();
  checkService();
})();
