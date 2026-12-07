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

// ---------------------------------------------------------------- state
const state = {
  pages: [],      // { id, name, source: canvas, corners: [[x,y]x4], filter, brightness, contrast }
  activeId: null,
  preview: false,
  seq: 1,
};

const canvas = $('#canvas');
const canvasCtx = canvas.getContext('2d');
const stage = $('#stage');
let view = { scale: 1 };
let drag = null;
let drawQueued = false;
let previewCache = { pageId: null, key: '', data: null };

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
    const page = {
      id: state.seq++,
      name: file.name || `Halaman ${state.pages.length + 1}`,
      source,
      corners: defaultCorners(source.width, source.height, 0.06),
      filter: 'magic',
      brightness: 0,
      contrast: 0,
    };
    state.pages.push(page);
    state.activeId = page.id;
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

// ---------------------------------------------------------------- daftar halaman
function renderPageList() {
  const list = $('#pageList');
  list.textContent = '';
  $('#emptyHint').hidden = state.pages.length > 0;

  state.pages.forEach((page, index) => {
    const item = document.createElement('li');
    item.className = 'page-item' + (page.id === state.activeId ? ' active' : '');
    item.dataset.id = String(page.id);

    const thumb = document.createElement('canvas');
    thumb.className = 'thumb';
    drawThumb(thumb, page);
    item.appendChild(thumb);

    const meta = document.createElement('div');
    meta.className = 'meta';
    const number = document.createElement('span');
    number.className = 'num';
    number.textContent = `Halaman ${index + 1}`;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = page.name;
    name.title = page.name;
    meta.append(number, name);
    item.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'page-actions';
    for (const [action, label, title] of [
      ['up', '↑', 'Naikkan'],
      ['down', '↓', 'Turunkan'],
      ['del', '✕', 'Hapus'],
    ]) {
      const button = document.createElement('button');
      button.className = 'mini';
      button.dataset.act = action;
      button.textContent = label;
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
      canvasCtx.drawImage(pc, 0, 0, dispW, dispH);
      setStatus(`Pratinjau halaman ${pageIndex(page) + 1}/${state.pages.length} · ${processed.width}×${processed.height} px`);
    } else {
      const { dispW, dispH } = layoutCanvas(480, 140, 1);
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
  canvasCtx.drawImage(page.source, 0, 0, dispW, dispH);

  const valid = quadIsConvex(page.corners);
  const stroke = valid ? '#22c55e' : '#ef4444';
  const points = page.corners.map(([x, y]) => [x * scale, y * scale]);

  canvasCtx.save();
  canvasCtx.beginPath();
  canvasCtx.rect(0, 0, dispW, dispH);
  canvasCtx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < 4; i++) canvasCtx.lineTo(points[i][0], points[i][1]);
  canvasCtx.closePath();
  canvasCtx.fillStyle = 'rgba(15, 23, 42, .45)';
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
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

canvas.addEventListener('pointerdown', (event) => {
  const page = activePage();
  if (!page || state.preview) return;
  const { x, y } = canvasPoint(event);
  const imageX = x / view.scale;
  const imageY = y / view.scale;
  const hitRadius = 26 / view.scale;
  let best = -1;
  let bestDistance = hitRadius;
  page.corners.forEach(([cornerX, cornerY], index) => {
    const distance = Math.hypot(cornerX - imageX, cornerY - imageY);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  if (best >= 0) {
    drag = { pageId: page.id, index: best };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
});

canvas.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const page = state.pages.find((candidate) => candidate.id === drag.pageId);
  if (!page) return;
  const { x, y } = canvasPoint(event);
  page.corners[drag.index] = [
    Math.round(clamp(x / view.scale, 0, page.source.width)),
    Math.round(clamp(y / view.scale, 0, page.source.height)),
  ];
  drawEditor();
});

function endDrag(event) {
  if (!drag) return;
  drag = null;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  renderPageList();
}

canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

// ---------------------------------------------------------------- putar gambar
function rotateActive(direction) {
  const page = activePage();
  if (!page) return;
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

// ---------------------------------------------------------------- pemrosesan
function processPage(page, maxDim) {
  const warped = warpPerspective(page.source, page.corners, maxDim);
  if (!warped) return null;
  return applyFilter(warped, page.filter, page.brightness, page.contrast);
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
function applyFilter(imageData, filter, brightness, contrast) {
  const { data } = imageData;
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

  if (filter === 'magic') {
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
        const stretched = ((data[i + c] - low[c]) * 255) / Math.max(1, high[c] - low[c]);
        data[i + c] = adjust(stretched);
      }
    }
    return imageData;
  }

  // 'gray' dan 'bw' lewat luminance
  const lum = new Float32Array(length / 4);
  for (let i = 0, p = 0; i < length; i += 4, p++) {
    lum[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  if (filter === 'bw') blur3x3(lum, imageData.width, imageData.height);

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

// ---------------------------------------------------------------- UI
function setStatus(text) {
  $('#status').textContent = text;
}

function updateControls() {
  const page = activePage();
  const hasPage = Boolean(page);
  $('#btnExport').disabled = state.pages.length === 0;
  $('#btnToggleView').disabled = !hasPage;
  $('#btnToggleView').textContent = state.preview ? '✎ Edit crop' : '👁 Lihat hasil';
  for (const selector of ['#btnRotateL', '#btnRotateR', '#btnResetCorners', '#brightness', '#contrast']) {
    $(selector).disabled = !hasPage;
  }
  for (const button of document.querySelectorAll('#filterGroup button')) {
    button.disabled = !hasPage;
    button.classList.toggle('active', hasPage && button.dataset.filter === page.filter);
  }
  if (hasPage) {
    $('#brightness').value = String(page.brightness);
    $('#contrast').value = String(page.contrast);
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
  renderAll();
}

$('#fileInput').addEventListener('change', (event) => {
  addFiles(event.target.files);
  event.target.value = '';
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
  if (action === 'up' && index > 0) {
    [state.pages[index - 1], state.pages[index]] = [state.pages[index], state.pages[index - 1]];
  } else if (action === 'down' && index < state.pages.length - 1) {
    [state.pages[index + 1], state.pages[index]] = [state.pages[index], state.pages[index + 1]];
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
  page.corners = defaultCorners(page.source.width, page.source.height, 0.02);
  state.preview = false;
  renderAll();
});

$('#btnExport').addEventListener('click', exportPdf);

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

// Debug hook kecil untuk pengujian otomatis.
window.camscan = { state, addFiles, buildPdf, buildPdfFromPages, processPage, exportPdf };

renderAll();
