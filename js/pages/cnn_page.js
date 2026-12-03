/* js/pages/cnn_page.js - Halaman CNN: Analisis Gambar, Pengukuran Lebar Daun & Prediksi Kematangan Selada Keriting */
(function () {
    'use strict';

    /* ── Konstanta Kematangan 4 Fase (Benih -> Bibit -> Mendekati Panen -> Masa Panen) ── */
    var STAGE0_MAX = 15;   // < 15%: Benih (0-7 HST)
    var STAGE1_MAX = 65;   // 15% - < 65%: Bibit (8-27 HST)
    var STAGE2_MAX = 85;   // 65% - < 85%: Mendekati Panen (28-37 HST), >= 85%: Masa Panen (38-42 HST)
    var SCALE_PX_PER_CM = 40; // 40 piksel per 1 cm kalibrasi standar kamera

    /* Palette Warna Segmentasi Semantik */
    var PALETTE = {
        healthy: [34, 197, 94],    // #22c55e hijau sehat
        yellow:  [234, 179, 8],    // #eab308 kuning menguning
        brown:   [161, 98, 7],     // #a16207 cokelat nekrosis
        spot:    [239, 68, 68],    // #ef4444 merah bercak gelap
        hole:    [56, 189, 248],   // #38bdf8 biru lubang
        bg:      [13, 22, 38]      // #0d1626 latar belakang non-daun
    };

    /* Daftar Hama & Penyakit */
    var PESTS = [
        {
            id: 'caterpillar',
            name: 'Ulat Daun',
            desc: 'Ditandai lubang daun & bercak gelap tidak teratur',
            score: function (s) {
                var val = (s.holeRatio * 4.5 + s.spotRatio * 3.5 + s.irregularity * 0.3) * 100;
                return clamp(val, 8, 88);
            }
        },
        {
            id: 'aphid',
            name: 'Kutu Daun (Aphid)',
            desc: 'Ditandai daun pucat & menguning di sela tulang daun',
            score: function (s) {
                var val = (s.yellowRatio * 2.8 + (1 - s.greenRatio) * 0.4) * 55;
                return clamp(val, 12, 75);
            }
        },
        {
            id: 'rootrot',
            name: 'Busuk Akar',
            desc: 'Ditandai nekrosis kecoklatan pada pangkal daun',
            score: function (s) {
                var val = (s.brownRatio * 4.2 + (1 - s.leafCoverage) * 0.2) * 60;
                return clamp(val, 5, 82);
            }
        },
        {
            id: 'ndeficit',
            name: 'Kekurangan Nitrogen',
            desc: 'Ditandai klorosis / menguning merata pada helai daun',
            score: function (s) {
                var val = (s.yellowRatio * 3.2 + (1 - s.greenRatio) * 0.3) * 65;
                return clamp(val, 15, 85);
            }
        },
        {
            id: 'leafspot',
            name: 'Bercak Daun',
            desc: 'Ditandai bintik nekrotik kemerahan/cokelat',
            score: function (s) {
                var val = (s.spotRatio * 5.0 + s.brownRatio * 2.0 + s.irregularity * 0.2) * 80;
                return clamp(val, 10, 80);
            }
        }
    ];

    /* ── Helpers ── */
    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function num(v, d) { return Number(v || 0).toFixed(d); }
    function $(sel) { return document.querySelector(sel); }

    function rgbToHsv(r, g, b) {
        var rn = r / 255, gn = g / 255, bn = b / 255;
        var max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
        var d = max - min, h = 0;
        var s = max === 0 ? 0 : d / max;
        if (d !== 0) {
            if (max === rn) h = ((gn - bn) / d) % 6;
            else if (max === gn) h = (bn - rn) / d + 2;
            else h = (rn - gn) / d + 4;
            h *= 60;
            if (h < 0) h += 360;
        }
        return { h: h, s: s, v: max };
    }

    function stageInfo(pct) {
        if (pct < STAGE0_MAX) return { name: 'Benih', color: '#a3e635', short: 'Benih', bg: '#365314' };
        if (pct < STAGE1_MAX) return { name: 'Bibit', color: '#38bdf8', short: 'Bibit', bg: '#0c4a6e' };
        if (pct < STAGE2_MAX) return { name: 'Mendekati Panen', color: '#facc15', short: 'Mendekati Panen', bg: '#713f12' };
        return { name: 'Masa Panen', color: '#10b981', short: 'Masa Panen', bg: '#065f46' };
    }

    /* ── Analisis & Segmentasi Daun serta Pengukuran Lebar Daun ── */
    function processSegmentation(srcCtx, dstCtx, w, h) {
        var srcData = srcCtx.getImageData(0, 0, w, h);
        var dstData = dstCtx.createImageData(w, h);
        var s = srcData.data;
        var d = dstData.data;
        var n = w * h;

        var counts = {
            healthy: 0,
            yellow: 0,
            brown: 0,
            spot: 0,
            hole: 0,
            bg: 0
        };

        var totalR = 0, totalG = 0, totalB = 0;
        var varSum = 0;
        var leafMask = new Uint8Array(n);
        var leafHueSum = 0, leafSatSum = 0, leafValSum = 0, leafHueCount = 0;
        var darkDeepGreenCount = 0;
        var nonLeafSatCount = 0;

        // Bounding box leaf detection
        var minX = w, maxX = 0;
        var minY = h, maxY = 0;

        // Pass 1: compute channel averages
        for (var i = 0; i < s.length; i += 4) {
            totalR += s[i];
            totalG += s[i + 1];
            totalB += s[i + 2];
        }
        var avgR = totalR / n, avgG = totalG / n, avgB = totalB / n;
        var avgBrightness = (avgR + avgG + avgB) / (3 * 255);

        // Pass 2: Strict HSV + RGB classification khusus Selada Keriting
        for (var j = 0; j < s.length; j += 4) {
            var pixelIdx = j / 4;
            var px = pixelIdx % w;
            var py = Math.floor(pixelIdx / w);

            var r = s[j], g = s[j + 1], b = s[j + 2];
            var lum = 0.299 * r + 0.587 * g + 0.114 * b;
            var hsv = rgbToHsv(r, g, b);
            var hue = hsv.h, sat = hsv.s, val = hsv.v;

            var dg = g - avgG;
            varSum += dg * dg;

            // Excess Green Index (ExG = 2G - R - B) + HSV Chlorophyll Filter untuk memisahkan bibit/daun selada dari tanah & pot abu-abu
            var exg = 2 * g - r - b;
            var isChlorophyllGreen = (hue >= 54 && hue <= 138 && sat >= 0.24 && val >= 0.20 && exg >= 18 && g >= r * 0.94 && g > b * 1.15);
            var isChloroticEdge    = (hue >= 42 && hue < 54 && sat >= 0.28 && val >= 0.28 && exg >= 12 && r > g * 0.98 && b < g * 0.68);
            var isLeafTone         = isChlorophyllGreen || isChloroticEdge;

            // Warna non-selada mencolok (bunga/buah/daun merah/ungu/biru)
            if (!isLeafTone && sat >= 0.28 && val >= 0.20 && (hue < 36 || hue > 158)) {
                nonLeafSatCount++;
            }

            var color = null;
            if (!isLeafTone) {
                color = PALETTE.bg;
                counts.bg++;
            } else {
                leafMask[pixelIdx] = 1;
                if (isChlorophyllGreen) {
                    leafHueSum += hue;
                    leafSatSum += sat;
                    leafValSum += val;
                    leafHueCount++;
                    if (hue > 122 || val < 0.20) darkDeepGreenCount++;
                }
                if (px < minX) minX = px; if (px > maxX) maxX = px;
                if (py < minY) minY = py; if (py > maxY) maxY = py;

                if (lum < 40 && sat < 0.25 && exg < 10) {
                    color = PALETTE.hole;
                    counts.hole++;
                } else if (lum < 85 && r > g * 1.06 && sat >= 0.28) {
                    color = PALETTE.spot;
                    counts.spot++;
                } else if (hue < 50 && val < 0.58 && r > g * 1.05) {
                    color = PALETTE.brown;
                    counts.brown++;
                } else if (isChloroticEdge && r > g * 1.03) {
                    color = PALETTE.yellow;
                    counts.yellow++;
                } else {
                    color = PALETTE.healthy;
                    counts.healthy++;
                }
            }

            d[j]     = color[0];
            d[j + 1] = color[1];
            d[j + 2] = color[2];
            d[j + 3] = 255;
        }

        dstCtx.putImageData(dstData, 0, 0);

        var rawLeafTotal = counts.healthy + counts.yellow + counts.brown + counts.spot + counts.hole;
        var leafTotal = rawLeafTotal > 0 ? rawLeafTotal : 1;

        var greenRatio   = rawLeafTotal > 0 ? (counts.healthy / leafTotal) : 0;
        var yellowRatio  = rawLeafTotal > 0 ? (counts.yellow / leafTotal) : 0;
        var brownRatio   = rawLeafTotal > 0 ? (counts.brown / leafTotal) : 0;
        var spotRatio    = rawLeafTotal > 0 ? (counts.spot / leafTotal) : 0;
        var holeRatio    = rawLeafTotal > 0 ? (counts.hole / leafTotal) : 0;
        var leafCoverage = rawLeafTotal / n;
        var irregularity = clamp(Math.sqrt(varSum / n) / 55, 0, 1);

        // Pass 3: Konvolusi Spasial 2D 3x3 (Sobel Kernels Wx, Wy) + Aktivasi ReLU(z)=max(0,z) + Global Average Pooling (GAP)
        // Rumus: F(i,j) = ReLU( sum_{m=-1..1} sum_{n=-1..1} W(m,n) * I(i+m, j+n) + b )
        var lumMap = new Float32Array(n);
        for (var li = 0; li < n; li++) {
            var lp = li * 4;
            lumMap[li] = 0.299 * s[lp] + 0.587 * s[lp + 1] + 0.114 * s[lp + 2];
        }
        var gradSum = 0, gradSamples = 0, highFreqCount = 0, boundaryCount = 0;
        var convBias = -1.5;
        for (var py2 = 1; py2 < h - 1; py2++) {
            for (var px2 = 1; px2 < w - 1; px2++) {
                var idx2 = py2 * w + px2;
                if (!leafMask[idx2]) continue;
                var rowU = (py2 - 1) * w + px2;
                var rowM = py2 * w + px2;
                var rowD = (py2 + 1) * w + px2;
                // Kernel konvolusi Sobel X: [[-1,0,1],[-2,0,2],[-1,0,1]] / 4
                var gxRaw = (-lumMap[rowU - 1] + lumMap[rowU + 1]
                           - 2 * lumMap[rowM - 1] + 2 * lumMap[rowM + 1]
                           - lumMap[rowD - 1] + lumMap[rowD + 1]) * 0.25;
                // Kernel konvolusi Sobel Y: [[-1,-2,-1],[0,0,0],[1,2,1]] / 4
                var gyRaw = (-lumMap[rowU - 1] - 2 * lumMap[rowU] - lumMap[rowU + 1]
                           + lumMap[rowD - 1] + 2 * lumMap[rowD] + lumMap[rowD + 1]) * 0.25;
                // Aktivasi ReLU pada magnitudo fitur konvolusi
                var fReLU = Math.max(0, Math.sqrt(gxRaw * gxRaw + gyRaw * gyRaw) + convBias);
                gradSum += fReLU;
                if (fReLU >= 12) highFreqCount++;
                gradSamples++;
                if (!leafMask[idx2 - 1] || !leafMask[idx2 + 1] || !leafMask[idx2 - w] || !leafMask[idx2 + w]) {
                    boundaryCount++;
                }
            }
        }
        // Global Average Pooling (Lin et al., 2013): z = (1/(H*W)) * sum F(i,j)
        var avgLeafGrad = gradSamples > 0 ? (gradSum / gradSamples) : 0;
        var highFreqRatio = gradSamples > 0 ? (highFreqCount / gradSamples) : 0;
        var leafTextureScore = clamp(avgLeafGrad / 15, 0, 1);
        var ruffleRatio = rawLeafTotal > 0 ? (boundaryCount / Math.sqrt(rawLeafTotal)) : 0;
        var contourScore = clamp((ruffleRatio - 3.2) / 10, 0, 1);

        var avgLeafHue = leafHueCount > 0 ? (leafHueSum / leafHueCount) : 0;
        var avgLeafSat = leafHueCount > 0 ? (leafSatSum / leafHueCount) : 0;
        var darkDeepGreenRatio = leafHueCount > 0 ? (darkDeepGreenCount / leafHueCount) : 1;
        var nonLeafSatRatio = nonLeafSatCount / n;

        // Lebar daun & indeks tinggi terukur (cm) (kompensasi bibit tersebar di tray semai agar realistis)
        var rawBoxPx = (rawLeafTotal > 0 && maxX >= minX) ? (maxX - minX + 1) : 0;
        var rawHeightPx = (rawLeafTotal > 0 && maxY >= minY) ? (maxY - minY + 1) : 0;
        var boxHeightPx = rawHeightPx || 1;
        var leafWidthPx = leafCoverage < 0.20 && rawLeafTotal > 0
            ? Math.round(Math.min(rawBoxPx, Math.max(104, rawLeafTotal / Math.max(1, boxHeightPx * 0.36))))
            : rawBoxPx;
        var leafHeightPx = leafCoverage < 0.20 && rawLeafTotal > 0
            ? Math.round(Math.min(rawHeightPx, Math.max(96, rawLeafTotal / Math.max(1, Math.max(1, rawBoxPx) * 0.32))))
            : rawHeightPx;
        var leafWidthCm = leafWidthPx > 0 ? (leafWidthPx / SCALE_PX_PER_CM) : 0;
        var leafHeightCm = leafHeightPx > 0 ? clamp(leafHeightPx / SCALE_PX_PER_CM, 0.5, 22.0) : 0;

        /* ── Validasi Spesies Selada Keriting (Mendukung Bibit di Tray maupun Dewasa) ── */
        var hueScore      = (avgLeafHue >= 56 && avgLeafHue <= 122) ? (1 - Math.abs(avgLeafHue - 82) / 48) : 0;
        hueScore = clamp(hueScore, 0, 1);
        var greenScore    = clamp(greenRatio * 1.08, 0, 1);
        var coverageScore = leafCoverage >= 0.025 ? clamp(0.55 + (leafCoverage / 0.25) * 0.45, 0.40, 1.0) : 0;
        var hfScore       = clamp(highFreqRatio / 0.22, 0, 1);
        var rawSimilarity = (hueScore * 0.28 + greenScore * 0.20 + coverageScore * 0.14 + leafTextureScore * 0.14 + contourScore * 0.12 + hfScore * 0.12) * 100;
        if (darkDeepGreenRatio > 0.35) rawSimilarity *= Math.max(0.25, 1 - (darkDeepGreenRatio - 0.30));
        if (nonLeafSatRatio > 0.15) rawSimilarity *= Math.max(0.20, 1 - nonLeafSatRatio * 1.5);
        var similarityIndex = Number(clamp(rawSimilarity, 4.0, 98.4).toFixed(1));

        var rejectReasons = [];
        if (leafCoverage < 0.025) rejectReasons.push('Area daun selada keriting terlalu kecil atau tidak ditemukan (< 2.5%).');
        if (greenRatio < 0.50) rejectReasons.push('Dominasi klorofil hijau segar selada keriting tidak mencukupi.');
        if (avgLeafHue < 56 || avgLeafHue > 122 || darkDeepGreenRatio > 0.40) {
            rejectReasons.push('Spektrum warna daun mengarah ke tanaman lain (bukan hijau segar khas selada keriting).');
        }
        if (avgLeafSat < 0.24) rejectReasons.push('Saturasi warna daun terlalu pucat/kusam untuk selada keriting.');
        if (nonLeafSatRatio > 0.18) rejectReasons.push('Citra mengandung warna bunga, buah, atau tanaman/objek non-selada keriting.');
        if (leafTextureScore < 0.18 || highFreqRatio < 0.07) {
            rejectReasons.push('Struktur lipatan daun keriting (crispa) tidak terpenuhi — kemungkinan objek halus/non-daun.');
        }
        if (ruffleRatio < 3.6) {
            rejectReasons.push('Kontur tepi daun terlalu rata, bukan tepi bergelombang khas selada keriting.');
        }
        if (similarityIndex < 62.0) rejectReasons.push('Indeks kemiripan morfologi selada keriting (' + similarityIndex + '%) di bawah standar minimum.');

        var isLettuce = (rejectReasons.length === 0);
        var rejectReason = rejectReasons.length ? rejectReasons[0] : '';

        // Kematangan berbasis morfologi riil (lebar daun + kerapatan kanopi + klorofil)
        // Memastikan tanaman muda/bibit (lebar < 10.5 cm) tetap masuk fase Bibit, bukan Mendekati Panen
        var widthFactor  = clamp(leafWidthCm / 15.0, 0.05, 1.05);
        var covFactor    = clamp(leafCoverage / 0.72, 0.08, 1.0);
        var healthFactor = clamp(greenRatio * 0.75 + (1 - yellowRatio - brownRatio) * 0.25, 0.2, 1.0);
        var rawMorph = (widthFactor * 0.62 + covFactor * 0.26 + healthFactor * 0.12) * 100;
        var maturityPct = 0;
        if (isLettuce) {
            if (leafWidthCm < 1.3 && leafCoverage < 0.03) {
                maturityPct = clamp(rawMorph * 0.45, 5, 14);
            } else if (leafWidthCm < 10.5) {
                maturityPct = clamp(rawMorph, 22, 52);
            } else if (leafWidthCm < 13.8) {
                maturityPct = clamp(rawMorph, 65, 84);
            } else {
                maturityPct = clamp(rawMorph, 85, 96);
            }
        }

        // Klasifikasi Probabilitas Multi-Kelas 4 Tahap menggunakan Multi-Class Softmax:
        // P(y=c | z) = exp(o_c / T) / sum_{j=1..4} exp(o_j / T)
        var pBenih = 0, pPertumbuhan = 0, pMendekati = 0, pSiap = 0;
        if (isLettuce) {
            var centroids = [8.0, 38.0, 74.0, 92.0];   // Sentroid fitur fase: Benih, Bibit, Mendekati Panen, Masa Panen
            var taus      = [9.0, 18.0, 10.0, 9.0];
            var tempSoftmax = 2.2;
            var logits = centroids.map(function (mu, cIdx) {
                var diff = maturityPct - mu;
                return -((diff * diff) / (2 * taus[cIdx] * taus[cIdx])) / tempSoftmax;
            });
            var maxLogit = Math.max.apply(null, logits);
            var exps = logits.map(function (lv) { return Math.exp(lv - maxLogit); });
            var sumExp = exps.reduce(function (a, b) { return a + b; }, 0) || 1;
            pBenih       = (exps[0] / sumExp) * 100;
            pPertumbuhan = (exps[1] / sumExp) * 100;
            pMendekati   = (exps[2] / sumExp) * 100;
            pSiap        = (exps[3] / sumExp) * 100;
        }

        return {
            avgBrightness: avgBrightness,
            avgR: avgR / 255, avgG: avgG / 255, avgB: avgB / 255,
            counts: counts,
            leafTotal: leafTotal,
            totalPixels: n,
            greenRatio: greenRatio,
            yellowRatio: yellowRatio,
            brownRatio: brownRatio,
            spotRatio: spotRatio,
            holeRatio: holeRatio,
            leafCoverage: leafCoverage,
            irregularity: irregularity,
            leafWidthPx: leafWidthPx,
            leafWidthCm: leafWidthCm,
            leafHeightPx: leafHeightPx,
            leafHeightCm: leafHeightCm,
            maturityPct: maturityPct,
            isLettuce: isLettuce,
            rejectReason: rejectReason,
            similarityIndex: similarityIndex,
            textureScore: leafTextureScore,
            stageProbs: {
                benih: pBenih,
                bibit: pPertumbuhan,
                pertumbuhan: pPertumbuhan,
                mendekati: pMendekati,
                siap: pSiap
            }
        };
    }

    /* ── Module CNN ── */
    window.SeladaModules = window.SeladaModules || [];
    window.SeladaModules.push(function (core) {

        var initialized = false;
        var currentFile = null;
        var currentStats = null;
        var currentDataUrl = null;
        var userCleared = false;
        var CNN_LOG_KEY = 'selada_cnn_posneg_log_v1';
        var CNN_PHOTOS_KEY = 'selada_cnn_stored_photos_v1';
        var CNN_UPLOADED_TBL_KEY = 'selada_cnn_uploaded_table_v1';
        var CNN_COMP_PRED_KEY = 'selada_cnn_comp_pred_v1';
        var cnnStoredPhotos = [];
        var cnnUploadedRows = [];
        var cnnCompPredRows = [];
        var posNegFilter = 'all';
        var cnnPosNegLogs = [];

        function escHtml(s) {
            return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
            });
        }
        function loadPosNegLogs() {
            try {
                var raw = localStorage.getItem(CNN_LOG_KEY);
                var arr = raw ? JSON.parse(raw) : [];
                cnnPosNegLogs = Array.isArray(arr) ? arr : [];
            } catch (e) { cnnPosNegLogs = []; }
        }
        function savePosNegLogs() {
            try { localStorage.setItem(CNN_LOG_KEY, JSON.stringify(cnnPosNegLogs.slice(0, 200))); } catch (e) { }
        }
        function renderPosNegTable() {
            var tbody = $('#cnnPosNegBody');
            var posEl = $('#cnnPosCount');
            var negEl = $('#cnnNegCount');
            var posTotal = 0, negTotal = 0;
            cnnPosNegLogs.forEach(function (it) { if (it.positive) posTotal++; else negTotal++; });
            if (posEl) posEl.textContent = '✅ ' + posTotal + ' Positif';
            if (negEl) negEl.textContent = '⛔ ' + negTotal + ' Negatif';
            if (!tbody) return;

            var filtered = cnnPosNegLogs.filter(function (it) {
                if (posNegFilter === 'pos') return !!it.positive;
                if (posNegFilter === 'neg') return !it.positive;
                return true;
            });
            if (!filtered.length) {
                tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--muted)">' +
                    (cnnPosNegLogs.length ? 'Tidak ada data pada filter ini.' : 'Belum ada data uji Positif atau Negatif. Masukkan foto di atas untuk mencatat hasil validasi CNN.') +
                    '</td></tr>';
                return;
            }
            var html = '';
            filtered.forEach(function (it, idx) {
                var dt = new Date(it.t || Date.now());
                var ts = dt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }) + ' ' +
                    String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0') + ':' + String(dt.getSeconds()).padStart(2, '0');
                var catPill = it.positive
                    ? '<span class="pill" style="--z:var(--ok)">✅ Positif (Diterima)</span>'
                    : '<span class="pill" style="--z:var(--bad)">⛔ Negatif (Ditolak)</span>';
                html += '<tr>' +
                    '<td style="font-family:var(--f-mono);color:var(--muted)">' + (idx + 1) + '</td>' +
                    '<td style="font-family:var(--f-mono);white-space:nowrap">' + escHtml(ts) + '</td>' +
                    '<td>' + escHtml(it.file || 'foto_cnn.jpg') + '</td>' +
                    '<td>' + catPill + '</td>' +
                    '<td>' + escHtml(it.species) + '</td>' +
                    '<td style="font-family:var(--f-mono)"><b>' + Number(it.similarity || 0).toFixed(1) + '%</b></td>' +
                    '<td style="font-size:12px;color:' + (it.positive ? '#86efac' : '#fca5a5') + '">' + escHtml(it.detail) + '</td>' +
                    '</tr>';
            });
            tbody.innerHTML = html;
        }
        function recordPosNegLog(file, stats) {
            var isPos = !!(stats && stats.isLettuce);
            var rec = {
                id: 'cnn_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
                t: Date.now(),
                file: file && file.name ? file.name : 'kamera_esp32.jpg',
                positive: isPos,
                species: isPos ? 'Selada Keriting (Lactuca sativa var. crispa)' : 'Bukan Tanaman Selada Keriting',
                similarity: Number(stats && stats.similarityIndex || 0),
                detail: isPos
                    ? ('Lebar daun ' + stats.leafWidthCm.toFixed(2) + ' cm · ' + stageInfo(stats.maturityPct).name + ' (' + Math.round(stats.maturityPct) + '%)')
                    : ((stats && stats.rejectReason) || 'Ditolak: bukan tanaman selada keriting.')
            };
            cnnPosNegLogs.unshift(rec);
            if (cnnPosNegLogs.length > 200) cnnPosNegLogs = cnnPosNegLogs.slice(0, 200);
            savePosNegLogs();
            renderPosNegTable();
        }

        function loadStoredPhotosAndRows() {
            try {
                var p = JSON.parse(localStorage.getItem(CNN_PHOTOS_KEY) || '[]');
                cnnStoredPhotos = Array.isArray(p) ? p : [];
            } catch (e) { cnnStoredPhotos = []; }
            try {
                var r = JSON.parse(localStorage.getItem(CNN_UPLOADED_TBL_KEY) || '[]');
                cnnUploadedRows = Array.isArray(r) ? r : [];
            } catch (e) { cnnUploadedRows = []; }
            try {
                var cp = JSON.parse(localStorage.getItem(CNN_COMP_PRED_KEY) || 'null');
                cnnCompPredRows = Array.isArray(cp) ? cp : cnnUploadedRows.slice();
            } catch (e) { cnnCompPredRows = cnnUploadedRows.slice(); }
        }
        function saveStoredPhotosAndRows() {
            try { localStorage.setItem(CNN_PHOTOS_KEY, JSON.stringify(cnnStoredPhotos.slice(0, 24))); } catch (e) { }
            try { localStorage.setItem(CNN_UPLOADED_TBL_KEY, JSON.stringify(cnnUploadedRows.slice(0, 100))); } catch (e) { }
            try { localStorage.setItem(CNN_COMP_PRED_KEY, JSON.stringify(cnnCompPredRows.slice(0, 100))); } catch (e) { }
        }
        function renderStoredPhotosGrid() {
            var grid = $('#cnnStoredPhotosGrid');
            var cntEl = $('#cnnStoredPhotosCount');
            var totalCnt = cnnStoredPhotos.length;
            var posCnt = 0, negCnt = 0;
            cnnStoredPhotos.forEach(function (it) { if (it.isLettuce) posCnt++; else negCnt++; });
            if (cntEl) cntEl.textContent = totalCnt + ' Foto Tersimpan';
            if (grid) {
                grid.textContent = 'Total: ' + totalCnt + ' (Valid: ' + posCnt + ' · Ditolak: ' + negCnt + ')';
            }
        }
        function renderUploadedCompTable() {
            var tbody = $('#cnnUploadedCompBody');
            if (!tbody) return;
            if (!cnnUploadedRows.length) {
                tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:22px;color:var(--muted)">Belum ada foto yang diupload dari CNN. Data foto yang diunggah akan tampil dan tersimpan otomatis di sini.</td></tr>';
                return;
            }
            tbody.innerHTML = cnnUploadedRows.map(function (it, idx) {
                var dt = new Date(it.t || Date.now());
                var ts = dt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }) + ' ' +
                    String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0') + ':' + String(dt.getSeconds()).padStart(2, '0');
                var stZ = it.isLettuce ? '--ok' : '--bad';
                return '<tr>' +
                    '<td style="font-family:var(--f-mono);color:var(--muted)">' + (idx + 1) + '</td>' +
                    '<td style="font-family:var(--f-mono);white-space:nowrap">' + escHtml(ts) + '</td>' +
                    '<td>' + escHtml(it.file) + '</td>' +
                    '<td style="font-family:var(--f-mono)">' + Number(it.soil || 0).toFixed(0) + ' %</td>' +
                    '<td style="font-family:var(--f-mono)">' + Number(it.hum || 0).toFixed(0) + ' %</td>' +
                    '<td style="font-family:var(--f-mono)">' + Number(it.leafCm || 0).toFixed(1) + ' cm</td>' +
                    '<td style="font-family:var(--f-mono)">' + Number(it.greenPct || 0) + ' %</td>' +
                    '<td style="font-family:var(--f-mono)"><b>' + Number(it.maturityPct || 0) + '%</b></td>' +
                    '<td><span class="pill" style="--z:var(' + stZ + ')">' + escHtml(it.stageName) + '</span></td>' +
                    '<td style="text-align:center"><button type="button" class="btn-row-del" data-del-uploaded-cnn="' + escHtml(it.id) + '">🗑️ Hapus</button></td>' +
                '</tr>';
            }).join('');
        }
        function recordUploadedPhotoAndRow(file, stats, dataUrl) {
            var r = (core && core.last) ? core.last() : null;
            var soilV = r ? Number(r.tanah || 0) : 0;
            var humV  = r ? Number(r.udara || 0) : 0;
            var fname = file && file.name ? file.name : 'kamera_esp32.jpg';
            var stName = stats.isLettuce ? stageInfo(stats.maturityPct).name : 'Ditolak (Bukan Selada)';
            var now = Date.now();
            if (dataUrl) {
                cnnStoredPhotos.unshift({
                    id: 'ph_' + now + '_' + Math.random().toString(36).slice(2, 5),
                    t: now,
                    file: fname,
                    isLettuce: !!stats.isLettuce,
                    stageName: stName,
                    similarity: stats.similarityIndex,
                    thumb: dataUrl
                });
                if (cnnStoredPhotos.length > 24) cnnStoredPhotos = cnnStoredPhotos.slice(0, 24);
            }
            var rowRec = {
                id: 'ur_' + now + '_' + Math.random().toString(36).slice(2, 5),
                t: now,
                file: fname,
                soil: soilV,
                hum: humV,
                leafCm: stats.isLettuce ? Number(stats.leafWidthCm.toFixed(2)) : 0,
                greenPct: Math.round((stats.greenRatio || 0) * 100),
                maturityPct: stats.isLettuce ? Math.round(stats.maturityPct || 0) : 0,
                isLettuce: !!stats.isLettuce,
                stageName: stName
            };
            cnnUploadedRows.unshift(rowRec);
            if (cnnUploadedRows.length > 100) cnnUploadedRows = cnnUploadedRows.slice(0, 100);
            if (stats.isLettuce) {
                cnnCompPredRows.unshift(Object.assign({}, rowRec, {
                    id: 'cp_' + now + '_' + Math.random().toString(36).slice(2, 5)
                }));
                if (cnnCompPredRows.length > 100) cnnCompPredRows = cnnCompPredRows.slice(0, 100);
            }
            saveStoredPhotosAndRows();
            renderStoredPhotosGrid();
            renderUploadedCompTable();
            renderCompPredTable();
        }
        function renderCompPredTable() {
            var predTbody = $('#cnnCompPredBody');
            if (!predTbody) return;
            if (!cnnCompPredRows.length) {
                predTbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:18px;color:var(--muted)">Menunggu foto selada keriting diunggah untuk menampilkan tabel prediksi perbandingan parameter...</td></tr>';
                return;
            }
            predTbody.innerHTML = cnnCompPredRows.map(function (it, idx) {
                var dt = new Date(it.t || Date.now());
                var ts = dt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }) + ' ' +
                    String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
                var soil = Number(it.soil || 0);
                var hum = Number(it.hum || 0);
                var leaf = Number(it.leafCm || 0);
                var green = Number(it.greenPct || 0);
                var mat = Number(it.maturityPct || 0);
                var stZ = it.isLettuce === false ? '--bad' : (mat >= 85 ? '--bad' : '--ok');
                var stTxt = it.isLettuce === false ? 'Ditolak' : ('Fase ' + (it.stageName || stageInfo(mat).name) + ' · Ideal Panen 42 HST');
                return '<tr>' +
                    '<td style="font-family:var(--f-mono);color:var(--muted)">' + (idx + 1) + '</td>' +
                    '<td><div><b>' + escHtml(it.file || 'foto_selada.jpg') + '</b></div><small style="color:var(--muted);font-family:var(--f-mono)">' + escHtml(ts) + '</small></td>' +
                    '<td style="font-family:var(--f-mono)"><b>' + soil.toFixed(0) + ' %</b> <small style="color:#34d399">/ 70%</small></td>' +
                    '<td style="font-family:var(--f-mono)"><b>' + hum.toFixed(0) + ' %</b> <small style="color:#34d399">/ 70%</small></td>' +
                    '<td style="font-family:var(--f-mono)"><b>' + leaf.toFixed(1) + ' cm</b> <small style="color:#34d399">/ 15.0</small></td>' +
                    '<td style="font-family:var(--f-mono)"><b>' + green + ' %</b> <small style="color:#34d399">/ 85%</small></td>' +
                    '<td style="font-family:var(--f-mono)"><b>' + mat + ' %</b> <small style="color:#34d399">/ 100%</small></td>' +
                    '<td><span class="pill" style="--z:var(' + stZ + ')">' + escHtml(stTxt) + '</span></td>' +
                    '<td style="text-align:center"><button type="button" class="btn-row-del" data-del-comp-pred="' + escHtml(it.id) + '">🗑️ Hapus</button></td>' +
                '</tr>';
            }).join('');
        }
        function downloadCompPredExcel() {
            if (!cnnCompPredRows.length) { core.toast('Belum ada data prediksi perbandingan untuk diunduh.'); return; }
            var aoa = [['No', 'Waktu Upload', 'Foto Diupload', 'Kelembapan Tanah (%)', 'Kelembapan Udara (%)', 'Lebar Daun (cm)', 'Warna Daun (%)', 'Kesiapan Panen (%)', 'Status & Prediksi']];
            cnnCompPredRows.forEach(function (it, idx) {
                var dt = new Date(it.t || Date.now()).toLocaleString('id-ID');
                aoa.push([idx + 1, dt, it.file, Number(it.soil || 0), Number(it.hum || 0), Number(it.leafCm || 0), Number(it.greenPct || 0), Number(it.maturityPct || 0), 'Fase ' + (it.stageName || '')]);
            });
            exportExcelRows(aoa, 'Prediksi Perbandingan', 'tabel_prediksi_perbandingan_cnn');
        }
        function exportExcelRows(aoa, sheetName, filePrefix) {
            var fname = filePrefix + '_' + new Date().toISOString().slice(0, 10) + '.xlsx';
            if (window.SeladaXlsx) {
                var blob = window.SeladaXlsx.build(aoa, sheetName);
                window.SeladaXlsx.download(blob, fname);
                if (core && core.toast) core.toast('File Excel berhasil diunduh: ' + fname);
            } else {
                var csv = aoa.map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
                var b = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = fname.replace('.xlsx', '.csv');
                document.body.appendChild(a); a.click(); a.remove();
            }
        }
        function downloadPosNegExcel() {
            if (!cnnPosNegLogs.length) { core.toast('Belum ada data Positif/Negatif untuk diunduh.'); return; }
            var aoa = [['No', 'Waktu', 'Nama Foto', 'Kategori', 'Hasil Identifikasi', 'Kemiripan (%)', 'Detail / Alasan']];
            cnnPosNegLogs.forEach(function (it, idx) {
                var dt = new Date(it.t || Date.now()).toLocaleString('id-ID');
                aoa.push([idx + 1, dt, it.file || 'foto.jpg', it.positive ? 'Positif (Diterima)' : 'Negatif (Ditolak)', it.species, Number(it.similarity || 0).toFixed(1), it.detail]);
            });
            exportExcelRows(aoa, 'Positif Negatif CNN', 'data_positif_negatif_cnn');
        }
        function downloadUploadedCompExcel() {
            if (!cnnUploadedRows.length) { core.toast('Belum ada data foto upload CNN untuk diunduh.'); return; }
            var aoa = [['No', 'Waktu Upload', 'Nama Foto', 'Kel. Tanah (%)', 'Kel. Udara (%)', 'Lebar Daun (cm)', 'Warna Hijau (%)', 'Kesiapan (%)', 'Fase & Status']];
            cnnUploadedRows.forEach(function (it, idx) {
                var dt = new Date(it.t || Date.now()).toLocaleString('id-ID');
                aoa.push([idx + 1, dt, it.file, Number(it.soil || 0), Number(it.hum || 0), Number(it.leafCm || 0), Number(it.greenPct || 0), Number(it.maturityPct || 0), it.stageName]);
            });
            exportExcelRows(aoa, 'Data Upload CNN', 'data_upload_cnn');
        }

        /* ── Diagram Batang Indeks Tinggi (cm) Identifikasi Spesies (SVG) ── */
        function renderSimilarityBarChart(stats) {
            var host = $('#cnnSimilarityBarChart');
            if (!host) return;
            var isOk = !!(stats && stats.isLettuce);
            var heightCm = isOk ? clamp(Number(stats.leafHeightCm || 0), 0, 20) : 0;
            var widthCm  = isOk ? clamp(Number(stats.leafWidthCm || 0), 0, 20) : 0;
            var idealCm  = 18.0;

            var maxCm = 20;
            var items = [
                { name: 'Indeks Tinggi', val: heightCm, top: '#38bdf8', bot: '#0284c7', txt: '#7dd3fc' },
                { name: 'Lebar Daun', val: widthCm, top: '#4ade80', bot: '#15803d', txt: '#86efac' },
                { name: 'Ideal Panen', val: idealCm, top: '#a78bfa', bot: '#6d28d9', txt: '#c4b5fd' }
            ];
            var W = 390, H = 265;
            var m = { l: 44, r: 54, t: 30, b: 40 };
            var cw = W - m.l - m.r, ch = H - m.t - m.b;
            var yThresh = m.t + ch * (1 - idealCm / maxCm);
            var svg = '<svg width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="display:block;font-family:var(--f-mono)">';
            svg += '<defs>';
            items.forEach(function (it, i) {
                svg += '<linearGradient id="simBarG' + i + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="' + it.top + '"/><stop offset="100%" stop-color="' + it.bot + '"/></linearGradient>';
            });
            svg += '</defs>';
            [0, 5, 10, 15, 20].forEach(function (tick) {
                var y = m.t + ch * (1 - tick / maxCm);
                svg += '<line x1="' + m.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - m.r) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,' + (tick === 0 ? '0.24' : '0.09') + ')" ' + (tick === 0 ? '' : 'stroke-dasharray="3,3"') + '/>';
                svg += '<text x="' + (m.l - 7) + '" y="' + (y + 3.5).toFixed(1) + '" fill="#94a3b8" font-size="10" text-anchor="end">' + tick + ' cm</text>';
            });
            svg += '<line x1="' + m.l + '" y1="' + yThresh.toFixed(1) + '" x2="' + (W - m.r + 4) + '" y2="' + yThresh.toFixed(1) + '" stroke="rgba(250,204,21,0.75)" stroke-dasharray="4,3"/>';
            svg += '<text x="' + (W - m.r + 8) + '" y="' + (yThresh + 3.5).toFixed(1) + '" fill="#facc15" font-size="9" font-weight="600" text-anchor="start">Ideal 18</text>';
            var slotW = cw / items.length;
            var barW = Math.min(46, slotW * 0.46);
            items.forEach(function (it, idx) {
                var x = m.l + idx * slotW + (slotW - barW) / 2;
                var bh = (it.val / maxCm) * ch;
                var by = m.t + ch - bh;
                svg += '<rect x="' + x.toFixed(1) + '" y="' + m.t + '" width="' + barW + '" height="' + ch + '" rx="6" fill="rgba(255,255,255,0.03)"/>';
                if (bh > 2) {
                    svg += '<rect x="' + x.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + barW + '" height="' + bh.toFixed(1) + '" rx="6" fill="url(#simBarG' + idx + ')"/>';
                }
                svg += '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (by - 8).toFixed(1) + '" fill="' + it.txt + '" font-size="11" font-weight="700" text-anchor="middle">' + it.val.toFixed(1) + ' cm</text>';
                svg += '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (H - 12) + '" fill="#e2e8f0" font-size="10" font-weight="600" text-anchor="middle">' + it.name + '</text>';
            });
            svg += '</svg>';
            host.innerHTML = svg;
        }

        /* ── Diagram Batang Probabilitas Profesional (SVG Bersih dengan Grid & Gradient) ── */
        function renderProbBarChart(stageProbs, isLettuce) {
            var host = $('#cnnProbChartSvg');
            if (!host) return;
            var vals = isLettuce && stageProbs ? [
                Number(stageProbs.benih || 0),
                Number(stageProbs.bibit || stageProbs.pertumbuhan || 0),
                Number(stageProbs.mendekati || 0),
                Number(stageProbs.siap || 0)
            ] : [0, 0, 0, 0];

            var cats = [
                { name: 'Benih', hst: '0–7 HST', cTop: '#bef264', cBot: '#65a30d', text: '#a3e635' },
                { name: 'Bibit', hst: '8–27 HST', cTop: '#38bdf8', cBot: '#0284c7', text: '#38bdf8' },
                { name: 'Mendekati Panen', hst: '28–37 HST', cTop: '#facc15', cBot: '#ca8a04', text: '#facc15' },
                { name: 'Masa Panen', hst: '38–42 HST', cTop: '#4ade80', cBot: '#15803d', text: '#4ade80' }
            ];
            var maxVal = Math.max.apply(null, vals);
            var winIdx = maxVal > 0 ? vals.indexOf(maxVal) : -1;

            var W = Math.max(host.clientWidth || 500, 440), H = 225;
            var m = { l: 42, r: 16, t: 28, b: 52 };
            var cw = W - m.l - m.r, ch = H - m.t - m.b;

            var svg = '<svg width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="display:block;font-family:var(--f-mono)">';
            svg += '<defs>';
            cats.forEach(function (c, i) {
                svg += '<linearGradient id="cnnProBarGrad' + i + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="' + c.cTop + '"/><stop offset="100%" stop-color="' + c.cBot + '"/></linearGradient>';
            });
            svg += '</defs>';

            [0, 25, 50, 75, 100].forEach(function (tick) {
                var y = m.t + ch * (1 - tick / 100);
                svg += '<line x1="' + m.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - m.r) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,' + (tick === 0 ? '0.24' : '0.09') + ')" ' + (tick === 0 ? '' : 'stroke-dasharray="3,3"') + '/>';
                svg += '<text x="' + (m.l - 7) + '" y="' + (y + 3.5).toFixed(1) + '" fill="#94a3b8" font-size="10" text-anchor="end">' + tick + '%</text>';
            });

            var slotW = cw / cats.length;
            var barW = Math.min(46, slotW * 0.48);

            cats.forEach(function (c, idx) {
                var v = clamp(vals[idx], 0, 100);
                var barH = (v / 100) * ch;
                var bx = m.l + idx * slotW + (slotW - barW) / 2;
                var by = m.t + ch - barH;
                var cx = bx + barW / 2;
                var isWin = idx === winIdx;

                svg += '<rect x="' + bx.toFixed(1) + '" y="' + m.t + '" width="' + barW.toFixed(1) + '" height="' + ch + '" rx="6" fill="rgba(255,255,255,0.03)"/>';
                if (barH > 0) {
                    svg += '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + Math.max(barH, 3).toFixed(1) + '" rx="6" fill="url(#cnnProBarGrad' + idx + ')" ' + (isWin ? 'stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.2"' : '') + '/>';
                }
                svg += '<text x="' + cx.toFixed(1) + '" y="' + Math.max(14, (barH > 0 ? by : (m.t + ch)) - 7).toFixed(1) + '" fill="' + (isWin ? '#ffffff' : c.text) + '" font-size="11.5" font-weight="' + (isWin ? '700' : '600') + '" text-anchor="middle">' + v.toFixed(1) + '%</text>';
                svg += '<text x="' + cx.toFixed(1) + '" y="' + (H - m.b + 19) + '" fill="' + (isWin ? c.text : '#e2e8f0') + '" font-size="11" font-weight="700" font-family="var(--f-body)" text-anchor="middle">' + c.name + '</text>';
                svg += '<text x="' + cx.toFixed(1) + '" y="' + (H - m.b + 34) + '" fill="#94a3b8" font-size="9.5" text-anchor="middle">' + c.hst + '</text>';
            });

            svg += '</svg>';
            host.innerHTML = svg;
        }

        function build() {
            if (initialized) return;
            initialized = true;

            var dropZone = $('#cnnDropZone');
            var fileInput = $('#cnnFileInput');
            var camBtn      = $('#cnnCamCapture');
            var resetBtn  = $('#cnnReset');

            /* Dropzone drag & drop */
            if (dropZone && fileInput) {
                dropZone.addEventListener('click', function () { fileInput.click(); });
                fileInput.addEventListener('change', function () {
                    var f = this.files[0];
                    if (f) { userCleared = false; handleFile(f); }
                });

                ['dragenter', 'dragover'].forEach(function (ev) {
                    dropZone.addEventListener(ev, function (e) {
                        e.preventDefault(); e.stopPropagation();
                        dropZone.classList.add('drag-over');
                    });
                });
                ['dragleave', 'drop'].forEach(function (ev) {
                    dropZone.addEventListener(ev, function (e) {
                        e.preventDefault(); e.stopPropagation();
                        dropZone.classList.remove('drag-over');
                    });
                });
                dropZone.addEventListener('drop', function (e) {
                    var f = e.dataTransfer.files[0];
                    if (f && f.type.indexOf('image/') === 0) {
                        userCleared = false;
                        handleFile(f);
                    }
                });
            }

            /* Tombol ambil dari ESP32-CAM (langsung lewat proxy backend agar tidak bentrok dengan stream) */
            if (camBtn) {
                camBtn.addEventListener('click', async function () {
                    var apiBase = core.cameraApiBase ? core.cameraApiBase() : '';
                    var ip = core.settings().camIp;
                    if (!ip) {
                        core.toast('Konfigurasi IP kamera di menu Pengaturan atau Kamera terlebih dahulu.');
                        return;
                    }
                    core.toast('Mengambil gambar dari ESP32-CAM (' + ip + ')...');
                    try {
                        var blob = null;
                        if (core.cameraProxyOk && core.cameraProxyOk()) {
                            var pr = await fetch(apiBase + '/api/camera/snapshot?ip=' + encodeURIComponent(ip) + '&t=' + Date.now(), { cache: 'no-store' });
                            if (pr.ok) blob = await pr.blob();
                        }
                        if (!blob) {
                            try {
                                var dr = await fetch('http://' + ip + '/capture?t=' + Date.now(), { cache: 'no-store' });
                                if (dr.ok) blob = await dr.blob();
                            } catch (e) { }
                        }
                        if (!blob) {
                            var fb = await fetch(apiBase + '/api/camera/snapshot?ip=' + encodeURIComponent(ip) + '&t=' + Date.now(), { cache: 'no-store' });
                            if (!fb.ok) throw new Error('HTTP ' + fb.status);
                            blob = await fb.blob();
                        }
                        var file = new File([blob], 'esp32cam_' + Date.now() + '.jpeg', { type: 'image/jpeg' });
                        userCleared = false;
                        handleFile(file);
                    } catch (err) {
                        core.toast('Gagal mengambil gambar dari ESP32-CAM: ' + err.message);
                    }
                });
            }

            /* Tombol Hapus Preview */
            if (resetBtn) {
                resetBtn.addEventListener('click', function () {
                    userCleared = true;
                    resetAll();
                });
            }

            /* Filter & Hapus Log Data Positif/Negatif */
            loadPosNegLogs();
            var pnFilter = $('#cnnPosNegFilter');
            if (pnFilter) {
                pnFilter.addEventListener('click', function (e) {
                    var b = e.target.closest('button');
                    if (!b) return;
                    posNegFilter = b.dataset.f || 'all';
                    Array.prototype.slice.call(pnFilter.querySelectorAll('button')).forEach(function (x) {
                        x.setAttribute('aria-pressed', String(x === b));
                    });
                    renderPosNegTable();
                });
            }
            var pnClear = $('#cnnPosNegClear');
            if (pnClear) {
                pnClear.addEventListener('click', function () {
                    cnnPosNegLogs = [];
                    savePosNegLogs();
                    renderPosNegTable();
                    if (core && core.backupNow) core.backupNow('cnn_clear_log');
                    core.toast('Riwayat data uji Positif/Negatif dihapus.');
                });
            }
            loadStoredPhotosAndRows();
            if ($('#btnCnnPosNegExcel')) $('#btnCnnPosNegExcel').addEventListener('click', downloadPosNegExcel);
            if ($('#btnCnnUploadedExcel')) $('#btnCnnUploadedExcel').addEventListener('click', downloadUploadedCompExcel);
            if ($('#btnCnnCompPredExcel')) $('#btnCnnCompPredExcel').addEventListener('click', downloadCompPredExcel);
            if ($('#btnCnnClearPhotos')) {
                $('#btnCnnClearPhotos').addEventListener('click', function () {
                    if (!cnnStoredPhotos.length) {
                        core.toast('Tidak ada foto ditampung yang tersimpan.');
                        return;
                    }
                    var removed = cnnStoredPhotos.shift();
                    saveStoredPhotosAndRows();
                    renderStoredPhotosGrid();
                    if (core && core.backupNow) core.backupNow('cnn_photo_del');
                    core.toast('1 foto dihapus (' + (removed.file || 'foto') + '). Tersisa: ' + cnnStoredPhotos.length + ' foto.');
                });
            }
            if ($('#cnnCompPredBody')) {
                $('#cnnCompPredBody').addEventListener('click', function (e) {
                    var b = e.target.closest('[data-del-comp-pred]');
                    if (!b) return;
                    var id = b.getAttribute('data-del-comp-pred');
                    cnnCompPredRows = cnnCompPredRows.filter(function (it) { return it.id !== id; });
                    saveStoredPhotosAndRows();
                    renderCompPredTable();
                    if (core && core.backupNow) core.backupNow('cnn_comp_del');
                    core.toast('1 baris tabel prediksi perbandingan dihapus.');
                });
            }
            if ($('#cnnUploadedCompBody')) {
                $('#cnnUploadedCompBody').addEventListener('click', function (e) {
                    var b = e.target.closest('[data-del-uploaded-cnn]');
                    if (!b) return;
                    var id = b.getAttribute('data-del-uploaded-cnn');
                    cnnUploadedRows = cnnUploadedRows.filter(function (it) { return it.id !== id; });
                    saveStoredPhotosAndRows();
                    renderUploadedCompTable();
                    if (core && core.backupNow) core.backupNow('cnn_uploaded_del');
                    core.toast('1 baris foto upload CNN dihapus.');
                });
            }
            if ($('#cnnStoredPhotosGrid')) {
                $('#cnnStoredPhotosGrid').addEventListener('click', function (e) {
                    var b = e.target.closest('[data-del-photo]');
                    if (!b) return;
                    var id = b.getAttribute('data-del-photo');
                    cnnStoredPhotos = cnnStoredPhotos.filter(function (it) { return it.id !== id; });
                    saveStoredPhotosAndRows();
                    renderStoredPhotosGrid();
                });
            }
            renderPosNegTable();
            renderStoredPhotosGrid();
            renderUploadedCompTable();
            renderCompPredTable();
            renderSimilarityBarChart(null);
            renderProbBarChart(null, false);
            renderComparisonChart(null);
        }

        /* ── Handle File Unggahan ── */
        function handleFile(file) {
            currentFile = file;
            var sizeKB = (file.size / 1024).toFixed(1);

            var preview = $('#cnnUploadPreview');
            var nameEl  = $('#cnnUploadName');
            if (preview) preview.style.display = 'block';
            if (nameEl)  nameEl.textContent = '📎 ' + file.name + ' (' + sizeKB + ' KB)';

            var reader = new FileReader();
            reader.onload = function (ev) {
                var dataUrl = ev.target.result;
                currentDataUrl = dataUrl;

                var img = new Image();
                img.onload = function () {
                    var origImg = $('#cnnOrigImg');
                    var placeholder = $('#cnnOrigPlaceholder');
                    if (origImg) { origImg.src = dataUrl; origImg.style.display = 'block'; }
                    if (placeholder) placeholder.style.display = 'none';

                    processImage(img, file, dataUrl);
                };
                img.src = dataUrl;
            };
            reader.readAsDataURL(file);
        }

        /* ── Proses Segmentasi & Analisis ── */
        function processImage(imgEl, file, dataUrl, opts) {
            opts = opts || {};
            var canvas = $('#cnnSegCanvas');
            var segPlaceholder = $('#cnnSegPlaceholder');
            if (!canvas) return;

            var W = imgEl.naturalWidth  || imgEl.width  || 300;
            var H = imgEl.naturalHeight || imgEl.height || 300;

            var MAX = 480;
            if (W > MAX) { H = Math.round(H * MAX / W); W = MAX; }
            if (H > MAX) { W = Math.round(W * MAX / H); H = MAX; }

            canvas.width  = W;
            canvas.height = H;

            var tempCanvas = document.createElement('canvas');
            tempCanvas.width  = W;
            tempCanvas.height = H;
            var tempCtx = tempCanvas.getContext('2d');
            tempCtx.drawImage(imgEl, 0, 0, W, H);

            var segCtx = canvas.getContext('2d');
            var stats = processSegmentation(tempCtx, segCtx, W, H);
            currentStats = stats;

            canvas.style.display = 'block';
            if (segPlaceholder) segPlaceholder.style.display = 'none';

            // Elemen Status & Identifikasi Spesies
            var statusBadge  = $('#cnnStatusBadge');
            var statusDot    = $('#cnnStatusDot');
            var statusText   = $('#cnnStatusText');
            var speciesRes   = $('#cnnSpeciesResult');
            var simIndexEl   = $('#cnnSimilarityIndex');
            var alertNonLet  = $('#cnnNonLettuceAlert');
            var stageBadge   = $('#cnnStageBadge');

            if (stats.isLettuce) {
                // Objek VALID SELADA KERITING
                if (alertNonLet) alertNonLet.style.display = 'none';
                if (statusBadge) statusBadge.className = 'status-pill-badge green';
                if (statusDot)   statusDot.className = 'dot-indicator green';
                if (statusText)  statusText.textContent = 'Analisis Selesai (Valid)';

                if (speciesRes) {
                    speciesRes.innerHTML = '<span style="color:#10b981">✅ Selada Keriting (Lactuca sativa var. crispa)</span>';
                }
                if (simIndexEl) {
                    var hLabel = stats.leafHeightCm >= 12 ? 'Ideal' : (stats.leafHeightCm >= 5 ? 'Sedang' : 'Bibit');
                    simIndexEl.innerHTML = '<span style="color:#38bdf8">' + stats.leafHeightCm.toFixed(2) + ' cm (' + hLabel + ')</span>';
                }
                renderSimilarityBarChart(stats);

                // Update Stage Pill
                var stage = stageInfo(stats.maturityPct);
                if (stageBadge) {
                    stageBadge.textContent = stage.name;
                    stageBadge.className = 'pill-stage active';
                    stageBadge.style.background = stage.bg;
                    stageBadge.style.color = stage.color;
                }

                // Diagram Batang Probabilitas Profesional (SVG)
                renderProbBarChart(stats.stageProbs, true);

                // Update Inset Lebar Daun Terukur
                var leafNumEl  = $('#cnnLeafWidthVal');
                var leafCalcEl = $('#cnnLeafWidthCalc');
                if (leafNumEl) leafNumEl.textContent = stats.leafWidthCm.toFixed(2) + ' cm';
                if (leafCalcEl) {
                    leafCalcEl.textContent = stats.leafWidthPx + ' px ÷ ' + SCALE_PX_PER_CM + ' px/cm = ' + stats.leafWidthCm.toFixed(2) + ' cm';
                }

                // Update Deteksi Hama
                updatePestDetection(stats);

                // Update Perbandingan Parameter vs Standar Ideal (Desain Khusus Kelompok 6)
                renderComparisonChart(stats);

            } else {
                // DITOLAK: Objek BUKAN SELADA KERITING
                if (alertNonLet) alertNonLet.style.display = 'block';
                var reasonEl = $('#cnnRejectReason');
                if (reasonEl && stats.rejectReason) {
                    reasonEl.textContent = stats.rejectReason + ' Sistem CNN hanya menerima citra tanaman selada keriting.';
                }
                if (statusBadge) statusBadge.className = 'status-pill-badge';
                if (statusDot)   statusDot.className = 'dot-indicator red';
                if (statusText)  statusText.textContent = 'DITOLAK (Bukan Selada Keriting)';

                if (speciesRes) {
                    speciesRes.innerHTML = '<span style="color:#ef4444">⛔ DITOLAK: Bukan Tanaman Selada Keriting</span>';
                }
                if (simIndexEl) {
                    simIndexEl.innerHTML = '<span style="color:#ef4444">0.00 cm (Ditolak)</span>';
                }
                renderSimilarityBarChart(stats);

                if (stageBadge) {
                    stageBadge.textContent = 'Ditolak';
                    stageBadge.className = 'pill-stage';
                    stageBadge.style.background = '#7f1d1d';
                    stageBadge.style.color = '#f87171';
                }

                renderProbBarChart(null, false);

                var leafNumElX  = $('#cnnLeafWidthVal');
                var leafCalcElX = $('#cnnLeafWidthCalc');
                if (leafNumElX)  leafNumElX.textContent = 'Ditolak';
                if (leafCalcElX) leafCalcElX.textContent = 'Hanya menerima citra tanaman selada keriting';

                var pestBadgeX = $('#cnnPestBadge');
                if (pestBadgeX) {
                    pestBadgeX.textContent = 'Ditolak';
                    pestBadgeX.style.background = '#7f1d1d';
                    pestBadgeX.style.color = '#f87171';
                }
                var barsElX = $('#cnnPestBars');
                if (barsElX) barsElX.innerHTML = '<p class="hint" style="font-size:12px;color:#f87171">⛔ Analisis ditolak karena objek pada foto bukan merupakan tanaman selada keriting.</p>';

                core.toast('Citra ditolak: hanya tanaman selada keriting yang dikenali.');
                renderComparisonChart(stats);
            }

            // Expose globally & save to localStorage for Report Modal
            var stageName = stats.isLettuce ? stageInfo(stats.maturityPct).name : 'Tidak Dikenali';
            var cnnDataPayload = {
                file: file ? file.name : 'citra_selada.jpg',
                isLettuce: stats.isLettuce,
                similarityIndex: stats.similarityIndex,
                leafWidthPx: stats.isLettuce ? stats.leafWidthPx : 0,
                leafWidthCm: stats.isLettuce ? Number(stats.leafWidthCm.toFixed(2)) : 0,
                leafHeightPx: stats.isLettuce ? stats.leafHeightPx : 0,
                leafHeightCm: stats.isLettuce ? Number(stats.leafHeightCm.toFixed(2)) : 0,
                maturityPct: Math.round(stats.maturityPct),
                stageName: stageName,
                probs: {
                    benih: (stats.stageProbs.benih || 0).toFixed(1),
                    bibit: (stats.stageProbs.bibit || stats.stageProbs.pertumbuhan).toFixed(1),
                    pertumbuhan: stats.stageProbs.pertumbuhan.toFixed(1),
                    mendekati: stats.stageProbs.mendekati.toFixed(1),
                    siap: stats.stageProbs.siap.toFixed(1)
                },
                leafCoverage: Number((stats.leafCoverage || 0).toFixed(3)),
                textureScore: Number((stats.textureScore || 0).toFixed(3)),
                greenRatio: Math.round(stats.greenRatio * 100),
                yellowRatio: Math.round(stats.yellowRatio * 100),
                brownRatio: Math.round(stats.brownRatio * 100),
                spotRatio: Math.round(stats.spotRatio * 100),
                holeRatio: Math.round(stats.holeRatio * 100),
                imgDataUrl: dataUrl,
                timestamp: Date.now()
            };

            window.SeladaLastCNN = cnnDataPayload;
            try {
                localStorage.setItem('selada_last_cnn', JSON.stringify(cnnDataPayload));
            } catch (e) { }

            if (!opts.silentRestore) {
                recordPosNegLog(file, stats);
                recordUploadedPhotoAndRow(file, stats, dataUrl);

                // Otomatis kirim ke modul LSTM jika valid selada keriting & picu auto-backup
                if (stats.isLettuce) {
                    try {
                        window.dispatchEvent(new CustomEvent('selada-cnn-updated', { detail: cnnDataPayload }));
                    } catch (e) { }
                }
                if (core && core.backupNow) core.backupNow('cnn');
            }

            // Update thumbnail in report modal if open or ready
            var repThumbImg   = $('#reportThumbImg');
            var repThumbLabel = $('#reportThumbLabel');
            if (repThumbImg && dataUrl) {
                repThumbImg.src = dataUrl;
                repThumbImg.style.display = 'block';
                if (repThumbLabel) repThumbLabel.style.display = 'none';
            }
        }

        /* ── Deteksi Hama & Penyakit ── */
        function updatePestDetection(stats) {
            var barsEl = $('#cnnPestBars');
            var pestBadge = $('#cnnPestBadge');
            if (pestBadge) {
                pestBadge.textContent = 'Aktif';
                pestBadge.style.background = '#065f46';
                pestBadge.style.color = '#34d399';
            }
            if (!barsEl) return;

            var html = '';
            PESTS.forEach(function (pest) {
                var conf = Math.round(pest.score(stats));
                var detected = conf > 40;
                var labelColor = detected ? 'var(--dry)' : 'var(--ok)';
                var statusText = (detected ? '⚠ Terdeteksi ' : '✓ Aman ') + '(' + conf + '%)';

                html +=
                    '<div style="margin-bottom:12px">' +
                    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">' +
                    '<span style="font-size:13px"><b>' + pest.name + '</b>' +
                    ' <small style="color:var(--muted);font-weight:normal">— ' + pest.desc + '</small></span>' +
                    '<em style="font-style:normal;font-family:var(--f-mono);font-size:12px;font-weight:600;color:' + labelColor + '">' + statusText + '</em>' +
                    '</div>' +
                    '<div style="height:7px;border-radius:99px;background:var(--surface-2);overflow:hidden">' +
                    '<div style="height:100%;width:' + conf + '%;background:' + labelColor + ';border-radius:99px;transition:width .4s"></div>' +
                    '</div>' +
                    '</div>';
            });

            barsEl.innerHTML = html;
        }

        /* ── Render Grouped Comparison Bar Chart & 5 KPI Scorecards (Hanya muncul saat foto Selada Keriting valid dianalisis CNN) ── */
        function renderComparisonChart(stats) {
            var container = $('#cnnComparisonChart');
            var activeWrap = $('#cnnCompActiveWrap');
            var emptyBox = $('#cnnCompEmpty');
            if (!container) return;

            if (!stats || !stats.isLettuce) {
                renderCompPredTable();
                if (activeWrap) activeWrap.hidden = true;
                if (emptyBox) {
                    emptyBox.hidden = false;
                    emptyBox.innerHTML = (stats && stats.isLettuce === false)
                        ? '⛔ Diagram batang tidak ditampilkan karena foto <b>ditolak</b> (hanya tanaman selada keriting yang diterima).'
                        : '📷 Diagram batang perbandingan parameter hanya muncul setelah foto <b>tanaman selada keriting</b> dimasukkan dan lolos analisis CNN.';
                }
                container.innerHTML = '';
                return;
            }

            if (emptyBox) emptyBox.hidden = true;
            if (activeWrap) activeWrap.hidden = false;

            // Dapatkan data sensor terkini dari core
            var r = (core && core.last) ? core.last() : null;
            var soilCur = r ? Number(r.tanah || 0) : 0;
            var humCur  = r ? Number(r.udara || 0) : 0;

            var leafWidthCur = stats.leafWidthCm;
            var greenCur     = Math.round(stats.greenRatio * 100);
            var matCur       = Math.round(stats.maturityPct);

            // Standar Agronomi Jurnal Ideal Siap Panen Selada Keriting
            var params = [
                { name: 'Kelembapan Tanah (%)', cur: soilCur,      ideal: 70, unit: '%',  kpiId: 'kpiSoil',  dispCur: num(soilCur, 0) + ' %',  dispIdeal: '70 %' },
                { name: 'Kelembapan Udara (%)', cur: humCur,       ideal: 70, unit: '%',  kpiId: 'kpiHum',   dispCur: num(humCur, 0) + ' %',   dispIdeal: '70 %' },
                { name: 'Lebar Daun (cm)',      cur: leafWidthCur, ideal: 15, unit: 'cm', kpiId: 'kpiWidth', dispCur: leafWidthCur.toFixed(1) + ' cm', dispIdeal: '15.0 cm', scaleVal: function(v){ return (v / 20) * 100; } },
                { name: 'Warna Daun (Green %)', cur: greenCur,     ideal: 85, unit: '%',  kpiId: 'kpiGreen', dispCur: greenCur + ' %',         dispIdeal: '85 %' },
                { name: 'Kesiapan Panen (%)',   cur: matCur,       ideal: 100, unit: '%', kpiId: 'kpiReady', dispCur: matCur + ' %',           dispIdeal: '100 %' }
            ];

            var W = Math.max(container.clientWidth || 760, 680);
            var H = 250;
            var padL = 44, padR = 20, padT = 26, padB = 46;
            var chartW = W - padL - padR;
            var chartH = H - padT - padB;

            var yTicks = [0, 20, 40, 60, 80, 100];
            var svg = '<svg width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="display:block;overflow:visible;font-family:var(--f-mono)">';

            svg += '<defs>';
            svg += '<linearGradient id="gradPurpleKelompok6" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#818cf8"/><stop offset="100%" stop-color="#4f46e5"/></linearGradient>';
            svg += '<linearGradient id="gradGreenIdeal" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#34d399"/><stop offset="100%" stop-color="#059669"/></linearGradient>';
            svg += '</defs>';

            // Gridlines & Y-axis labels
            yTicks.forEach(function (tick) {
                var y = padT + chartH * (1 - tick / 100);
                svg += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.12)" stroke-dasharray="' + (tick === 0 ? '0' : '3,3') + '"/>';
                svg += '<text x="' + (padL - 8) + '" y="' + (y + 4).toFixed(1) + '" fill="#94a3b8" font-size="10.5" text-anchor="end">' + tick + '</text>';
            });

            // Grouped bars
            var numGroups = params.length;
            var groupWidth = chartW / numGroups;
            var barWidth = Math.min(30, groupWidth * 0.28);
            var barGap = 8;

            params.forEach(function (p, idx) {
                var groupCenterX = padL + idx * groupWidth + groupWidth / 2;

                var rawCur = p.scaleVal ? p.scaleVal(p.cur) : p.cur;
                var rawIdeal = p.scaleVal ? p.scaleVal(p.ideal) : p.ideal;

                var hCur = Math.max(0, (clamp(rawCur, 0, 100) / 100) * chartH);
                var hIdeal = (clamp(rawIdeal, 0, 100) / 100) * chartH;

                var yCur = padT + chartH - hCur;
                var yIdeal = padT + chartH - hIdeal;

                var xPurple = groupCenterX - barWidth - (barGap / 2);
                var xGreen  = groupCenterX + (barGap / 2);

                // Batang Ungu-Indigo (Tanaman Saat Ini)
                svg += '<rect x="' + xPurple.toFixed(1) + '" y="' + yCur.toFixed(1) + '" width="' + barWidth + '" height="' + Math.max(hCur, 2).toFixed(1) + '" rx="4" fill="url(#gradPurpleKelompok6)" opacity="' + (hCur > 0 ? '0.96' : '0.35') + '">';
                svg += '<title>' + p.name + ' (Saat Ini): ' + p.dispCur + '</title></rect>';
                svg += '<text x="' + (xPurple + barWidth / 2).toFixed(1) + '" y="' + (Math.min(yCur, padT + chartH - 2) - 6).toFixed(1) + '" fill="#a5b4fc" font-size="10" font-weight="600" text-anchor="middle">' + p.dispCur + '</text>';

                // Batang Hijau-Emerald (Standar Ideal Jurnal)
                svg += '<rect x="' + xGreen.toFixed(1) + '" y="' + yIdeal.toFixed(1) + '" width="' + barWidth + '" height="' + hIdeal.toFixed(1) + '" rx="4" fill="url(#gradGreenIdeal)" opacity="0.96">';
                svg += '<title>' + p.name + ' (Standar Ideal): ' + p.dispIdeal + '</title></rect>';
                svg += '<text x="' + (xGreen + barWidth / 2).toFixed(1) + '" y="' + (yIdeal - 6).toFixed(1) + '" fill="#6ee7b7" font-size="10" font-weight="600" text-anchor="middle">' + p.dispIdeal + '</text>';

                // Label kategori di sumbu X
                svg += '<text x="' + groupCenterX.toFixed(1) + '" y="' + (H - padB + 20) + '" fill="#e2e8f0" font-size="11" font-weight="600" text-anchor="middle" font-family="var(--f-body)">' + p.name + '</text>';
            });

            svg += '</svg>';
            container.innerHTML = svg;

            // Update 5 KPI Scorecards
            if ($('#kpiSoilVal')) $('#kpiSoilVal').textContent = num(soilCur, 0) + ' %';
            if ($('#kpiHumVal'))  $('#kpiHumVal').textContent  = num(humCur, 0) + ' %';
            if (r) {
                var dSoil = soilCur - 70;
                var soilBadge = Math.abs(dSoil) <= 8 ? 'Optimal' : (dSoil < 0 ? 'Kering' : 'Basah');
                if ($('#kpiSoilDelta')) {
                    $('#kpiSoilDelta').textContent = (dSoil >= 0 ? '+' : '') + dSoil.toFixed(0) + '% (' + soilBadge + ')';
                    $('#kpiSoilDelta').style.color = soilBadge === 'Optimal' ? '#34d399' : '#f87171';
                }
                var dHum = humCur - 70;
                var humBadge = Math.abs(dHum) <= 10 ? 'Ideal' : (dHum < 0 ? 'Kering' : 'Lembab');
                if ($('#kpiHumDelta')) {
                    $('#kpiHumDelta').textContent = (dHum >= 0 ? '+' : '') + dHum.toFixed(0) + '% (' + humBadge + ')';
                    $('#kpiHumDelta').style.color = humBadge === 'Ideal' ? '#34d399' : '#facc15';
                }
            } else {
                if ($('#kpiSoilDelta')) { $('#kpiSoilDelta').textContent = '0% (Standby)'; $('#kpiSoilDelta').style.color = 'var(--muted)'; }
                if ($('#kpiHumDelta'))  { $('#kpiHumDelta').textContent  = '0% (Standby)'; $('#kpiHumDelta').style.color  = 'var(--muted)'; }
            }

            // Leaf Width
            var dWidth = leafWidthCur - 15.0;
            var dWidthStr = (dWidth >= 0 ? '+' : '') + dWidth.toFixed(1) + ' cm';
            var widthBadge = leafWidthCur >= 14.0 ? 'Sesuai Standar' : 'Masa Tumbuh';
            if ($('#kpiWidthVal'))   $('#kpiWidthVal').textContent = leafWidthCur.toFixed(1) + ' cm';
            if ($('#kpiWidthDelta')) {
                $('#kpiWidthDelta').textContent = dWidthStr + ' (' + widthBadge + ')';
                $('#kpiWidthDelta').style.color = widthBadge === 'Sesuai Standar' ? '#34d399' : '#38bdf8';
            }

            // Green ratio
            var dGreen = greenCur - 85;
            var dGreenStr = (dGreen >= 0 ? '+' : '') + dGreen + '%';
            var greenBadge = greenCur >= 75 ? 'Klorofil Segar' : 'Kurang Klorofil';
            if ($('#kpiGreenVal'))   $('#kpiGreenVal').textContent = greenCur + ' %';
            if ($('#kpiGreenDelta')) {
                $('#kpiGreenDelta').textContent = dGreenStr + ' (' + greenBadge + ')';
                $('#kpiGreenDelta').style.color = greenBadge === 'Klorofil Segar' ? '#34d399' : '#facc15';
            }

            // Ready pct
            var dReady = matCur - 100;
            var dReadyStr = dReady + '%';
            var readyStage = stageInfo(matCur);
            if ($('#kpiReadyVal'))   $('#kpiReadyVal').textContent = matCur + ' %';
            if ($('#kpiReadyDelta')) {
                $('#kpiReadyDelta').textContent = dReadyStr + ' (' + readyStage.name + ')';
                $('#kpiReadyDelta').style.color = readyStage.color;
            }

            // Refresh Tabel Data Prediksi Perbandingan Parameter (dari foto yang diupload)
            renderCompPredTable();
        }

        /* ── Reset Seluruh Analisis (Kembalikan Semua ke 0%) ── */
        function resetAll(silent) {
            currentFile  = null;
            currentStats = null;
            currentDataUrl = null;
            window.SeladaLastCNN = null;
            try { localStorage.removeItem('selada_last_cnn'); } catch (e) { }

            // Reset status badge
            var statusBadge = $('#cnnStatusBadge');
            var statusDot   = $('#cnnStatusDot');
            var statusText  = $('#cnnStatusText');
            if (statusBadge) statusBadge.className = 'status-pill-badge yellow';
            if (statusDot)   statusDot.className = 'dot-indicator yellow';
            if (statusText)  statusText.textContent = 'Standby: Menunggu Citra';

            // Reset species validation
            if ($('#cnnSpeciesResult')) $('#cnnSpeciesResult').textContent = 'Menunggu Citra Daun...';
            if ($('#cnnSimilarityIndex')) $('#cnnSimilarityIndex').textContent = '0.00 cm';
            if ($('#cnnNonLettuceAlert')) $('#cnnNonLettuceAlert').style.display = 'none';
            renderSimilarityBarChart(null);

            // Reset stage pill
            var stageBadge = $('#cnnStageBadge');
            if (stageBadge) {
                stageBadge.textContent = 'Standby';
                stageBadge.className = 'pill-stage';
                stageBadge.style.background = '#1e293b';
                stageBadge.style.color = 'var(--muted)';
            }

            // Reset image & canvas
            var orig = $('#cnnOrigImg');
            var origPlaceholder = $('#cnnOrigPlaceholder');
            if (orig) { orig.src = ''; orig.style.display = 'none'; }
            if (origPlaceholder) origPlaceholder.style.display = 'flex';

            var canvas = $('#cnnSegCanvas');
            var segPlaceholder = $('#cnnSegPlaceholder');
            if (canvas) {
                var c = canvas.getContext('2d');
                c.clearRect(0, 0, canvas.width, canvas.height);
                canvas.style.display = 'none';
            }
            if (segPlaceholder) segPlaceholder.style.display = 'flex';

            var preview = $('#cnnUploadPreview');
            if (preview) preview.style.display = 'none';

            // Reset Leaf width values
            var leafNumEl  = $('#cnnLeafWidthVal');
            var leafCalcEl = $('#cnnLeafWidthCalc');
            if (leafNumEl)  leafNumEl.textContent = '0.0 cm';
            if (leafCalcEl) leafCalcEl.textContent = '0 px ÷ 40 px/cm = 0.00 cm';

            renderProbBarChart(null, false);

            // Reset Pest detection
            var pestBadge = $('#cnnPestBadge');
            if (pestBadge) {
                pestBadge.textContent = 'Standby';
                pestBadge.style.background = '#1e293b';
                pestBadge.style.color = 'var(--muted)';
            }
            var barsEl = $('#cnnPestBars');
            if (barsEl) barsEl.innerHTML = '<p class="hint" style="font-size:12.5px">Unggah atau ambil foto selada untuk melihat deteksi hama &amp; penyakit.</p>';

            // Reset Comparison Chart & KPIs
            renderComparisonChart(null);

            // Reset modal thumbnail
            var repThumbImg   = $('#reportThumbImg');
            var repThumbLabel = $('#reportThumbLabel');
            if (repThumbImg)   repThumbImg.style.display = 'none';
            if (repThumbLabel) repThumbLabel.style.display = 'inline';

            if (!silent) core.toast('Gambar dan analisis direset ke 0.');
        }

        /* ── Module Lifecycle ── */
        return {
            id:   'cnn',
            o:    30,
            name: 'CNN',
            sub:  'Analisis gambar daun selada & lebar daun',
            ic:   '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/>',
            init: function () {
                /* deferred */
            },
            enter: function () {
                build();
                loadPosNegLogs();
                loadStoredPhotosAndRows();
                renderPosNegTable();
                renderStoredPhotosGrid();
                renderUploadedCompTable();
                if (!currentStats && !userCleared) {
                    var saved = window.SeladaLastCNN;
                    if (!saved) {
                        try { saved = JSON.parse(localStorage.getItem('selada_last_cnn') || 'null'); } catch (e) { }
                    }
                    if (saved && saved.imgDataUrl) {
                        currentDataUrl = saved.imgDataUrl;
                        currentFile = { name: saved.file || 'citra_tersimpan.jpg', size: 0 };
                        var origImg = $('#cnnOrigImg');
                        var origPh = $('#cnnOrigPlaceholder');
                        if (origImg) { origImg.src = saved.imgDataUrl; origImg.style.display = 'block'; }
                        if (origPh) origPh.style.display = 'none';
                        var rImg = new Image();
                        rImg.onload = function () { processImage(rImg, currentFile, saved.imgDataUrl, { silentRestore: true }); };
                        rImg.src = saved.imgDataUrl;
                        return;
                    }
                }
                renderProbBarChart(currentStats ? currentStats.stageProbs : null, !!(currentStats && currentStats.isLettuce));
                if (currentStats && currentStats.isLettuce) {
                    renderComparisonChart(currentStats);
                } else if (!currentStats) {
                    resetAll(true);
                } else {
                    renderComparisonChart(currentStats);
                }
            },
            render: function () {
                loadPosNegLogs();
                loadStoredPhotosAndRows();
                renderPosNegTable();
                renderStoredPhotosGrid();
                renderUploadedCompTable();
                if (currentStats && currentStats.isLettuce) {
                    renderComparisonChart(currentStats);
                }
            },
            leave: function () { }
        };
    });

})();
