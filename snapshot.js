/* js/lib/snapshot.js - Ekspor data dan grafik setiap halaman web menjadi gambar .jpeg */
(function () {
    'use strict';

    function pad(n) { return String(n).padStart(2, '0'); }
    function stampStr() {
        var d = new Date();
        return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    }
    function fmtFull(t) {
        var d = new Date(t || Date.now());
        return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' · ' +
            pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + ' WIB';
    }

    function drawRoundRect(ctx, x, y, w, h, r, fill, stroke) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke(); }
    }

    function svgToImage(svgEl) {
        return new Promise(function (resolve) {
            if (!svgEl) return resolve(null);
            try {
                var clone = svgEl.cloneNode(true);
                if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
                var vb = clone.viewBox && clone.viewBox.baseVal;
                var w = (vb && vb.width) || svgEl.clientWidth || 600;
                var h = (vb && vb.height) || svgEl.clientHeight || 200;
                clone.setAttribute('width', w);
                clone.setAttribute('height', h);
                var xml = new XMLSerializer().serializeToString(clone);
                // Replace CSS vars so SVG renders cleanly standalone
                xml = xml.replace(/var\(--ok\)/g, '#22c55e')
                         .replace(/var\(--temp\)/g, '#f97316')
                         .replace(/var\(--wet\)/g, '#38bdf8')
                         .replace(/var\(--dry\)/g, '#eab308')
                         .replace(/var\(--bad\)/g, '#ef4444')
                         .replace(/var\(--muted\)/g, '#94a3b8')
                         .replace(/var\(--fg\)/g, '#e2e8f0')
                         .replace(/var\(--line\)/g, '#1e293b')
                         .replace(/var\(--f-mono\)/g, 'monospace')
                         .replace(/var\(--f-body\)/g, 'sans-serif');
                var blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
                var url = URL.createObjectURL(blob);
                var img = new Image();
                img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
                img.onerror = function () { URL.revokeObjectURL(url); resolve(null); };
                img.src = url;
            } catch (e) { resolve(null); }
        });
    }

    function saveCanvasJpeg(canvas, filename) {
        return new Promise(function (resolve, reject) {
            canvas.toBlob(function (blob) {
                if (!blob) return reject(new Error('Gagal membuat gambar JPEG.'));
                var url = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = url;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
                resolve(filename);
            }, 'image/jpeg', 0.94);
        });
    }

    function drawHeader(ctx, W, title, subtitle) {
        var grad = ctx.createLinearGradient(0, 0, W, 110);
        grad.addColorStop(0, '#042f1e');
        grad.addColorStop(1, '#071824');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, 108);
        ctx.strokeStyle = 'rgba(34,197,94,0.35)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(0, 108); ctx.lineTo(W, 108); ctx.stroke();

        ctx.fillStyle = '#4ade80';
        ctx.font = 'bold 26px sans-serif';
        ctx.fillText('Selada Keriting · Kelompok 6 Botanic Sync', 36, 44);

        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 20px sans-serif';
        ctx.fillText(title, 36, 76);

        ctx.fillStyle = '#94a3b8';
        ctx.font = '14px monospace';
        ctx.textAlign = 'right';
        ctx.fillText(subtitle || fmtFull(), W - 36, 44);
        ctx.fillText('Sumber: Firebase RTDB & Analisis AI', W - 36, 74);
        ctx.textAlign = 'left';
    }

    async function renderDashboard(core) {
        var W = 1280, H = 920;
        var cvs = document.createElement('canvas');
        cvs.width = W; cvs.height = H;
        var ctx = cvs.getContext('2d');
        ctx.fillStyle = '#04120c';
        ctx.fillRect(0, 0, W, H);
        drawHeader(ctx, W, 'Laporan Gambar Dashboard Pemantauan Sensor Realtime', fmtFull());

        var r = core.last();
        var ps = core.pump();
        var s = core.settings();
        var cap = core.captured ? core.captured() : [];

        // KPI boxes
        var autoOn = (core.isAutoSyncEnabled ? core.isAutoSyncEnabled() : true);
        var cards = [
            { label: 'KELEMBAPAN TANAH', val: r ? (core.num(r.tanah, 0) + ' %') : '0 %', sub: r ? core.ZN[core.zone(r.tanah)].name : 'STANDBY', color: '#22c55e' },
            { label: 'SUHU UDARA', val: r ? (core.num(core.tc(r.suhu), 1) + ' ' + core.tu()) : ('0.0 ' + core.tu()), sub: 'Sensor DHT22', color: '#f97316' },
            { label: 'KELEMBAPAN UDARA', val: r ? (core.num(r.udara, 0) + ' %') : '0 %', sub: 'Relative Humidity', color: '#38bdf8' },
            { label: 'STATUS POMPA', val: ps.known ? ps.text : 'STANDBY', sub: 'Batas ' + s.dry + '%–' + s.wet + '%', color: ps.on ? '#eab308' : '#22c55e' },
            { label: 'DATA PERMANEN CLOUD', val: cap.length + ' Data', sub: autoOn ? 'Auto-Sync ON (10m)' : 'Auto-Sync OFF', color: autoOn ? '#a855f7' : '#f87171' }
        ];
        var cw = (W - 72 - 4 * 14) / 5;
        cards.forEach(function (c, i) {
            var x = 36 + i * (cw + 14), y = 132;
            drawRoundRect(ctx, x, y, cw, 118, 12, '#091f16', 'rgba(34,197,94,0.28)');
            ctx.fillStyle = '#94a3b8'; ctx.font = 'bold 12px sans-serif'; ctx.fillText(c.label, x + 16, y + 28);
            ctx.fillStyle = c.color; ctx.font = 'bold 28px monospace'; ctx.fillText(c.val, x + 16, y + 70);
            ctx.fillStyle = '#cbd5e1'; ctx.font = '13px sans-serif'; ctx.fillText(c.sub, x + 16, y + 98);
        });

        // Main chart from DOM
        drawRoundRect(ctx, 36, 272, W - 72, 240, 12, '#071811', 'rgba(34,197,94,0.25)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 16px sans-serif';
        ctx.fillText('Grafik Pemantauan Sensor Terkini', 56, 302);
        var mainSvg = document.querySelector('#dbChMain svg');
        var mainImg = await svgToImage(mainSvg);
        if (mainImg) {
            ctx.drawImage(mainImg, 52, 314, W - 104, 186);
        } else {
            ctx.fillStyle = '#64748b'; ctx.font = '15px sans-serif';
            ctx.fillText('Belum ada grafik sensor (Menunggu data realtime ESP32)', 56, 405);
        }

        // Permanent Cloud Captured Table preview
        drawRoundRect(ctx, 36, 532, W - 72, 356, 12, '#071811', 'rgba(34,197,94,0.25)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 16px sans-serif';
        ctx.fillText('Data Asli Permanen Cloud Terbaru (Total Tersimpan: ' + cap.length + ' Data)', 56, 562);

        var cols = [56, 260, 440, 610, 790, 960, 1110];
        var heads = ['Waktu', 'Kel. Tanah', 'Suhu Udara', 'Kel. Udara', 'Kondisi', 'Pompa', 'Kematangan'];
        ctx.fillStyle = '#94a3b8'; ctx.font = 'bold 13px sans-serif';
        heads.forEach(function (hd, idx) { ctx.fillText(hd, cols[idx], 594); });
        ctx.strokeStyle = 'rgba(255,255,255,0.1)';
        ctx.beginPath(); ctx.moveTo(52, 606); ctx.lineTo(W - 52, 606); ctx.stroke();

        var show = cap.slice(0, 7);
        if (!show.length) {
            ctx.fillStyle = '#64748b'; ctx.font = '15px sans-serif';
            ctx.fillText('Belum ada data asli yang dikumpulkan ke Firebase Cloud.', 56, 660);
        } else {
            show.forEach(function (row, idx) {
                var ry = 636 + idx * 34;
                ctx.fillStyle = '#cbd5e1'; ctx.font = '13px monospace';
                var ts = row.ts || (core.fmtTimestamp ? core.fmtTimestamp(row.t) : (function () {
                    var dt = new Date(row.t);
                    return dt.toLocaleDateString('id-ID') + ' ' + pad(dt.getHours()) + ':' + pad(dt.getMinutes()) + ':' + pad(dt.getSeconds());
                })());
                ctx.fillText(ts, cols[0], ry);
                ctx.fillStyle = '#22c55e'; ctx.fillText(Number(row.tanah).toFixed(0) + ' %', cols[1], ry);
                ctx.fillStyle = '#f97316'; ctx.fillText(Number(core.tc(row.suhu)).toFixed(1) + ' ' + core.tu(), cols[2], ry);
                ctx.fillStyle = '#38bdf8'; ctx.fillText(Number(row.udara).toFixed(0) + ' %', cols[3], ry);
                ctx.fillStyle = '#e2e8f0'; ctx.fillText(row.kondisi || core.ZN[core.zone(row.tanah)].name, cols[4], ry);
                ctx.fillText(row.pump ? 'Menyala' : 'Mati', cols[5], ry);
                ctx.fillText((row.hst || 0) + ' HST (' + (row.maturity || 0) + '%)', cols[6], ry);
            });
        }
        return cvs;
    }

    async function renderLSTM() {
        var W = 1280, H = 860;
        var cvs = document.createElement('canvas');
        cvs.width = W; cvs.height = H;
        var ctx = cvs.getContext('2d');
        ctx.fillStyle = '#04120c';
        ctx.fillRect(0, 0, W, H);
        drawHeader(ctx, W, 'Laporan Gambar Prediksi Kematangan LSTM (4 Hari Ke Depan)', fmtFull());

        var hstTxt = (document.querySelector('#lstmHst') && document.querySelector('#lstmHst').textContent) || '0';
        var pctTxt = (document.querySelector('#gaugePct') && document.querySelector('#gaugePct').textContent) || '0%';
        var stgTxt = (document.querySelector('#gaugeStage') && document.querySelector('#gaugeStage').textContent) || 'STANDBY';

        drawRoundRect(ctx, 36, 128, W - 72, 74, 12, '#091f16', 'rgba(34,197,94,0.28)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 18px sans-serif';
        ctx.fillText('Umur Tanaman: ' + hstTxt + ' HST   |   Kematangan Saat Ini: ' + pctTxt + '   |   Tahap: ' + stgTxt, 56, 172);

        // 4 Day cards
        var cw = (W - 72 - 3 * 16) / 4;
        for (var d = 1; d <= 4; d++) {
            var x = 36 + (d - 1) * (cw + 16), y = 222;
            drawRoundRect(ctx, x, y, cw, 270, 12, '#071811', 'rgba(34,197,94,0.28)');
            var sub = (document.querySelector('#daySub' + d) && document.querySelector('#daySub' + d).textContent) || '';
            var dpct = (document.querySelector('#pctDay' + d) && document.querySelector('#pctDay' + d).textContent) || '0%';
            var dstg = (document.querySelector('#stageDay' + d) && document.querySelector('#stageDay' + d).textContent) || 'STANDBY';
            var dsoil = (document.querySelector('#soilDay' + d) && document.querySelector('#soilDay' + d).textContent) || '0 %';
            var dtemp = (document.querySelector('#tempDay' + d) && document.querySelector('#tempDay' + d).textContent) || '0.0 °C';
            var dhum = (document.querySelector('#humDay' + d) && document.querySelector('#humDay' + d).textContent) || '0 %';
            var dleaf = (document.querySelector('#leafDay' + d) && document.querySelector('#leafDay' + d).textContent) || '0.0 cm';

            ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 16px sans-serif'; ctx.fillText('HARI +' + d + ' ' + sub, x + 16, y + 32);
            ctx.fillStyle = '#4ade80'; ctx.font = 'bold 34px monospace'; ctx.fillText(dpct, x + 16, y + 78);
            ctx.fillStyle = '#cbd5e1'; ctx.font = '13px sans-serif'; ctx.fillText(dstg, x + 16, y + 104);
            ctx.fillStyle = '#94a3b8'; ctx.font = '13px monospace';
            ctx.fillText('Kel. Tanah : ' + dsoil, x + 16, y + 146);
            ctx.fillText('Suhu Udara : ' + dtemp, x + 16, y + 174);
            ctx.fillText('Kel. Udara : ' + dhum, x + 16, y + 202);
            ctx.fillText('Lebar Daun : ' + dleaf, x + 16, y + 230);
        }

        // Longitudinal chart
        drawRoundRect(ctx, 36, 514, W - 72, 314, 12, '#071811', 'rgba(34,197,94,0.28)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 16px sans-serif';
        ctx.fillText('Kurva Longitudinal Perkembangan Kematangan (42 HST)', 56, 544);
        var longSvg = document.querySelector('#lstmLongChart svg');
        var longImg = await svgToImage(longSvg);
        if (longImg) ctx.drawImage(longImg, 52, 558, W - 104, 250);
        return cvs;
    }

    async function renderCNN() {
        var W = 1280, H = 900;
        var cvs = document.createElement('canvas');
        cvs.width = W; cvs.height = H;
        var ctx = cvs.getContext('2d');
        ctx.fillStyle = '#04120c';
        ctx.fillRect(0, 0, W, H);
        drawHeader(ctx, W, 'Laporan Gambar Analisis Citra CNN & Perbandingan Agronomi', fmtFull());

        var sp = (document.querySelector('#cnnSpeciesResult') && document.querySelector('#cnnSpeciesResult').textContent) || 'Menunggu Citra';
        var sim = (document.querySelector('#cnnSimilarityIndex') && document.querySelector('#cnnSimilarityIndex').textContent) || '-- %';
        var lw = (document.querySelector('#cnnLeafWidthVal') && document.querySelector('#cnnLeafWidthVal').textContent) || '-- cm';
        var stg = (document.querySelector('#cnnStageBadge') && document.querySelector('#cnnStageBadge').textContent) || 'Standby';

        // Left: original & seg canvas
        drawRoundRect(ctx, 36, 128, 590, 360, 12, '#071811', 'rgba(34,197,94,0.28)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 15px sans-serif';
        ctx.fillText('Citra Asli & Segmentasi Daun CNN', 56, 158);
        var origImg = document.querySelector('#cnnOrigImg');
        var segCvs = document.querySelector('#cnnSegCanvas');
        if (origImg && origImg.style.display !== 'none' && origImg.complete && origImg.naturalWidth) {
            try { ctx.drawImage(origImg, 56, 174, 265, 290); } catch (e) { }
        } else {
            drawRoundRect(ctx, 56, 174, 265, 290, 8, '#0b1929');
            ctx.fillStyle = '#64748b'; ctx.font = '14px sans-serif'; ctx.fillText('Belum ada foto', 135, 320);
        }
        if (segCvs && segCvs.style.display !== 'none' && segCvs.width) {
            try { ctx.drawImage(segCvs, 340, 174, 265, 290); } catch (e) { }
        } else {
            drawRoundRect(ctx, 340, 174, 265, 290, 8, '#0b1929');
            ctx.fillStyle = '#64748b'; ctx.font = '14px sans-serif'; ctx.fillText('Menunggu analisis', 410, 320);
        }

        // Right: classification results
        drawRoundRect(ctx, 646, 128, 598, 360, 12, '#071811', 'rgba(34,197,94,0.28)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 16px sans-serif';
        ctx.fillText('Hasil Identifikasi & Probabilitas Kematangan', 668, 158);
        ctx.fillStyle = '#4ade80'; ctx.font = 'bold 17px sans-serif'; ctx.fillText('Spesies: ' + sp, 668, 198);
        ctx.fillStyle = '#38bdf8'; ctx.font = '15px monospace';
        ctx.fillText('Indeks Kemiripan : ' + sim, 668, 232);
        ctx.fillText('Lebar Daun       : ' + lw, 668, 262);
        ctx.fillText('Status Tahap     : ' + stg, 668, 292);

        var p1 = (document.querySelector('#probPertumbuhan') && document.querySelector('#probPertumbuhan').textContent) || '0.0%';
        var p2 = (document.querySelector('#probMendekati') && document.querySelector('#probMendekati').textContent) || '0.0%';
        var p3 = (document.querySelector('#probSiap') && document.querySelector('#probSiap').textContent) || '0.0%';
        ctx.fillStyle = '#cbd5e1'; ctx.font = '15px sans-serif';
        ctx.fillText('Masa Pertumbuhan (1-20 HST) : ' + p1, 668, 348);
        ctx.fillText('Mendekati Panen (21-35 HST) : ' + p2, 668, 382);
        ctx.fillText('Siap Panen (36-42 HST)      : ' + p3, 668, 416);

        // Bottom: comparison bar chart
        drawRoundRect(ctx, 36, 508, W - 72, 360, 12, '#071811', 'rgba(34,197,94,0.28)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 16px sans-serif';
        ctx.fillText('Perbandingan Parameter Tanaman vs Standar Ideal Siap Panen', 56, 538);
        var compSvg = document.querySelector('#cnnComparisonChart svg');
        var compImg = await svgToImage(compSvg);
        if (compImg) ctx.drawImage(compImg, 56, 554, W - 112, 296);
        return cvs;
    }

    async function renderHistory(core) {
        var W = 1280, H = 860;
        var cvs = document.createElement('canvas');
        cvs.width = W; cvs.height = H;
        var ctx = cvs.getContext('2d');
        ctx.fillStyle = '#04120c';
        ctx.fillRect(0, 0, W, H);
        var cap = core.captured ? core.captured() : [];
        drawHeader(ctx, W, 'Laporan Gambar History Pengambilan Data Asli (' + cap.length + ' Data)', fmtFull());

        drawRoundRect(ctx, 36, 132, W - 72, 694, 12, '#071811', 'rgba(34,197,94,0.28)');
        var cols = [56, 250, 390, 520, 660, 780, 960];
        var heads = ['Waktu', 'Tanah (%)', 'Suhu', 'Udara (%)', 'Pompa', 'Hasil LSTM', 'Hasil CNN'];
        ctx.fillStyle = '#94a3b8'; ctx.font = 'bold 14px sans-serif';
        heads.forEach(function (hd, i) { ctx.fillText(hd, cols[i], 170); });
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.beginPath(); ctx.moveTo(52, 184); ctx.lineTo(W - 52, 184); ctx.stroke();

        var show = cap.slice(0, 16);
        if (!show.length) {
            ctx.fillStyle = '#64748b'; ctx.font = '16px sans-serif';
            ctx.fillText('Belum ada data riwayat asli yang dikumpulkan.', 56, 240);
        } else {
            show.forEach(function (row, idx) {
                var ry = 216 + idx * 38;
                var ts = row.ts || (core.fmtTimestamp ? core.fmtTimestamp(row.t) : (function () {
                    var dt = new Date(row.t);
                    return dt.toLocaleDateString('id-ID') + ' ' + pad(dt.getHours()) + ':' + pad(dt.getMinutes()) + ':' + pad(dt.getSeconds());
                })());
                ctx.fillStyle = '#cbd5e1'; ctx.font = '13px monospace';
                ctx.fillText(ts, cols[0], ry);
                ctx.fillStyle = '#22c55e'; ctx.fillText(Number(row.tanah).toFixed(1) + '%', cols[1], ry);
                ctx.fillStyle = '#f97316'; ctx.fillText(Number(core.tc(row.suhu)).toFixed(1) + ' ' + core.tu(), cols[2], ry);
                ctx.fillStyle = '#38bdf8'; ctx.fillText(Number(row.udara).toFixed(1) + '%', cols[3], ry);
                ctx.fillStyle = '#e2e8f0'; ctx.fillText(row.pump ? 'Menyala' : 'Mati', cols[4], ry);
                ctx.fillText(String(row.lstm || '—').slice(0, 20), cols[5], ry);
                ctx.fillText(String(row.cnn || '—').slice(0, 26), cols[6], ry);
            });
        }
        return cvs;
    }

    async function renderCamera(core) {
        var camimg = document.querySelector('#camimg');
        if (camimg && !camimg.hidden && camimg.naturalWidth) {
            var cvs = document.createElement('canvas');
            cvs.width = camimg.naturalWidth; cvs.height = camimg.naturalHeight;
            try {
                cvs.getContext('2d').drawImage(camimg, 0, 0);
                // Test readability
                cvs.toDataURL('image/jpeg', 0.9);
                return cvs;
            } catch (e) {
                // Fallback proxy hanya dijalankan bila Auto-Sync aktif (mencegah request kamera saat OFF)
                var autoOn = !(core && core.isAutoSyncEnabled) || core.isAutoSyncEnabled();
                var s = core.settings();
                if (autoOn && s && s.camIp) {
                    var res = await fetch('/api/camera/snapshot?ip=' + encodeURIComponent(s.camIp));
                    if (res.ok) {
                        var blob = await res.blob();
                        var url = URL.createObjectURL(blob);
                        var im = new Image();
                        await new Promise(function (ok, err) { im.onload = ok; im.onerror = err; im.src = url; });
                        cvs.width = im.naturalWidth; cvs.height = im.naturalHeight;
                        cvs.getContext('2d').drawImage(im, 0, 0);
                        URL.revokeObjectURL(url);
                        return cvs;
                    }
                }
            }
        }
        // Fallback summary card for Camera page
        var W = 1000, H = 560;
        var cvs2 = document.createElement('canvas');
        cvs2.width = W; cvs2.height = H;
        var ctx = cvs2.getContext('2d');
        ctx.fillStyle = '#04120c'; ctx.fillRect(0, 0, W, H);
        drawHeader(ctx, W, 'Laporan Gambar Kamera ESP32-CAM', fmtFull());
        var imgs = document.querySelectorAll('#gallery img');
        if (imgs.length) {
            var n = Math.min(imgs.length, 4);
            var cw = (W - 72 - (n - 1) * 16) / n;
            for (var i = 0; i < n; i++) {
                try { ctx.drawImage(imgs[i], 36 + i * (cw + 16), 140, cw, 340); } catch (e) { }
            }
        } else {
            ctx.fillStyle = '#94a3b8'; ctx.font = '18px sans-serif';
            ctx.fillText('Kamera ESP32-CAM standby & galeri sesi ini masih kosong.', 36, 260);
        }
        return cvs2;
    }

    async function renderSettings(core) {
        var W = 1080, H = 540;
        var cvs = document.createElement('canvas');
        cvs.width = W; cvs.height = H;
        var ctx = cvs.getContext('2d');
        ctx.fillStyle = '#04120c'; ctx.fillRect(0, 0, W, H);
        drawHeader(ctx, W, 'Laporan Gambar Konfigurasi & Ambang Batas Sistem', fmtFull());
        var s = core.settings();
        drawRoundRect(ctx, 36, 134, W - 72, 360, 12, '#071811', 'rgba(34,197,94,0.28)');
        ctx.fillStyle = '#e2e8f0'; ctx.font = '16px monospace';
        var lines = [
            'URL Firebase      : ' + s.firebase,
            'Batas Tanah Kering: <= ' + s.dry + ' % (Pompa ON)',
            'Batas Tanah Basah : >= ' + s.wet + ' % (Pompa OFF)',
            'Satuan Suhu       : ' + (s.unit === 'F' ? 'Fahrenheit (°F)' : 'Celsius (°C)'),
            'IP Kamera ESP32   : ' + (s.camIp || 'Belum diatur'),
            'Email Laporan     : ' + (s.reportEmail || '-')
        ];
        lines.forEach(function (ln, idx) { ctx.fillText(ln, 60, 190 + idx * 46); });
        return cvs;
    }

    function gatherSafeCssText() {
        var chunks = [];
        for (var i = 0; i < document.styleSheets.length; i++) {
            var sheet = document.styleSheets[i];
            try {
                if (sheet.href && sheet.href.indexOf('fonts.googleapis.com') >= 0) continue;
                var rules = sheet.cssRules || sheet.rules;
                if (!rules) continue;
                for (var j = 0; j < rules.length; j++) {
                    var css = rules[j].cssText || '';
                    if (/https?:\/\/fonts\./i.test(css) || /@import/i.test(css)) continue;
                    css = css.replace(/url\((["']?)https?:\/\/[^)]+\1\)/gi, 'none');
                    chunks.push(css);
                }
            } catch (e) { }
        }
        return chunks.join('\n');
    }

    function inlineSafeImagesAndCanvases(liveRoot, cloneRoot) {
        var liveCanvases = liveRoot.querySelectorAll('canvas');
        var cloneCanvases = cloneRoot.querySelectorAll('canvas');
        for (var i = 0; i < liveCanvases.length && i < cloneCanvases.length; i++) {
            var lc = liveCanvases[i];
            var cc = cloneCanvases[i];
            if (!lc.width || !lc.height || lc.style.display === 'none') continue;
            try {
                var png = lc.toDataURL('image/png');
                var im = document.createElement('img');
                im.setAttribute('src', png);
                im.setAttribute('alt', lc.getAttribute('aria-label') || 'Grafik');
                im.style.cssText = cc.style.cssText + ';width:' + (lc.clientWidth || lc.width) + 'px;height:' + (lc.clientHeight || lc.height) + 'px;max-width:100%;object-fit:contain;';
                if (cc.className) im.className = cc.className;
                cc.parentNode.replaceChild(im, cc);
            } catch (e) { }
        }

        var liveImgs = liveRoot.querySelectorAll('img');
        var cloneImgs = cloneRoot.querySelectorAll('img');
        for (var k = 0; k < liveImgs.length && k < cloneImgs.length; k++) {
            var li = liveImgs[k];
            var ci = cloneImgs[k];
            var src = li.getAttribute('src') || li.src || '';
            if (!src || li.hidden || li.style.display === 'none') {
                ci.style.display = 'none';
                ci.removeAttribute('src');
                continue;
            }
            if (src.indexOf('data:') === 0) {
                ci.setAttribute('src', src);
                continue;
            }
            try {
                if (li.complete && li.naturalWidth > 0) {
                    var tc = document.createElement('canvas');
                    tc.width = li.naturalWidth; tc.height = li.naturalHeight;
                    tc.getContext('2d').drawImage(li, 0, 0);
                    ci.setAttribute('src', tc.toDataURL('image/jpeg', 0.9));
                } else {
                    ci.style.display = 'none';
                    ci.removeAttribute('src');
                }
            } catch (e) {
                ci.style.display = 'none';
                ci.removeAttribute('src');
            }
        }

        var liveInputs = liveRoot.querySelectorAll('input, select, textarea');
        var cloneInputs = cloneRoot.querySelectorAll('input, select, textarea');
        for (var m = 0; m < liveInputs.length && m < cloneInputs.length; m++) {
            var lv = liveInputs[m];
            var cv = cloneInputs[m];
            if (lv.tagName === 'INPUT') {
                if (lv.type === 'checkbox' || lv.type === 'radio') {
                    if (lv.checked) cv.setAttribute('checked', 'checked');
                    else cv.removeAttribute('checked');
                } else {
                    cv.setAttribute('value', lv.value || '');
                }
            } else if (lv.tagName === 'TEXTAREA') {
                cv.textContent = lv.value || '';
            } else if (lv.tagName === 'SELECT') {
                var opts = cv.querySelectorAll('option');
                for (var oi = 0; oi < opts.length; oi++) {
                    if (oi === lv.selectedIndex) opts[oi].setAttribute('selected', 'selected');
                    else opts[oi].removeAttribute('selected');
                }
            }
        }
    }

    function captureExactDomCanvas(pageId) {
        return new Promise(function (resolve) {
            try {
                var mainEl = document.querySelector('.main');
                var headEl = document.querySelector('.pagehead');
                var pageEl = document.getElementById('p-' + pageId);
                if (!mainEl || !pageEl) return resolve(null);

                var wasHidden = pageEl.hasAttribute('hidden');
                if (wasHidden) pageEl.removeAttribute('hidden');

                var W = Math.max(920, Math.round(mainEl.getBoundingClientRect().width || 1120));
                var wrapper = document.createElement('div');
                wrapper.className = 'main';
                wrapper.style.width = W + 'px';
                wrapper.style.padding = '20px';
                wrapper.style.boxSizing = 'border-box';

                if (headEl) {
                    var hc = headEl.cloneNode(true);
                    inlineSafeImagesAndCanvases(headEl, hc);
                    wrapper.appendChild(hc);
                }
                var pc = pageEl.cloneNode(true);
                pc.removeAttribute('hidden');
                inlineSafeImagesAndCanvases(pageEl, pc);
                wrapper.appendChild(pc);

                if (wasHidden) pageEl.setAttribute('hidden', '');

                var headH = headEl ? Math.round(headEl.getBoundingClientRect().height || 88) : 0;
                var pageH = Math.round(pageEl.scrollHeight || pageEl.getBoundingClientRect().height || 720);
                var H = Math.min(3400, Math.max(540, headH + pageH + 72));

                var themeAttr = document.documentElement.getAttribute('data-theme') || '';
                var rootStyle = window.getComputedStyle(document.documentElement);
                var bodyStyle = window.getComputedStyle(document.body);
                var varDecls = [];
                ['--bg', '--surface', '--surface-2', '--line', '--fg', '--muted', '--ink', '--on-ink', '--dry', '--ok', '--wet', '--temp', '--bad', '--f-display', '--f-body', '--f-mono'].forEach(function (vn) {
                    var val = rootStyle.getPropertyValue(vn);
                    if (val) varDecls.push(vn + ':' + val.trim() + ';');
                });
                var bodyBg = bodyStyle.backgroundColor || '#03140d';
                var bodyImg = bodyStyle.backgroundImage || 'none';
                var cssText = gatherSafeCssText();

                var hostWrap = document.createElement('div');
                hostWrap.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
                if (themeAttr) hostWrap.setAttribute('data-theme', themeAttr);
                hostWrap.style.cssText = 'width:' + W + 'px;min-height:' + H + 'px;margin:0;padding:0;background-color:' + bodyBg + ';background-image:' + bodyImg + ';color:var(--fg,#e2fced);font-family:"IBM Plex Sans","Segoe UI",system-ui,sans-serif;';

                var styleEl = document.createElement('style');
                styleEl.textContent = cssText + '\n.app-snap-root{' + varDecls.join('') + '}\n.app-snap-root input[type="range"]{accent-color:#22c55e;}';
                hostWrap.className = 'app-snap-root';
                hostWrap.appendChild(styleEl);
                hostWrap.appendChild(wrapper);

                var xhtml = new XMLSerializer().serializeToString(hostWrap);
                var svgStr = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' +
                    '<foreignObject x="0" y="0" width="100%" height="100%">' + xhtml + '</foreignObject></svg>';

                var img = new Image();
                img.onload = function () {
                    try {
                        var scale = W <= 1150 ? 1.25 : 1;
                        var cvs = document.createElement('canvas');
                        cvs.width = Math.round(W * scale);
                        cvs.height = Math.round(H * scale);
                        var ctx = cvs.getContext('2d');
                        ctx.fillStyle = '#03140d';
                        ctx.fillRect(0, 0, cvs.width, cvs.height);
                        ctx.scale(scale, scale);
                        ctx.drawImage(img, 0, 0, W, H);
                        // Test taint before resolving
                        cvs.toDataURL('image/jpeg', 0.5);
                        resolve(cvs);
                    } catch (e2) {
                        resolve(null);
                    }
                };
                img.onerror = function () { resolve(null); };
                img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
            } catch (err) {
                resolve(null);
            }
        });
    }

    async function capturePage(pageId, core) {
        var pid = pageId || (core && core.current && core.current()) || 'dashboard';
        var cvs = await captureExactDomCanvas(pid);
        if (!cvs) {
            if (pid === 'dashboard') cvs = await renderDashboard(core);
            else if (pid === 'lstm') cvs = await renderLSTM();
            else if (pid === 'cnn') cvs = await renderCNN();
            else if (pid === 'history') cvs = await renderHistory(core);
            else if (pid === 'kamera') cvs = await renderCamera(core);
            else cvs = await renderSettings(core);
        }

        var fname = 'selada_' + pid + '_' + stampStr() + '.jpeg';
        await saveCanvasJpeg(cvs, fname);
        if (core && core.toast) core.toast('Tampilan halaman "' + pid + '" disimpan sebagai gambar .jpeg: ' + fname);
        return fname;
    }

    window.SeladaSnapshot = { capturePage: capturePage };
})();
