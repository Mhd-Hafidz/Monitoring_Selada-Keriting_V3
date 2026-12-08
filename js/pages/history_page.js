/* js/pages/history_page.js - Halaman History: Riwayat data asli yang dikumpulkan permanen (Maks. 2.000 data) & Analisis CNN */
(function () {
    'use strict';

    var MAX_RECORDS = 2000;
    var PAGE_SIZE = 15;

    function $(s) { return document.querySelector(s); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function formatDateTime(t) {
        var d = new Date(t);
        if (isNaN(d.getTime())) return '—';
        var Y = d.getFullYear();
        var M = String(d.getMonth() + 1).padStart(2, '0');
        var D = String(d.getDate()).padStart(2, '0');
        var h = String(d.getHours()).padStart(2, '0');
        var m = String(d.getMinutes()).padStart(2, '0');
        var s = String(d.getSeconds()).padStart(2, '0');
        return Y + '-' + M + '-' + D + ' ' + h + ':' + m + ':' + s;
    }

    /* ── Module ── */
    window.SeladaModules = window.SeladaModules || [];
    window.SeladaModules.push(function (core) {

        var currentPage = 1;
        var searchTerm = '';
        var initialized = false;

        function getRecords() {
            return (core.captured ? core.captured() : []) || [];
        }

        function filterRecords() {
            var records = getRecords();
            if (!searchTerm.trim()) return records;
            var q = searchTerm.toLowerCase();
            return records.filter(function (r) {
                var timeStr = String(r.ts || (core.fmtTimestamp ? core.fmtTimestamp(r.t) : formatDateTime(r.t))).toLowerCase();
                var soilStr = String(r.tanah);
                var suhuStr = String(r.suhu);
                var humStr  = String(r.udara);
                var pumpStr = r.pump ? 'menyala' : 'mati';
                var modeStr = (r.mode || '').toLowerCase();
                var ketStr  = (r.keterangan || '').toLowerCase();
                var lstmStr = (r.lstm || '').toLowerCase();
                var cnnStr  = (r.cnn || '').toLowerCase();
                return timeStr.includes(q) || soilStr.includes(q) || suhuStr.includes(q) ||
                       humStr.includes(q) || pumpStr.includes(q) || modeStr.includes(q) ||
                       ketStr.includes(q) || lstmStr.includes(q) || cnnStr.includes(q);
            });
        }

        function renderTable() {
            if (core.updateAutoSyncUI) core.updateAutoSyncUI();
            var tbody = $('#histTableBody');
            var countEl = $('#histCount');
            var pagination = $('#histPagination');
            var pageNum = $('#histPageNum');
            if (!tbody) return;

            var records = getRecords();
            var filtered = filterRecords();
            var total = filtered.length;

            if (!total) {
                tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:36px 14px;color:var(--muted)">' +
                    (records.length
                        ? 'Tidak ada data yang cocok dengan pencarian "' + esc(searchTerm) + '".'
                        : 'Belum ada data asli yang dikumpulkan. Sistem mengambil otomatis setiap 10 menit atau klik tombol <b>"Ambil Sekarang"</b>.') +
                    '</td></tr>';
                if (countEl) countEl.textContent = 'Menampilkan 0 dari ' + records.length + ' data asli.';
                if (pagination) pagination.style.display = 'none';
                return;
            }

            var maxPages = Math.ceil(total / PAGE_SIZE) || 1;
            if (currentPage > maxPages) currentPage = maxPages;
            if (currentPage < 1) currentPage = 1;

            var startIdx = (currentPage - 1) * PAGE_SIZE;
            var endIdx = Math.min(startIdx + PAGE_SIZE, total);
            var pageItems = filtered.slice(startIdx, endIdx);

            var html = '';
            pageItems.forEach(function (r) {
                var z = core.zone ? core.zone(r.tanah) : (r.tanah <= 65 ? 'dry' : (r.tanah >= 78 ? 'wet' : 'ok'));
                var znColor = z === 'ok' ? 'var(--ok)' : (z === 'dry' ? 'var(--dry)' : 'var(--wet)');
                var znName = z === 'ok' ? 'Normal' : (z === 'dry' ? 'Kering' : 'Basah');
                var calcH = core.calcHst ? core.calcHst(r.t) : 11;
                var hstVal = (Number(r.hst) > 0 && !(Number(r.hst) <= 10 && calcH >= 11)) ? Number(r.hst) : calcH;
                var stg = core.stageForHst ? core.stageForHst(hstVal) : { name: hstVal <= 21 ? 'Bibit' : (hstVal <= 34 ? 'Mendekati Panen' : 'Siap Panen'), pct: Math.min(100, Math.round(hstVal * 100 / 42)), color: '--ok' };
                var lstmLabel = (r.lstm && String(r.lstm).toLowerCase().indexOf('benih') !== 0)
                    ? r.lstm
                    : (stg.name + ' (' + hstVal + ' HST · ' + stg.pct + '%)');

                var pumpHtml = r.pump
                    ? '<span class="pump on" style="font-size:11px;padding:3px 8px">Menyala</span>'
                    : '<span class="pump" style="font-size:11px;padding:3px 8px">Mati</span>';

                var soilHtml = '<span class="pill" style="--z:' + znColor + ';font-size:11px;padding:2px 8px">' +
                               Number(r.tanah).toFixed(1).replace(/\.0$/, '') + '% · ' + znName + '</span>';

                var tsDisp = r.ts || (core.fmtTimestamp ? core.fmtTimestamp(r.t) : formatDateTime(r.t));
                var modeLabel = r.mode || 'Firebase Cloud';
                var ketTitle = r.keterangan ? (' title="' + esc(r.keterangan) + '"') : '';
                var ketSub = r.keterangan
                    ? ('<small style="display:block;font-size:10.5px;color:var(--muted);margin-top:2px">' + esc(Number(r.data_baru) > 0 ? 'Data Sensor Baru' : 'Sensor Tetap') + '</small>')
                    : '';

                html += '<tr style="border-bottom:1px solid var(--line);transition:background .15s">' +
                    '<td style="padding:10px 14px;font-family:var(--f-mono);font-size:12px;white-space:nowrap">' + esc(tsDisp) + ' <small style="color:var(--muted);font-size:10px">WIB</small></td>' +
                    '<td style="padding:10px 14px"><span class="hst-badge">' + hstVal + ' HST</span></td>' +
                    '<td style="padding:10px 14px">' + soilHtml + '</td>' +
                    '<td style="padding:10px 14px;font-family:var(--f-mono)">' + Number(core.tc ? core.tc(r.suhu) : r.suhu).toFixed(1) + ' ' + (core.tu ? core.tu() : '°C') + '</td>' +
                    '<td style="padding:10px 14px;font-family:var(--f-mono)">' + Number(r.udara).toFixed(1).replace(/\.0$/, '') + ' %</td>' +
                    '<td style="padding:10px 14px">' + pumpHtml + '</td>' +
                    '<td style="padding:10px 14px;font-size:12px;color:var(--fg)"' + ketTitle + '>' + esc(modeLabel) + ketSub + '</td>' +
                    '<td style="padding:10px 14px;font-size:12px"><span class="pill" style="--z:var(' + stg.color + ');font-size:11px;padding:2px 8px">' + esc(lstmLabel) + '</span></td>' +
                    '<td style="padding:10px 14px;font-size:12px"><span class="pill" style="--z:var(--ok);font-size:11px;padding:2px 8px">' + esc(r.cnn || '—') + '</span></td>' +
                    '<td style="padding:10px 14px;text-align:center"><button type="button" class="btn-row-del" data-hist-del="' + esc(r.id) + '">🗑️ Hapus</button></td>' +
                    '</tr>';
            });

            tbody.innerHTML = html;

            if (countEl) {
                countEl.textContent = 'Menampilkan ' + (startIdx + 1) + '–' + endIdx + ' dari ' + total + ' data asli' +
                    (records.length !== total ? ' (difilter dari ' + records.length + ' data)' : '') + '.';
            }

            if (pagination) {
                if (maxPages > 1) {
                    pagination.style.display = 'flex';
                    if (pageNum) pageNum.textContent = currentPage + ' / ' + maxPages;
                    var prevBtn = $('#histPrev');
                    var nextBtn = $('#histNext');
                    if (prevBtn) prevBtn.disabled = (currentPage <= 1);
                    if (nextBtn) nextBtn.disabled = (currentPage >= maxPages);
                } else {
                    pagination.style.display = 'none';
                }
            }
        }

        function exportCSV() {
            var filtered = filterRecords();
            if (!filtered.length) {
                core.toast('Tidak ada data histori asli untuk diekspor.');
                return;
            }

            var csvRows = [];
            csvRows.push(['Timestamp (WIB)', 'HST', 'Soil (%)', 'Suhu (C)', 'Kelembapan (%)', 'Pompa', 'Mode', 'Keterangan Siklus', 'Hasil LSTM', 'Hasil CNN'].join(','));

            filtered.forEach(function (r) {
                var hstVal = Number(r.hst) > 0 ? Number(r.hst) : (core.calcHst ? core.calcHst(r.t) : 11);
                var tsVal = r.ts || (core.fmtTimestamp ? core.fmtTimestamp(r.t) : formatDateTime(r.t));
                var row = [
                    '"' + tsVal + '"',
                    hstVal,
                    Number(r.tanah).toFixed(1),
                    Number(r.suhu).toFixed(1),
                    Number(r.udara).toFixed(1),
                    r.pump ? 'Menyala' : 'Mati',
                    '"' + String(r.mode || 'Firebase Cloud').replace(/"/g, '""') + '"',
                    '"' + String(r.keterangan || '').replace(/"/g, '""') + '"',
                    '"' + String(r.lstm || '—').replace(/"/g, '""') + '"',
                    '"' + String(r.cnn || '—').replace(/"/g, '""') + '"'
                ];
                csvRows.push(row.join(','));
            });

            var csvString = csvRows.join('\r\n');
            var blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            var nowStr = new Date().toISOString().slice(0, 10);
            a.href = url;
            a.download = 'history_selada_asli_' + nowStr + '.csv';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            core.toast('Export CSV (' + filtered.length + ' baris) berhasil diunduh.');
        }

        function clearHistory() {
            var records = getRecords();
            if (!records.length) {
                core.toast('Riwayat histori sudah kosong.');
                return;
            }
            if (!confirm('Hapus seluruh riwayat data asli permanen (' + records.length + ' data)?')) return;
            if (core.clearCaptured) core.clearCaptured();
            currentPage = 1;
            renderTable();
            core.toast('Seluruh riwayat histori berhasil dihapus.');
        }

        function setupEvents() {
            if (initialized) return;
            initialized = true;

            var searchInput = $('#histSearch');
            if (searchInput) {
                searchInput.addEventListener('input', function (e) {
                    searchTerm = e.target.value;
                    currentPage = 1;
                    renderTable();
                });
            }

            var exportXlsxBtn = $('#histExportXlsx');
            if (exportXlsxBtn) {
                exportXlsxBtn.addEventListener('click', function () {
                    if (core.downloadCapturedExcel) core.downloadCapturedExcel();
                });
            }

            var exportBtn = $('#histExportCsv');
            if (exportBtn) {
                exportBtn.addEventListener('click', exportCSV);
            }

            var snapBtn = $('#histSnapshotBtn');
            if (snapBtn) {
                snapBtn.addEventListener('click', function () {
                    if (window.SeladaSnapshot) window.SeladaSnapshot.capturePage('history', core);
                });
            }

            var histRefreshBtn = $('#histRefreshBtn');
            if (histRefreshBtn) {
                histRefreshBtn.addEventListener('click', function () {
                    if (core.refreshAll) core.refreshAll(this);
                    else renderTable();
                });
            }

            var clearBtn = $('#histClear');
            if (clearBtn) {
                clearBtn.addEventListener('click', clearHistory);
            }

            var tbody = $('#histTableBody');
            if (tbody) {
                tbody.addEventListener('click', function (e) {
                    var btn = e.target.closest('[data-hist-del]');
                    if (!btn) return;
                    var id = btn.getAttribute('data-hist-del');
                    if (core.deleteCaptured) core.deleteCaptured(id);
                });
            }

            var prevBtn = $('#histPrev');
            if (prevBtn) {
                prevBtn.addEventListener('click', function () {
                    if (currentPage > 1) {
                        currentPage--;
                        renderTable();
                    }
                });
            }

            var nextBtn = $('#histNext');
            if (nextBtn) {
                nextBtn.addEventListener('click', function () {
                    var total = filterRecords().length;
                    var maxPages = Math.ceil(total / PAGE_SIZE) || 1;
                    if (currentPage < maxPages) {
                        currentPage++;
                        renderTable();
                    }
                });
            }
        }

        return {
            id: 'history',
            o: 45,
            name: 'History',
            sub: 'Riwayat data asli yang dikumpulkan setiap pengambilan data & hasil analisis CNN',
            ic: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/>',
            init: function () {
                /* Sinkron langsung dengan core.captured() */
            },
            enter: function () {
                setupEvents();
                renderTable();
            },
            render: function () {
                renderTable();
            },
            leave: function () { }
        };
    });

})();
