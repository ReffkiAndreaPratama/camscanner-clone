'use strict';

/* CamScan Clone - pemindai dokumen di browser.
   Semua pemrosesan gambar dilakukan lokal: crop perspektif, filter, ekspor PDF. */

// ---------------------------------------------------------------- helpers
const $ = (selector) => document.querySelector(selector);

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

function nextTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function imageDataToCanvas(imageData) {
  const canvas = makeCanvas(imageData.width, imageData.height);
  canvas.getContext('2d').putImageData(imageData, 0, 0);
  return canvas;
}

// ---------------------------------------------------------------- konstanta
const MAX_SOURCE_DIM = 3200;   // batas resolusi sumber (hemat memori)
const PREVIEW_MAX_DIM = 1400;  // resolusi pratinjau
const EXPORT_MAX_DIM = 3000;   // resolusi saat ekspor PDF
const THUMB_MAX_DIM = 120;     // resolusi thumbnail
const A4 = [595.28, 841.89];   // ukuran halaman PDF (poin)

// ---------------------------------------------------------------- engine publik: OpenCV.js + jscanify
let scannerLibsPromise = null;
let scannerReady = false;
let jscanifyScanner = null;

function loadScannerLibs() {
  if (scannerLibsPromise) return scannerLibsPromise;
  scannerLibsPromise = new Promise((resolve) => {
    const loadScript = (src) => new Promise((done) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => done(true);
      script.onerror = () => done(false);
      document.head.appendChild(script);
    });
    (async () => {
      if (!(await loadScript('vendor/opencv.js'))) return resolve(false);
      if (!(await waitForOpenCv())) return resolve(false);
      if (!(await loadScript('vendor/jscanify.min.js'))) return resolve(false);
      if (typeof window.jscanify !== 'function') return resolve(false);
      jscanifyScanner = new window.jscanify();
      scannerReady = true;
      resolve(true);
    })();
  });
  return scannerLibsPromise;
}

function waitForOpenCv() {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (typeof cv === 'undefined') {
        if (Date.now() - started > 60000) return resolve(false);
        setTimeout(check, 100);
        return;
      }
      if (cv.Mat) return resolve(true);
      if (typeof cv.then === 'function') {
        cv.then((module) => {
          window.cv = module;
          resolve(true);
        });
        return;
      }
      cv.onRuntimeInitialized = () => resolve(true);
    };
    check();
  });
}

function updateEngineBadge() {
  const badge = $('#cameraEngine');
  if (!badge) return;
  badge.textContent = scannerReady
    ? 'Deteksi otomatis aktif'
    : scannerLibsPromise
      ? 'Memuat engine…'
      : 'Engine belum dimuat';
}


// ---------------------------------------------------------------- state
const state = {
  pages: [],      // { id, name, source: canvas, corners: [[x,y]x4], filter, brightness, contrast }
  activeId: null,
  preview: false,
  seq: 1,
  zoom: 1,
  panX: 0,
  panY: 0,
  ocrLang: 'ind+eng',
  showBoxes: false,
};

// Riwayat undo/redo berupa snapshot halaman (maksimal 10 langkah).
const undoStack = [];
const redoStack = [];
const HISTORY_LIMIT = 10;

function takeSnapshot() {
  return {
    pages: state.pages.map((page) => ({
      id: page.id,
      name: page.name,
      source: page.source.toDataURL('image/png'),
      corners: page.corners.map(([x, y]) => [x, y]),
      filter: page.filter,
      brightness: page.brightness,
      contrast: page.contrast,
      shadow: page.shadow,
      ocrText: page.ocrText,
      ocrWords: page.ocrWords,
      ocrBoxes: page.ocrBoxes,
      ocrBoxSize: page.ocrBoxSize,
    })),
    activeId: state.activeId,
  };
}

function recordHistory() {
  undoStack.push(takeSnapshot());
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  redoStack.length = 0;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const undo = $('#btnUndo');
  const redo = $('#btnRedo');
  if (undo) undo.disabled = undoStack.length === 0;
  if (redo) redo.disabled = redoStack.length === 0;
}

async function restoreSnapshot(snapshot) {
  const pages = [];
  for (const item of snapshot.pages) {
    const image = new Image();
    await new Promise((resolve) => {
      image.onload = resolve;
      image.onerror = resolve;
      image.src = item.source;
      if (image.complete && image.naturalWidth) resolve();
    });
    const source = makeCanvas(image.naturalWidth || 1, image.naturalHeight || 1);
    source.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0);
    pages.push({ ...item, source });
  }
  state.pages = pages;
  state.activeId = snapshot.activeId;
  if (!activePage() && pages.length) state.activeId = pages[pages.length - 1].id;
  state.preview = false;
  resetView();
  renderAll();
}

async function undo() {
  if (!undoStack.length) return;
  redoStack.push(takeSnapshot());
  const snapshot = undoStack.pop();
  await restoreSnapshot(snapshot);
  updateHistoryButtons();
  setStatus('Perubahan diurungkan.');
}

async function redo() {
  if (!redoStack.length) return;
  undoStack.push(takeSnapshot());
  const snapshot = redoStack.pop();
  await restoreSnapshot(snapshot);
  updateHistoryButtons();
  setStatus('Perubahan diulang.');
}

const canvas = $('#canvas');
const canvasCtx = canvas.getContext('2d');
const stage = $('#stage');
let view = { scale: 1 };
let drag = null;
let drawQueued = false;
let previewCache = { pageId: null, key: '', data: null };

function resetView() {
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  applyCanvasTransform();
}

function applyCanvasTransform() {
  canvas.style.transformOrigin = 'center center';
  canvas.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  const label = $('#zoomLabel');
  if (label) label.textContent = `${Math.round(state.zoom * 100)}%`;
}

function setZoom(nextZoom, anchorX, anchorY) {
  if (!activePage() || canvas.hidden) return;
  const newZoom = clamp(nextZoom, 0.5, 4);
  const stageRect = stage.getBoundingClientRect();
  const oldRect = canvas.getBoundingClientRect();
  const fx = anchorX == null ? 0.5 : clamp((anchorX - oldRect.left) / oldRect.width, 0, 1);
  const fy = anchorY == null ? 0.5 : clamp((anchorY - oldRect.top) / oldRect.height, 0, 1);
  const layoutW = canvas.offsetWidth;
  const layoutH = canvas.offsetHeight;
  const targetLeft = (anchorX == null ? stageRect.left + stageRect.width / 2 : anchorX) - fx * layoutW * newZoom;
  const targetTop = (anchorY == null ? stageRect.top + stageRect.height / 2 : anchorY) - fy * layoutH * newZoom;
  state.panX = targetLeft - stageRect.left - canvas.offsetLeft - (layoutW / 2) * (1 - newZoom);
  state.panY = targetTop - stageRect.top - canvas.offsetTop - (layoutH / 2) * (1 - newZoom);
  state.zoom = newZoom;
  applyCanvasTransform();
}

stage.addEventListener('wheel', (event) => {
  if (canvas.hidden || !activePage()) return;
  event.preventDefault();
  const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
  setZoom(state.zoom * factor, event.clientX, event.clientY);
}, { passive: false });

function activePage() {
  return state.pages.find((page) => page.id === state.activeId) || null;
}

function pageIndex(page) {
  return state.pages.indexOf(page);
}

// ---------------------------------------------------------------- tambah gambar
async function addFiles(fileList) {
  const files = [...fileList].filter((file) => file.type.startsWith('image/'));
  if (!files.length) return;
  if (state.pages.length) recordHistory();
  for (const file of files) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      continue;
    }
    const scale = Math.min(1, MAX_SOURCE_DIM / Math.max(bitmap.width, bitmap.height));
    const source = makeCanvas(bitmap.width * scale, bitmap.height * scale);
    source.getContext('2d', { willReadFrequently: true }).drawImage(bitmap, 0, 0, source.width, source.height);
    bitmap.close?.();
    const detected = detectDocumentCorners(source);
    const page = {
      id: state.seq++,
      name: file.name || `Halaman ${state.pages.length + 1}`,
      source,
      corners: detected || defaultCorners(source.width, source.height, 0.06),
      filter: 'magic',
      brightness: 0,
      contrast: 0,
      shadow: true,
      ocrText: '',
      ocrWords: 0,
    };
    state.pages.push(page);
    state.activeId = page.id;
    resetView();
  }
  state.preview = false;
  renderAll();
}

function defaultCorners(width, height, ratio) {
  const margin = Math.round(Math.min(width, height) * ratio);
  return [
    [margin, margin],
    [width - margin, margin],
    [width - margin, height - margin],
    [margin, height - margin],
  ];
}

const FILTER_LABELS = { original: 'Asli', magic: 'Magic', gray: 'Abu-abu', bw: 'Hitam/Putih', sharpen: 'Perjelas' };

function iconMarkup(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

// ---------------------------------------------------------------- daftar halaman
function renderPageList() {
  const list = $('#pageList');
  list.textContent = '';
  $('#emptyHint').hidden = state.pages.length > 0;
  const counter = $('#pageCount');
  if (counter) counter.textContent = String(state.pages.length);

  state.pages.forEach((page, index) => {
    const item = document.createElement('li');
    item.className = 'page-item' + (page.id === state.activeId ? ' active' : '');
    item.dataset.id = String(page.id);

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'thumb-wrap';
    const thumb = document.createElement('canvas');
    thumb.className = 'thumb';
    drawThumb(thumb, page);
    const badge = document.createElement('span');
    badge.className = 'thumb-num';
    badge.textContent = String(index + 1);
    thumbWrap.append(thumb, badge);
    item.appendChild(thumbWrap);

    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = page.name;
    name.title = page.name;
    const sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = page.ocrText
      ? `${FILTER_LABELS[page.filter] || page.filter} · ${page.ocrWords} kata`
      : (FILTER_LABELS[page.filter] || page.filter);
    meta.append(name, sub);
    item.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'page-actions';
    for (const [action, icon, title] of [
      ['up', 'up', 'Naikkan'],
      ['dup', 'copy', 'Duplikat'],
      ['down', 'down', 'Turunkan'],
      ['del', 'trash', 'Hapus'],
    ]) {
      const button = document.createElement('button');
      button.className = 'mini';
      button.dataset.act = action;
      button.innerHTML = iconMarkup(icon);
      button.title = title;
      actions.appendChild(button);
    }
    item.appendChild(actions);
    list.appendChild(item);
  });
}

function drawThumb(thumbCanvas, page) {
  const processed = processPage(page, THUMB_MAX_DIM);
  if (!processed) {
    thumbCanvas.width = 44;
    thumbCanvas.height = 56;
    const ctx = thumbCanvas.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, 44, 56);
    return;
  }
  thumbCanvas.width = processed.width;
  thumbCanvas.height = processed.height;
  thumbCanvas.getContext('2d').putImageData(processed, 0, 0);
}

// ---------------------------------------------------------------- editor
function layoutCanvas(imageWidth, imageHeight, scale) {
  const dispW = Math.max(1, Math.round(imageWidth * scale));
  const dispH = Math.max(1, Math.round(imageHeight * scale));
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(dispW * dpr);
  canvas.height = Math.round(dispH * dpr);
  canvas.style.width = `${dispW}px`;
  canvas.style.height = `${dispH}px`;
  canvasCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  view = { scale };
  return { dispW, dispH };
}

function getPreview(page) {
  const key = [
    page.corners.map((corner) => corner.join(',')).join(';'),
    page.filter,
    page.brightness,
    page.contrast,
    page.shadow,
    `${page.source.width}x${page.source.height}`,
  ].join('|');
  if (previewCache.pageId === page.id && previewCache.key === key) return previewCache.data;
  const data = processPage(page, PREVIEW_MAX_DIM);
  previewCache = { pageId: page.id, key, data };
  return data;
}

function drawEditor() {
  const page = activePage();
  if (!page) {
    canvas.hidden = true;
    $('#stageEmpty').hidden = false;
    view = { scale: 1 };
    setStatus('');
    return;
  }
  $('#stageEmpty').hidden = true;
  canvas.hidden = false;

  const rect = stage.getBoundingClientRect();
  const availW = Math.max(80, rect.width - 64);
  const availH = Math.max(80, rect.height - 64);

  if (state.preview) {
    const processed = getPreview(page);
    if (processed) {
      const pc = imageDataToCanvas(processed);
      const scale = Math.min(availW / pc.width, availH / pc.height);
      const { dispW, dispH } = layoutCanvas(pc.width, pc.height, scale);
      applyCanvasTransform();
      canvasCtx.drawImage(pc, 0, 0, dispW, dispH);
      if (state.showBoxes && page.ocrBoxes && page.ocrBoxes.length && page.ocrBoxSize) {
        const sx = dispW / page.ocrBoxSize[0];
        const sy = dispH / page.ocrBoxSize[1];
        canvasCtx.save();
        canvasCtx.strokeStyle = '#facc15';
        canvasCtx.lineWidth = 1.5;
        canvasCtx.fillStyle = 'rgba(250, 204, 21, .18)';
        for (const box of page.ocrBoxes) {
          if (!box) continue;
          const x = box.x0 * sx;
          const y = box.y0 * sy;
          const w = (box.x1 - box.x0) * sx;
          const h = (box.y1 - box.y0) * sy;
          canvasCtx.fillRect(x, y, w, h);
          canvasCtx.strokeRect(x, y, w, h);
        }
        canvasCtx.restore();
      }
      setStatus(`Pratinjau halaman ${pageIndex(page) + 1}/${state.pages.length} · ${FILTER_LABELS[page.filter] || page.filter} · ${processed.width}×${processed.height} px`);
    } else {
      const { dispW, dispH } = layoutCanvas(480, 140, 1);
      applyCanvasTransform();
      canvasCtx.fillStyle = '#f8fafc';
      canvasCtx.fillRect(0, 0, dispW, dispH);
      canvasCtx.fillStyle = '#ef4444';
      canvasCtx.font = '600 15px "Segoe UI", sans-serif';
      canvasCtx.textAlign = 'center';
      canvasCtx.fillText('Crop tidak valid: sudut saling bersilangan.', dispW / 2, 66);
      canvasCtx.fillText('Atur ulang sudut, lalu coba lagi.', dispW / 2, 92);
      setStatus('Crop tidak valid.');
    }
    return;
  }

  const scale = Math.min(availW / page.source.width, availH / page.source.height);
  const { dispW, dispH } = layoutCanvas(page.source.width, page.source.height, scale);
  applyCanvasTransform();
  canvasCtx.drawImage(page.source, 0, 0, dispW, dispH);

  const valid = quadIsConvex(page.corners);
  const stroke = valid ? '#2563eb' : '#dc2626';
  const points = page.corners.map(([x, y]) => [x * scale, y * scale]);

  canvasCtx.save();
  canvasCtx.beginPath();
  canvasCtx.rect(0, 0, dispW, dispH);
  canvasCtx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < 4; i++) canvasCtx.lineTo(points[i][0], points[i][1]);
  canvasCtx.closePath();
  canvasCtx.fillStyle = 'rgba(11, 15, 26, .35)';
  canvasCtx.fill('evenodd');
  canvasCtx.restore();

  canvasCtx.beginPath();
  canvasCtx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < 4; i++) canvasCtx.lineTo(points[i][0], points[i][1]);
  canvasCtx.closePath();
  canvasCtx.lineWidth = 2;
  canvasCtx.strokeStyle = stroke;
  canvasCtx.stroke();

  for (const [x, y] of points) {
    canvasCtx.beginPath();
    canvasCtx.arc(x, y, 9, 0, Math.PI * 2);
    canvasCtx.fillStyle = '#ffffff';
    canvasCtx.fill();
    canvasCtx.lineWidth = 2.5;
    canvasCtx.strokeStyle = stroke;
    canvasCtx.stroke();
  }

  setStatus(`Halaman ${pageIndex(page) + 1}/${state.pages.length} · seret bulatan untuk mengatur sudut crop`);
}

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  const scale = view.scale * state.zoom;
  return {
    x: (event.clientX - rect.left) / scale,
    y: (event.clientY - rect.top) / scale,
    clientX: event.clientX,
    clientY: event.clientY,
  };
}

canvas.addEventListener('pointerdown', (event) => {
  if (!activePage()) return;
  const point = canvasPoint(event);
  const page = activePage();
  let best = -1;

  if (!state.preview) {
    let bestDistance = 26 / (view.scale * state.zoom);
    page.corners.forEach(([cornerX, cornerY], index) => {
      const distance = Math.hypot(cornerX - point.x, cornerY - point.y);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = index;
      }
    });
  }

  if (best >= 0) recordHistory();
  drag = best >= 0
    ? { type: 'corner', pageId: page.id, index: best }
    : { type: 'pan', clientX: event.clientX, clientY: event.clientY };
  canvas.setPointerCapture(event.pointerId);
  event.preventDefault();
});

canvas.addEventListener('pointermove', (event) => {
  if (!drag) return;
  if (drag.type === 'pan') {
    state.panX += event.clientX - drag.clientX;
    state.panY += event.clientY - drag.clientY;
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    applyCanvasTransform();
    return;
  }
  const page = state.pages.find((candidate) => candidate.id === drag.pageId);
  if (!page) return;
  const point = canvasPoint(event);
  page.corners[drag.index] = [
    Math.round(clamp(point.x, 0, page.source.width)),
    Math.round(clamp(point.y, 0, page.source.height)),
  ];
  drawEditor();
});

function endDrag(event) {
  if (!drag) return;
  const wasCorner = drag.type === 'corner';
  drag = null;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  if (wasCorner) renderPageList();
}

canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

// ---------------------------------------------------------------- putar gambar
function rotateActive(direction) {
  const page = activePage();
  if (!page) return;
  recordHistory();
  const source = page.source;
  const rotated = makeCanvas(source.height, source.width);
  const ctx = rotated.getContext('2d', { willReadFrequently: true });
  if (direction > 0) {
    ctx.translate(rotated.width, 0);
    ctx.rotate(Math.PI / 2);
  } else {
    ctx.translate(0, rotated.height);
    ctx.rotate(-Math.PI / 2);
  }
  ctx.drawImage(source, 0, 0);
  page.source = rotated;
  page.corners = defaultCorners(rotated.width, rotated.height, 0.03);
  state.preview = false;
  renderAll();
}

// ---------------------------------------------------------------- deteksi tepi otomatis
function detectDocumentCorners(source) {
  const viaEngine = detectWithJscanify(source);
  if (viaEngine) return viaEngine;
  return detectDocumentCornersHeuristic(source);
}

function detectWithJscanify(source) {
  if (!scannerReady || !jscanifyScanner) return null;
  let mat = null;
  let contour = null;
  try {
    mat = cv.imread(source);
    contour = jscanifyScanner.findPaperContour(mat);
    if (!contour) return null;
    const { topLeftCorner, topRightCorner, bottomRightCorner, bottomLeftCorner } = jscanifyScanner.getCornerPoints(contour);
    const points = [topLeftCorner, topRightCorner, bottomRightCorner, bottomLeftCorner].filter(Boolean).map((point) => [point.x, point.y]);
    if (points.length !== 4) return null;
    // jscanify memakai konvensi sumbu-y OpenCV (y ke atas), jadi urutkan lagi
    // berdasarkan posisi layar: [kiri-atas, kanan-atas, kanan-bawah, kiri-bawah].
    const quad = orderQuadPoints(points).map(([x, y]) => [
      Math.round(clamp(x, 0, source.width)),
      Math.round(clamp(y, 0, source.height)),
    ]);
    if (!quadIsConvex(quad)) return null;
    if (polygonArea(quad) < source.width * source.height * 0.08) return null;
    return quad;
  } catch {
    return null;
  } finally {
    if (contour) contour.delete();
    if (mat) mat.delete();
  }
}

function orderQuadPoints(points) {
  const sums = points.map(([x, y]) => x + y);
  const diffs = points.map(([x, y]) => x - y);
  return [
    points[sums.indexOf(Math.min(...sums))],       // kiri-atas
    points[diffs.indexOf(Math.max(...diffs))],     // kanan-atas
    points[sums.indexOf(Math.max(...sums))],       // kanan-bawah
    points[diffs.indexOf(Math.min(...diffs))],     // kiri-bawah
  ];
}

function detectDocumentCornersHeuristic(source) {
  const MAX_DIM = 320;
  const scale = Math.min(1, MAX_DIM / Math.max(source.width, source.height));
  const width = Math.max(2, Math.round(source.width * scale));
  const height = Math.max(2, Math.round(source.height * scale));
  const small = makeCanvas(width, height);
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);

  let gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  gray = boxBlurSeparable(gray, width, height, 1);

  const hist = new Uint32Array(256);
  for (let p = 0; p < gray.length; p++) hist[clamp(Math.round(gray[p]), 0, 255)]++;
  const threshold = otsuThreshold(hist, gray.length);

  const mask = new Uint8Array(width * height);
  for (let p = 0; p < gray.length; p++) mask[p] = gray[p] > threshold ? 1 : 0;

  const component = largestComponent(mask, width, height);
  if (!component || component.length < width * height * 0.1) return null;

  let topLeft = null;
  let topRight = null;
  let bottomRight = null;
  let bottomLeft = null;
  let minSum = Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;
  let maxDiff = -Infinity;
  for (const index of component) {
    const x = index % width;
    const y = (index / width) | 0;
    const sum = x + y;
    const diff = x - y;
    if (sum < minSum) { minSum = sum; topLeft = [x, y]; }
    if (sum > maxSum) { maxSum = sum; bottomRight = [x, y]; }
    if (diff > maxDiff) { maxDiff = diff; topRight = [x, y]; }
    if (diff < minDiff) { minDiff = diff; bottomLeft = [x, y]; }
  }
  if (!topLeft || !topRight || !bottomRight || !bottomLeft) return null;

  const corners = [topLeft, topRight, bottomRight, bottomLeft].map(([x, y]) => [
    Math.round(clamp(x / scale, 0, source.width)),
    Math.round(clamp(y / scale, 0, source.height)),
  ]);
  if (!quadIsConvex(corners)) return null;
  if (polygonArea(corners) < source.width * source.height * 0.08) return null;
  return corners;
}

function polygonArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

function largestComponent(mask, width, height) {
  const seen = new Uint8Array(width * height);
  const stack = [];
  let best = null;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const pixels = [];
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const index = stack.pop();
      pixels.push(index);
      const x = index % width;
      const y = (index / width) | 0;
      if (x > 0) { const n = index - 1; if (mask[n] && !seen[n]) { seen[n] = 1; stack.push(n); } }
      if (x < width - 1) { const n = index + 1; if (mask[n] && !seen[n]) { seen[n] = 1; stack.push(n); } }
      if (y > 0) { const n = index - width; if (mask[n] && !seen[n]) { seen[n] = 1; stack.push(n); } }
      if (y < height - 1) { const n = index + width; if (mask[n] && !seen[n]) { seen[n] = 1; stack.push(n); } }
    }
    if (!best || pixels.length > best.length) best = pixels;
  }
  return best;
}

// ---------------------------------------------------------------- pemrosesan
function processPage(page, maxDim) {
  const warped = warpPerspective(page.source, page.corners, maxDim);
  if (!warped) return null;
  return applyFilter(warped, page.filter, page.brightness, page.contrast, page.shadow);
}

function quadIsConvex(corners) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-6) continue;
    const current = Math.sign(cross);
    if (sign === 0) sign = current;
    else if (current !== sign) return false;
  }
  return true;
}

function warpPerspective(source, corners, maxDim) {
  if (!quadIsConvex(corners)) return null;
  const sourceWidth = source.width;
  const sourceHeight = source.height;
  const [tl, tr, br, bl] = corners;
  const widthTop = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]);
  const widthBottom = Math.hypot(br[0] - bl[0], br[1] - bl[1]);
  const heightLeft = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  const heightRight = Math.hypot(br[0] - tr[0], br[1] - tr[1]);
  let outW = Math.round(Math.max(widthTop, widthBottom));
  let outH = Math.round(Math.max(heightLeft, heightRight));
  if (outW < 2 || outH < 2) return null;
  const scale = Math.min(1, maxDim / Math.max(outW, outH));
  outW = Math.max(1, Math.round(outW * scale));
  outH = Math.max(1, Math.round(outH * scale));

  const homography = solveHomography(
    [[0, 0], [outW, 0], [outW, outH], [0, outH]],
    [tl, tr, br, bl],
  );
  if (!homography) return null;
  const h = homography;

  const sourceData = source.getContext('2d').getImageData(0, 0, sourceWidth, sourceHeight).data;
  const output = new ImageData(outW, outH);
  const out = output.data;

  for (let y = 0; y < outH; y++) {
    const h0y = h[1] * y + h[2];
    const h3y = h[4] * y + h[5];
    const h6y = h[7] * y + 1;
    for (let x = 0; x < outW; x++) {
      const denom = h[6] * x + h6y;
      const sx = (h[0] * x + h0y) / denom;
      const sy = (h[3] * x + h3y) / denom;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const xa = clamp(x0, 0, sourceWidth - 1);
      const ya = clamp(y0, 0, sourceHeight - 1);
      const xb = clamp(x0 + 1, 0, sourceWidth - 1);
      const yb = clamp(y0 + 1, 0, sourceHeight - 1);
      const i00 = (ya * sourceWidth + xa) * 4;
      const i10 = (ya * sourceWidth + xb) * 4;
      const i01 = (yb * sourceWidth + xa) * 4;
      const i11 = (yb * sourceWidth + xb) * 4;
      const o = (y * outW + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = sourceData[i00 + c] + (sourceData[i10 + c] - sourceData[i00 + c]) * fx;
        const bottom = sourceData[i01 + c] + (sourceData[i11 + c] - sourceData[i01 + c]) * fx;
        out[o + c] = top + (bottom - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return output;
}

function solveHomography(from, to) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i];
    const [X, Y] = to[i];
    A.push([x, y, 1, 0, 0, 0, -X * x, -X * y]);
    b.push(X);
    A.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]);
    b.push(Y);
  }
  const solution = solveLinear(A, b);
  return solution ? [...solution, 1] : null;
}

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [M[pivot], M[col]] = [M[col], M[pivot]];
    const pivotValue = M[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = M[row][col] / pivotValue;
      if (!factor) continue;
      for (let c = col; c <= n; c++) M[row][c] -= factor * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let acc = M[row][n];
    for (let c = row + 1; c < n; c++) acc -= M[row][c] * x[c];
    x[row] = acc / M[row][row];
  }
  return x;
}

// ---------------------------------------------------------------- filter
function applyFilter(imageData, filter, brightness, contrast, shadow) {
  const { data, width, height } = imageData;
  const length = data.length;
  const bright = brightness * 2.55;
  const contrastFactor = contrast === 0 ? 1 : (259 * (contrast + 255)) / (255 * (259 - contrast));
  const adjust = (value) => clamp((value - 128) * contrastFactor + 128 + bright, 0, 255);

  if (filter === 'original') {
    if (bright === 0 && contrastFactor === 1) return imageData;
    for (let i = 0; i < length; i += 4) {
      data[i] = adjust(data[i]);
      data[i + 1] = adjust(data[i + 1]);
      data[i + 2] = adjust(data[i + 2]);
    }
    return imageData;
  }

  let lum = luminance(data);
  if (shadow) lum = flattenShadows(lum, width, height);

  if (filter === 'magic' || filter === 'sharpen') {
    if (shadow) {
      for (let i = 0, p = 0; i < length; i += 4, p++) {
        const base = Math.max(1, luminancePixel(data, i));
        const gain = lum[p] / base;
        data[i] = clamp(data[i] * gain, 0, 255);
        data[i + 1] = clamp(data[i + 1] * gain, 0, 255);
        data[i + 2] = clamp(data[i + 2] * gain, 0, 255);
      }
    }
    magicStretch(data, length);
    if (filter === 'sharpen') {
      const blurred = boxBlurSeparable(lum, width, height, 2);
      for (let i = 0, p = 0; i < length; i += 4, p++) {
        const detail = (lum[p] - blurred[p]) * 0.9;
        data[i] = adjust(clamp(data[i] + detail, 0, 255));
        data[i + 1] = adjust(clamp(data[i + 1] + detail, 0, 255));
        data[i + 2] = adjust(clamp(data[i + 2] + detail, 0, 255));
      }
    } else {
      for (let i = 0; i < length; i += 4) {
        data[i] = adjust(data[i]);
        data[i + 1] = adjust(data[i + 1]);
        data[i + 2] = adjust(data[i + 2]);
      }
    }
    return imageData;
  }

  // 'gray' dan 'bw' memakai luminance yang sudah dihitung
  if (filter === 'bw') blur3x3(lum, width, height);

  const hist = new Uint32Array(256);
  for (let p = 0; p < lum.length; p++) hist[clamp(Math.round(lum[p]), 0, 255)]++;
  const low = percentileFromHist(hist, lum.length, 0.02);
  const high = percentileFromHist(hist, lum.length, 0.98);
  const span = Math.max(1, high - low);
  for (let p = 0; p < lum.length; p++) {
    lum[p] = adjust(((lum[p] - low) * 255) / span);
  }

  if (filter === 'bw') {
    const hist2 = new Uint32Array(256);
    for (let p = 0; p < lum.length; p++) hist2[clamp(Math.round(lum[p]), 0, 255)]++;
    const threshold = otsuThreshold(hist2, lum.length);
    for (let i = 0, p = 0; i < length; i += 4, p++) {
      const value = lum[p] > threshold ? 255 : 0;
      data[i] = data[i + 1] = data[i + 2] = value;
    }
  } else {
    for (let i = 0, p = 0; i < length; i += 4, p++) {
      data[i] = data[i + 1] = data[i + 2] = lum[p];
    }
  }
  return imageData;
}

function luminance(data) {
  const lum = new Float32Array(data.length / 4);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    lum[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return lum;
}

function luminancePixel(data, i) {
  return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
}

function magicStretch(data, length) {
  const pixels = length / 4;
  const low = [0, 0, 0];
  const high = [255, 255, 255];
  for (let c = 0; c < 3; c++) {
    const hist = new Uint32Array(256);
    for (let i = c; i < length; i += 4) hist[data[i]]++;
    low[c] = percentileFromHist(hist, pixels, 0.02);
    high[c] = percentileFromHist(hist, pixels, 0.98);
  }
  for (let i = 0; i < length; i += 4) {
    for (let c = 0; c < 3; c++) {
      // Kalau rentangnya nyaris nol (misal halaman sudah seragam 255),
      // jangan diregangkan — kalau tidak semua piksel jadi hitam.
      if (high[c] - low[c] < 12) continue;
      data[i + c] = clamp(((data[i + c] - low[c]) * 255) / (high[c] - low[c]), 0, 255);
    }
  }
}

function flattenShadows(values, width, height) {
  const radius = Math.max(8, Math.round(Math.min(width, height) / 12));
  const background = boxBlurSeparable(values, width, height, radius);
  const out = new Float32Array(values.length);
  for (let p = 0; p < values.length; p++) {
    // Batasi gain supaya halaman terang tidak seluruhnya jenuh (clamp ke 255),
    // jika tidak perenggan warna berikutnya bisa menghasilkan gambar hitam.
    const gain = Math.min(1.45, 205 / Math.max(45, background[p]));
    out[p] = Math.min(250, values[p] * gain);
  }
  return out;
}

function boxBlurSeparable(values, width, height, radius) {
  const horizontal = new Float32Array(values.length);
  const out = new Float32Array(values.length);
  const diameter = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += values[row + clamp(x, 0, width - 1)];
    for (let x = 0; x < width; x++) {
      horizontal[row + x] = sum / diameter;
      sum += values[row + clamp(x + radius + 1, 0, width - 1)] - values[row + clamp(x - radius, 0, width - 1)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += horizontal[clamp(y, 0, height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      out[y * width + x] = sum / diameter;
      sum += horizontal[clamp(y + radius + 1, 0, height - 1) * width + x] - horizontal[clamp(y - radius, 0, height - 1) * width + x];
    }
  }
  return out;
}

function blur3x3(values, width, height) {
  const copy = values.slice();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          sum += copy[yy * width + xx];
          count++;
        }
      }
      values[y * width + x] = sum / count;
    }
  }
}

function percentileFromHist(hist, total, fraction) {
  const target = total * fraction;
  let accumulated = 0;
  for (let value = 0; value < 256; value++) {
    accumulated += hist[value];
    if (accumulated >= target) return value;
  }
  return 255;
}

function otsuThreshold(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumBackground = 0;
  let weightBackground = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    weightBackground += hist[t];
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;
    sumBackground += t * hist[t];
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const between = weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

// ---------------------------------------------------------------- ekspor PDF
function buildPdf(images) {
  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let length = 0;

  const push = (part) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (number, body, stream) => {
    offsets[number] = length;
    push(`${number} 0 obj\n${body}\n`);
    if (stream) {
      push('stream\n');
      push(stream);
      push('\nendstream\n');
    }
    push('endobj\n');
  };

  push('%PDF-1.4\n');
  const count = images.length;
  const kids = images.map((_, index) => `${3 + index * 3} 0 R`).join(' ');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);

  images.forEach((image, index) => {
    const pageNumber = 3 + index * 3;
    const contentNumber = pageNumber + 1;
    const imageNumber = pageNumber + 2;

    const [pageW, pageH] = image.width >= image.height ? [A4[1], A4[0]] : A4;
    const scale = Math.min(pageW / image.width, pageH / image.height);
    const drawW = image.width * scale;
    const drawH = image.height * scale;
    const offsetX = (pageW - drawW) / 2;
    const offsetY = (pageH - drawH) / 2;

    object(
      pageNumber,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] ` +
        `/Resources << /XObject << /Im0 ${imageNumber} 0 R >> /ProcSet [/PDF /ImageC] >> ` +
        `/Contents ${contentNumber} 0 R >>`,
    );
    const content = `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${offsetX.toFixed(2)} ${offsetY.toFixed(2)} cm\n/Im0 Do\nQ\n`;
    const contentBytes = encoder.encode(content);
    object(contentNumber, `<< /Length ${contentBytes.length} >>`, contentBytes);
    object(
      imageNumber,
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.jpeg.length} >>`,
      image.jpeg,
    );
  });

  const maxObject = 2 + count * 3;
  const xrefOffset = length;
  push(`xref\n0 ${maxObject + 1}\n`);
  push('0000000000 65535 f \n');
  for (let number = 1; number <= maxObject; number++) {
    push(`${String(offsets[number]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${maxObject + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const output = new Uint8Array(length);
  let position = 0;
  for (const chunk of chunks) {
    output.set(chunk, position);
    position += chunk.length;
  }
  return output;
}

async function buildPdfFromPages() {
  const images = [];
  for (const page of state.pages) {
    const data = processPage(page, EXPORT_MAX_DIM);
    if (!data) continue;
    const processed = imageDataToCanvas(data);
    const blob = await new Promise((resolve) => processed.toBlob(resolve, 'image/jpeg', 0.9));
    images.push({
      jpeg: new Uint8Array(await blob.arrayBuffer()),
      width: processed.width,
      height: processed.height,
    });
  }
  return images.length ? buildPdf(images) : null;
}

function downloadBlob(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

async function exportPdf() {
  if (!state.pages.length) return;
  const button = $('#btnExport');
  button.disabled = true;
  const title = ($('#docTitle').value.trim() || 'Dokumen').replace(/[\\/:*?"<>|]+/g, '-');
  try {
    const total = state.pages.length;
    const images = [];
    for (let index = 0; index < total; index++) {
      setStatus(`Memproses halaman ${index + 1}/${total}…`);
      await nextTick();
      const page = state.pages[index];
      const data = processPage(page, EXPORT_MAX_DIM);
      if (!data) continue;
      const processed = imageDataToCanvas(data);
      const blob = await new Promise((resolve) => processed.toBlob(resolve, 'image/jpeg', 0.9));
      images.push({
        jpeg: new Uint8Array(await blob.arrayBuffer()),
        width: processed.width,
        height: processed.height,
      });
    }
    if (!images.length) {
      setStatus('Tidak ada halaman yang bisa diekspor.');
      return;
    }
    setStatus('Menyusun PDF…');
    await nextTick();
    const pdf = buildPdf(images);
    downloadBlob(new Blob([pdf], { type: 'application/pdf' }), `${title}.pdf`);
    setStatus(`PDF siap: ${images.length} halaman.`);
  } finally {
    button.disabled = false;
  }
}

async function exportJpg() {
  const page = activePage();
  if (!page) return;
  const title = ($('#docTitle').value.trim() || 'Dokumen').replace(/[\\/:*?"<>|]+/g, '-');
  setStatus('Membuat JPG…');
  await nextTick();
  const data = processPage(page, EXPORT_MAX_DIM);
  if (!data) {
    setStatus('Halaman tidak bisa diproses: crop tidak valid.');
    return;
  }
  const processed = imageDataToCanvas(data);
  const blob = await new Promise((resolve) => processed.toBlob(resolve, 'image/jpeg', 0.92));
  const index = pageIndex(page) + 1;
  downloadBlob(blob, `${title}-halaman-${index}.jpg`);
  setStatus(`JPG halaman ${index} siap (${processed.width}×${processed.height} px).`);
}

// ---------------------------------------------------------------- OCR (Tesseract.js)
let ocrWorker = null;
let ocrWorkerPromise = null;
let ocrRunning = false;

function ensureOcrWorker(onProgress) {
  if (ocrWorker) return Promise.resolve(ocrWorker);
  if (ocrWorkerPromise) return ocrWorkerPromise;
  ocrWorkerPromise = (async () => {
    if (typeof Tesseract === 'undefined' || !Tesseract.createWorker) {
      throw new Error('Tesseract.js belum dimuat');
    }
    const worker = await Tesseract.createWorker(state.ocrLang, undefined, {
      logger: (message) => {
        if (message.status === 'recognizing text' && onProgress) onProgress(message.progress);
      },
    });
    ocrWorker = worker;
    return worker;
  })().catch((error) => {
    ocrWorkerPromise = null;
    throw error;
  });
  return ocrWorkerPromise;
}

async function recognizePage(page, onProgress) {
  const worker = await ensureOcrWorker(onProgress);
  const data = processPage(page, EXPORT_MAX_DIM);
  if (!data) throw new Error('Crop tidak valid');
  const canvas = imageDataToCanvas(data);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const imageUrl = URL.createObjectURL(blob);
  try {
    const result = await worker.recognize(imageUrl);
    return {
      text: (result.data.text || '').trim(),
      words: (result.data.words || []).length,
      boxes: (result.data.words || []).map((word) => word.bbox),
      boxSize: [canvas.width, canvas.height],
    };
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

function setOcrProgress(fraction) {
  const bar = $('#ocrProgress');
  bar.hidden = false;
  $('#ocrProgressFill').style.width = `${Math.round(clamp(fraction, 0, 1) * 100)}%`;
}

async function ocrAllPages() {
  if (ocrRunning || !state.pages.length) return;
  ocrRunning = true;
  updateControls();
  try {
    const total = state.pages.length;
    for (let index = 0; index < total; index++) {
      const page = state.pages[index];
      setStatus(`OCR halaman ${index + 1}/${total}…`);
      try {
        const result = await recognizePage(page, (progress) => {
          setOcrProgress((index + progress) / total);
        });
        page.ocrText = result.text;
        page.ocrWords = result.words;
        page.ocrBoxes = result.boxes;
        page.ocrBoxSize = result.boxSize;
      } catch (error) {
        page.ocrText = `Gagal: ${error && error.message ? error.message : error}`;
        page.ocrWords = 0;
      }
      renderPageList();
      updateControls();
    }
    setOcrProgress(1);
    setStatus(`OCR selesai: ${state.pages.filter((p) => p.ocrText && !p.ocrText.startsWith('Gagal:')).length}/${total} halaman berhasil.`);
    setTimeout(() => { $('#ocrProgress').hidden = true; }, 1200);
  } finally {
    ocrRunning = false;
    updateControls();
  }
}

async function copyOcrText() {
  const parts = state.pages
    .map((page, index) => page.ocrText ? `=== Halaman ${index + 1} ===\n${page.ocrText}` : '')
    .filter(Boolean);
  const text = parts.join('\n\n');
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    setStatus('Teks OCR disalin ke clipboard.');
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    setStatus('Teks OCR disalin ke clipboard.');
  }
}

function exportTxt() {
  const header = `${$('#docTitle').value.trim() || 'Dokumen'}\n${'='.repeat(48)}`;
  const parts = state.pages.map((page, index) => {
    const name = page.name ? ` (${page.name})` : '';
    return `\n=== Halaman ${index + 1}${name} ===\n${page.ocrText || '(tidak ada teks)'}`;
  });
  const content = `${header}\n${parts.join('\n')}\n`;
  downloadBlob(new Blob([content], { type: 'text/plain;charset=utf-8' }), 'dokumen-teks.txt');
  setStatus('TXT hasil OCR siap.');
}

// ---------------------------------------------------------------- DOCX (Word asli, tanpa library)
function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let length = 0;
  let centralLength = 0;

  const push = (bytes) => {
    chunks.push(bytes);
    length += bytes.length;
  };

  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    const crc = crc32(data);
    const offset = length;

    const local = new Uint8Array(30 + name.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);          // versi
    view.setUint16(6, 0x0800, true);       // UTF-8
    view.setUint16(8, 0, true);            // method: store
    view.setUint16(10, 0, true);           // waktu
    view.setUint16(12, 0x21, true);        // tanggal
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, name.length, true);
    view.setUint16(28, 0, true);
    local.set(name, 30);
    push(local);
    push(data);

    const entry = new Uint8Array(46 + name.length);
    const center = new DataView(entry.buffer);
    center.setUint32(0, 0x02014b50, true);
    center.setUint16(4, 20, true);
    center.setUint16(6, 20, true);
    center.setUint16(8, 0x0800, true);
    center.setUint16(10, 0, true);
    center.setUint16(12, 0, true);
    center.setUint16(14, 0x21, true);
    center.setUint32(16, crc, true);
    center.setUint32(20, data.length, true);
    center.setUint32(24, data.length, true);
    center.setUint16(28, name.length, true);
    center.setUint32(42, offset, true);
    entry.set(name, 46);
    central.push(entry);
    centralLength += entry.length;
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralLength, true);
  endView.setUint32(16, length, true);

  const output = new Uint8Array(length + centralLength + end.length);
  let position = 0;
  for (const chunk of [...chunks, ...central, end]) {
    output.set(chunk, position);
    position += chunk.length;
  }
  return output;
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildDocx(title) {
  const paragraphs = [`<w:p><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>${escapeXml(title || 'Dokumen')}</w:t></w:r></w:p>`];
  for (let index = 0; index < state.pages.length; index++) {
    const page = state.pages[index];
    paragraphs.push(`<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Halaman ${index + 1}${page.name ? ` - ${escapeXml(page.name)}` : ''}</w:t></w:r></w:p>`);
    const text = page.ocrText && !page.ocrText.startsWith('Gagal:') ? page.ocrText : '(tidak ada teks)';
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      paragraphs.push(`<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`);
    }
  }
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraphs.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
    '</w:body></w:document>';

  return buildZip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    },
    { name: 'word/document.xml', data: documentXml },
  ]);
}

function exportDocx() {
  if (!state.pages.some((page) => page.ocrText)) return;
  const title = $('#docTitle').value.trim() || 'Dokumen';
  const file = buildDocx(title);
  downloadBlob(
    new Blob([file], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    `${title.replace(/[\\/:*?"<>|]+/g, '-')}.docx`,
  );
  setStatus('Dokumen Word (.docx) siap.');
}

async function exportAllJpgZip() {
  if (!state.pages.length) return;
  const button = $('#btnExportZip');
  button.disabled = true;
  const title = ($('#docTitle').value.trim() || 'Dokumen').replace(/[\\/:*?"<>|]+/g, '-');
  try {
    const files = [];
    for (let index = 0; index < state.pages.length; index++) {
      setStatus(`Menyiapkan JPG ${index + 1}/${state.pages.length}…`);
      await nextTick();
      const data = processPage(state.pages[index], EXPORT_MAX_DIM);
      if (!data) continue;
      const processed = imageDataToCanvas(data);
      const blob = await new Promise((resolve) => processed.toBlob(resolve, 'image/jpeg', 0.9));
      files.push({
        name: `halaman-${String(index + 1).padStart(2, '0')}.jpg`,
        data: new Uint8Array(await blob.arrayBuffer()),
      });
    }
    if (!files.length) {
      setStatus('Tidak ada halaman yang bisa diekspor.');
      return;
    }
    const zip = buildZip(files);
    downloadBlob(new Blob([zip], { type: 'application/zip' }), `${title}-jpg.zip`);
    setStatus(`${files.length} JPG berhasil dikemas ke ZIP.`);
  } finally {
    button.disabled = false;
  }
}

let printPreviousPreview = null;

function printDocument() {
  if (!state.pages.length) return;
  printPreviousPreview = state.preview;
  state.preview = true;
  resetView();
  updateControls();
  drawEditor();
  setTimeout(() => window.print(), 120);
}

window.addEventListener('afterprint', () => {
  if (printPreviousPreview === null) return;
  state.preview = printPreviousPreview;
  printPreviousPreview = null;
  updateControls();
  drawEditor();
});

// ---------------------------------------------------------------- kamera
let cameraStream = null;
let cameraTimer = null;

async function openCamera() {
  $('#cameraModal').hidden = false;
  const error = $('#cameraError');
  error.hidden = true;
  loadScannerLibs().then(updateEngineBadge);
  updateEngineBadge();
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 2560 },
        height: { ideal: 1440 },
      },
      audio: false,
    });
    const video = $('#cameraVideo');
    video.srcObject = cameraStream;
    await video.play().catch(() => {});
    startCameraLoop();
  } catch (err) {
    error.hidden = false;
    error.textContent = `Kamera tidak tersedia (${err && err.message ? err.message : err}). Pakai tombol "Ambil / Pilih Gambar".`;
  }
}

function closeCamera() {
  stopCameraLoop();
  if (cameraStream) {
    for (const track of cameraStream.getTracks()) track.stop();
    cameraStream = null;
  }
  $('#cameraVideo').srcObject = null;
  $('#cameraModal').hidden = true;
}

function startCameraLoop() {
  stopCameraLoop();
  cameraTimer = setInterval(detectCameraFrame, 600);
}

function stopCameraLoop() {
  if (cameraTimer) {
    clearInterval(cameraTimer);
    cameraTimer = null;
  }
  const overlay = $('#cameraOverlay');
  if (overlay) {
    overlay.hidden = true;
    overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
  }
}

function detectCameraFrame() {
  const video = $('#cameraVideo');
  const overlay = $('#cameraOverlay');
  if (!overlay || $('#cameraModal').hidden || !video.videoWidth) return;
  if (!scannerReady) {
    loadScannerLibs().then(updateEngineBadge);
    return;
  }

  const scale = Math.min(1, 320 / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(2, Math.round(video.videoWidth * scale));
  const height = Math.max(2, Math.round(video.videoHeight * scale));
  const small = makeCanvas(width, height);
  small.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, width, height);
  const corners = detectWithJscanify(small);

  // posisi konten video di dalam elemen (object-fit: contain)
  const clientWidth = video.clientWidth;
  const clientHeight = video.clientHeight;
  const displayScale = Math.min(clientWidth / video.videoWidth, clientHeight / video.videoHeight);
  const displayWidth = video.videoWidth * displayScale;
  const displayHeight = video.videoHeight * displayScale;
  const left = (clientWidth - displayWidth) / 2;
  const top = (clientHeight - displayHeight) / 2;

  const dpr = window.devicePixelRatio || 1;
  overlay.style.left = `${left}px`;
  overlay.style.top = `${top}px`;
  overlay.style.width = `${displayWidth}px`;
  overlay.style.height = `${displayHeight}px`;
  overlay.width = Math.round(displayWidth * dpr);
  overlay.height = Math.round(displayHeight * dpr);
  overlay.hidden = false;

  const ctx = overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, displayWidth, displayHeight);
  if (!corners) return;

  const points = corners.map(([x, y]) => [(x / width) * displayWidth, (y / height) * displayHeight]);
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < 4; i++) ctx.lineTo(points[i][0], points[i][1]);
  ctx.closePath();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#4ade80';
  ctx.stroke();
  ctx.fillStyle = 'rgba(74, 222, 128, .12)';
  ctx.fill();
}

async function capturePhoto() {
  const video = $('#cameraVideo');
  if (!cameraStream || !video.videoWidth) return;
  const photo = makeCanvas(video.videoWidth, video.videoHeight);
  photo.getContext('2d').drawImage(video, 0, 0);
  const blob = await new Promise((resolve) => photo.toBlob(resolve, 'image/jpeg', 0.92));
  closeCamera();
  await addFiles([new File([blob], `kamera-${state.seq}.jpg`, { type: 'image/jpeg' })]);
  // hasil scan langsung ditampilkan sebagai dokumen
  state.preview = true;
  updateControls();
  drawEditor();
}

// ---------------------------------------------------------------- UI
function setStatus(text) {
  $('#status').textContent = text;
}

function updateControls() {
  const page = activePage();
  const hasPage = Boolean(page);
  $('#btnExport').disabled = state.pages.length === 0;
  $('#btnExportJpg').disabled = !hasPage;
  $('#btnCopyText').disabled = !state.pages.some((page) => page.ocrText);
  $('#btnExportTxt').disabled = !state.pages.some((page) => page.ocrText);
  $('#btnExportDocx').disabled = !state.pages.some((page) => page.ocrText);
  $('#btnPrint').disabled = state.pages.length === 0;
  $('#btnExportZip').disabled = state.pages.length === 0;
  const boxes = $('#btnBoxes');
  boxes.disabled = !state.pages.some((page) => page.ocrBoxes && page.ocrBoxes.length);
  boxes.classList.toggle('active-toggle', state.showBoxes && !boxes.disabled);
  updateHistoryButtons();
  $('#btnOcrAll').disabled = state.pages.length === 0 || ocrRunning;
  for (const selector of ['#btnZoomIn', '#btnZoomOut', '#btnZoomFit', '#ocrLang']) {
    $(selector).disabled = !hasPage;
  }
  applyCanvasTransform();
  const toggle = $('#btnToggleView');
  toggle.disabled = !hasPage;
  const toggleLabel = toggle.querySelector('span');
  if (toggleLabel) toggleLabel.textContent = state.preview ? 'Edit crop' : 'Lihat hasil';
  const toggleIcon = toggle.querySelector('use');
  if (toggleIcon) toggleIcon.setAttribute('href', state.preview ? '#i-scan' : '#i-eye');
  for (const selector of ['#btnRotateL', '#btnRotateR', '#btnDetect', '#btnResetCorners', '#chkShadow', '#brightness', '#contrast']) {
    $(selector).disabled = !hasPage;
  }
  for (const button of document.querySelectorAll('#filterGroup button')) {
    button.disabled = !hasPage;
    button.classList.toggle('active', hasPage && button.dataset.filter === page.filter);
  }
  if (hasPage) {
    $('#brightness').value = String(page.brightness);
    $('#contrast').value = String(page.contrast);
    $('#chkShadow').checked = Boolean(page.shadow);
  }
}

function renderAll() {
  renderPageList();
  updateControls();
  drawEditor();
}

function scheduleDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    drawEditor();
  });
}

function selectPage(id) {
  state.activeId = id;
  state.preview = false;
  resetView();
  renderAll();
}

$('#fileInput').addEventListener('change', (event) => {
  addFiles(event.target.files);
  event.target.value = '';
});

$('#fileInputEmpty').addEventListener('change', (event) => {
  addFiles(event.target.files);
  event.target.value = '';
});

$('#btnSample').addEventListener('click', async () => {
  try {
    const blob = await (await fetch('dokumen-uji-asli.jpg')).blob();
    await addFiles([new File([blob], 'dokumen-contoh.jpg', { type: 'image/jpeg' })]);
    setStatus('Dokumen contoh dimuat. Sudut terdeteksi otomatis; klik "Lihat hasil" untuk memindai.');
  } catch {
    setStatus('Gagal memuat dokumen contoh.');
  }
});

$('#pageList').addEventListener('click', (event) => {
  const item = event.target.closest('.page-item');
  if (!item) return;
  const id = Number(item.dataset.id);
  const index = state.pages.findIndex((page) => page.id === id);
  if (index < 0) return;
  const actionButton = event.target.closest('button[data-act]');

  if (!actionButton) {
    selectPage(id);
    return;
  }

  const action = actionButton.dataset.act;
  if (action === 'up' || action === 'down' || action === 'dup' || action === 'del') recordHistory();
  if (action === 'up' && index > 0) {
    [state.pages[index - 1], state.pages[index]] = [state.pages[index], state.pages[index - 1]];
  } else if (action === 'down' && index < state.pages.length - 1) {
    [state.pages[index + 1], state.pages[index]] = [state.pages[index], state.pages[index + 1]];
  } else if (action === 'dup') {
    const original = state.pages[index];
    const copy = {
      ...original,
      id: state.seq++,
      name: `${original.name} (salinan)`,
      corners: original.corners.map(([x, y]) => [x, y]),
      ocrText: original.ocrText,
      ocrWords: original.ocrWords,
    };
    state.pages.splice(index + 1, 0, copy);
    state.activeId = copy.id;
    state.preview = false;
    resetView();
  } else if (action === 'del') {
    state.pages.splice(index, 1);
    if (state.activeId === id) {
      const fallback = state.pages[Math.min(index, state.pages.length - 1)];
      state.activeId = fallback ? fallback.id : null;
    }
  }
  renderAll();
});

$('#filterGroup').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-filter]');
  const page = activePage();
  if (!button || !page) return;
  recordHistory();
  page.filter = button.dataset.filter;
  updateControls();
  drawEditor();
  renderPageList();
});

$('#brightness').addEventListener('input', () => {
  const page = activePage();
  if (!page) return;
  page.brightness = Number($('#brightness').value);
  scheduleDraw();
});

$('#contrast').addEventListener('input', () => {
  const page = activePage();
  if (!page) return;
  page.contrast = Number($('#contrast').value);
  scheduleDraw();
});

for (const selector of ['#brightness', '#contrast']) {
  $(selector).addEventListener('pointerdown', () => { if (activePage()) recordHistory(); });
  $(selector).addEventListener('change', () => renderPageList());
}

$('#btnToggleView').addEventListener('click', () => {
  if (!activePage()) return;
  state.preview = !state.preview;
  updateControls();
  drawEditor();
});

$('#btnRotateL').addEventListener('click', () => rotateActive(-1));
$('#btnRotateR').addEventListener('click', () => rotateActive(1));

$('#btnResetCorners').addEventListener('click', () => {
  const page = activePage();
  if (!page) return;
  recordHistory();
  page.corners = defaultCorners(page.source.width, page.source.height, 0.02);
  state.preview = false;
  renderAll();
});

$('#btnDetect').addEventListener('click', () => {
  const page = activePage();
  if (!page) return;
  const detected = detectDocumentCorners(page.source);
  if (detected) {
    recordHistory();
    page.corners = detected;
    state.preview = false;
    renderAll();
  } else {
    renderAll();
    setStatus('Tepi dokumen tidak terdeteksi otomatis. Atur sudut manual.');
  }
});

$('#chkShadow').addEventListener('click', () => {
  if (activePage()) recordHistory();
});

$('#chkShadow').addEventListener('change', () => {
  const page = activePage();
  if (!page) return;
  page.shadow = $('#chkShadow').checked;
  drawEditor();
  renderPageList();
});

$('#btnExport').addEventListener('click', exportPdf);
$('#btnExportJpg').addEventListener('click', exportJpg);
$('#btnExportDocx').addEventListener('click', exportDocx);
$('#btnOcrAll').addEventListener('click', ocrAllPages);
$('#btnCopyText').addEventListener('click', copyOcrText);
$('#btnExportTxt').addEventListener('click', exportTxt);

$('#btnZoomIn').addEventListener('click', () => setZoom(state.zoom * 1.25));
$('#btnZoomOut').addEventListener('click', () => setZoom(state.zoom / 1.25));
$('#btnZoomFit').addEventListener('click', () => resetView());

$('#ocrLang').addEventListener('change', async () => {
  state.ocrLang = $('#ocrLang').value;
  if (ocrWorker) {
    await ocrWorker.terminate().catch(() => {});
    ocrWorker = null;
    ocrWorkerPromise = null;
  }
  setStatus(`Bahasa OCR diubah ke ${state.ocrLang === 'ind+eng' ? 'Indonesia + Inggris' : state.ocrLang === 'ind' ? 'Indonesia' : 'Inggris'}.`);
});

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const use = document.querySelector('#btnTheme use');
  if (use) use.setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
  try { localStorage.setItem('camscan-theme', theme); } catch {}
}

applyTheme((() => {
  try { return localStorage.getItem('camscan-theme') || 'light'; } catch { return 'light'; }
})());

$('#btnTheme').addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});

$('#btnUndo').addEventListener('click', undo);
$('#btnRedo').addEventListener('click', redo);
$('#btnExportZip').addEventListener('click', exportAllJpgZip);
$('#btnPrint').addEventListener('click', printDocument);

$('#btnBoxes').addEventListener('click', () => {
  if (!activePage()) return;
  state.showBoxes = !state.showBoxes;
  $('#btnBoxes').classList.toggle('active-toggle', state.showBoxes);
  if (state.preview) drawEditor();
  setStatus(state.showBoxes ? 'Kotak teks OCR ditampilkan.' : 'Kotak teks OCR disembunyikan.');
});

document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
  const mod = event.ctrlKey || event.metaKey;

  if (mod && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) redo(); else undo();
    return;
  }
  if (mod && event.key.toLowerCase() === 'y') {
    event.preventDefault();
    redo();
    return;
  }
  if (mod && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    $('#fileInput').click();
    return;
  }
  if (mod && event.key.toLowerCase() === 'e') {
    event.preventDefault();
    exportPdf();
    return;
  }
  if (mod && event.key.toLowerCase() === 'p') {
    event.preventDefault();
    printDocument();
    return;
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    const page = activePage();
    if (!page || $('#cameraModal').hidden === false) return;
    event.preventDefault();
    recordHistory();
    const index = pageIndex(page);
    state.pages.splice(index, 1);
    const fallback = state.pages[Math.min(index, state.pages.length - 1)];
    state.activeId = fallback ? fallback.id : null;
    renderAll();
    return;
  }
  if (event.key === '+' || event.key === '=') { setZoom(state.zoom * 1.25); return; }
  if (event.key === '-') { setZoom(state.zoom / 1.25); return; }
  if (event.key.toLowerCase() === 'f') { resetView(); return; }
  if (event.key.toLowerCase() === 'v') { $('#btnToggleView').click(); return; }
  if (/^[1-5]$/.test(event.key)) {
    const buttons = document.querySelectorAll('#filterGroup .btn');
    const button = buttons[Number(event.key) - 1];
    if (button) button.click();
  }
});

$('#btnCamera').addEventListener('click', openCamera);
$('#btnCameraEmpty').addEventListener('click', openCamera);
$('#btnCameraClose').addEventListener('click', closeCamera);
$('#btnCameraShoot').addEventListener('click', capturePhoto);
$('#cameraModal').addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeCamera();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#cameraModal').hidden) closeCamera();
});

document.addEventListener('dragover', (event) => {
  event.preventDefault();
  document.body.classList.add('dropping');
});

document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) document.body.classList.remove('dropping');
});

document.addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('dropping');
  addFiles(event.dataTransfer.files);
});

document.addEventListener('paste', (event) => {
  const files = [...(event.clipboardData?.files || [])];
  if (files.length) {
    event.preventDefault();
    addFiles(files);
  }
});

new ResizeObserver(() => scheduleDraw()).observe(stage);

// Muat engine scan (OpenCV.js + jscanify) saat browser senggang.
const idleLoad = window.requestIdleCallback || ((fn) => setTimeout(fn, 1200));
idleLoad(() => loadScannerLibs().then(updateEngineBadge));

// Debug hook kecil untuk pengujian otomatis.
window.camscan = {
  state,
  addFiles,
  buildPdf,
  buildPdfFromPages,
  processPage,
  detectDocumentCorners,
  detectWithJscanify,
  loadScannerLibs,
  isScannerReady: () => scannerReady,
  ocrAllPages,
  recognizePage,
  exportTxt,
  exportDocx,
  buildDocx,
  copyOcrText,
  setZoom,
  applyTheme,
  historyInfo: () => ({ undo: undoStack.length, redo: redoStack.length }),
  undo,
  redo,
  exportAllJpgZip,
  printDocument,
  exportPdf,
  exportJpg,
};

renderAll();
