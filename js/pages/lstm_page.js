/* js/pages/lstm_page.js - Halaman LSTM: Prediksi 4 Fase (Benih -> Bibit -> Mendekati Panen -> Masa Panen) & Siklus 42 Hari
   Terintegrasi otomatis dengan TimeDistributed CNN-LSTM saat foto selada keriting diunggah dari halaman CNN.
*/
(function () {
    'use strict';

    /* ── Konstanta 4 Fase Kematangan Selada Keriting (Siklus 42 Hari) ── */
    var STAGE0_MAX = 25;   // <= 10 HST (< 25%) : Benih (Sudah lewat 10 hari)
    var STAGE1_MAX = 65;   // 11-27 HST (25-<65%): Bibit
    var STAGE2_MAX = 85;   // 28-37 HST (65-<85%): Mendekati Panen
                           // 38-42 HST (>= 85%) : Masa Panen / Siap Panen

    var HARVEST_TARGET_DEFAULT = 42;
    var CIRC = 339.3; // 2 * Math.PI * 54

    var BOTANICAL_SVGS = {
        sprout: '<svg viewBox="0 0 40 40" fill="none" class="botanic-stage-svg sprout" xmlns="http://www.w3.org/2000/svg" style="width:34px;height:34px;display:inline-block;vertical-align:middle">' +
            '<circle cx="20" cy="20" r="18" fill="rgba(163,230,53,0.16)" stroke="#a3e635" stroke-width="1.5" stroke-dasharray="2 2"/>' +
            '<path d="M20 30V21" stroke="#84cc16" stroke-width="2.4" stroke-linecap="round"/>' +
            '<path d="M20 23C17 19 13 20 12 22.5C11.5 25 16 26.5 20 23Z" fill="#bef264" stroke="#65a30d" stroke-width="1.2"/>' +
            '<ellipse cx="20" cy="30" rx="4.5" ry="2.5" fill="#65a30d"/>' +
            '</svg>',
        expanding: '<svg viewBox="0 0 40 40" fill="none" class="botanic-stage-svg expanding" xmlns="http://www.w3.org/2000/svg" style="width:34px;height:34px;display:inline-block;vertical-align:middle">' +
            '<circle cx="20" cy="20" r="18" fill="rgba(56,189,248,0.16)" stroke="#38bdf8" stroke-width="1.5"/>' +
            '<path d="M20 33V14" stroke="#0284c7" stroke-width="2.5" stroke-linecap="round"/>' +
            '<path d="M20 25C13 18 6 21 5 27C4 32 12 34 20 25Z" fill="#38bdf8" stroke="#0284c7" stroke-width="1.2"/>' +
            '<path d="M20 21C27 14 34 17 35 23C36 28 28 30 20 21Z" fill="#34d399" stroke="#059669" stroke-width="1.2"/>' +
            '<path d="M20 13C16 8 11 9 10 12C9 15 15 17 20 13Z" fill="#7dd3fc" stroke="#0284c7" stroke-width="1"/>' +
            '</svg>',
        crisphead: '<svg viewBox="0 0 40 40" fill="none" class="botanic-stage-svg crisphead" xmlns="http://www.w3.org/2000/svg" style="width:34px;height:34px;display:inline-block;vertical-align:middle">' +
            '<circle cx="20" cy="20" r="18" fill="rgba(234,179,8,0.18)" stroke="#eab308" stroke-width="1.5"/>' +
            '<path d="M10 23C7 18 11 12 17 12C19 9 23 9 26 12C32 12 36 18 33 23C35 28 30 34 24 33C22 35 18 35 15 33C9 34 5 28 10 23Z" fill="#22c55e" stroke="#15803d" stroke-width="1.3"/>' +
            '<path d="M13 22C11 17 15 14 20 14C25 14 28 17 27 22C28 26 25 30 20 30C15 30 12 26 13 22Z" fill="#86efac" stroke="#16a34a" stroke-width="1.2"/>' +
            '<path d="M17 21C16 18 17 16 20 16C23 16 24 18 23 21C24 24 22 25 20 25C18 25 16 24 17 21Z" fill="#facc15" stroke="#ca8a04" stroke-width="1"/>' +
            '</svg>',
        harvest: '<svg viewBox="0 0 40 40" fill="none" class="botanic-stage-svg harvest-prime" xmlns="http://www.w3.org/2000/svg" style="width:34px;height:34px;display:inline-block;vertical-align:middle">' +
            '<circle cx="20" cy="20" r="18" fill="rgba(34,197,94,0.25)" stroke="#22c55e" stroke-width="1.8"/>' +
            '<path d="M8 22C5 15 11 9 17 10C20 7 24 7 27 10C33 9 38 15 35 22C38 29 33 36 26 35C23 37 18 37 14 35C7 36 3 29 8 22Z" fill="#15803d" stroke="#166534" stroke-width="1.3"/>' +
            '<path d="M12 22C10 17 14 13 20 13C26 13 30 17 28 22C30 27 26 31 20 31C14 31 10 27 12 22Z" fill="#22c55e" stroke="#15803d" stroke-width="1.3"/>' +
            '<path d="M15 22C14 19 17 15 20 15C23 15 26 19 25 22C26 25 23 28 20 28C17 28 14 25 15 22Z" fill="#86efac" stroke="#16a34a" stroke-width="1.1"/>' +
            '<path d="M20 3L21.5 6.5L25 7L22.5 9.5L23 13L20 11.2L17 13L17.5 9.5L15 7L18.5 6.5L20 3Z" fill="#fbbf24" stroke="#d97706" stroke-width="0.8"/>' +
            '</svg>'
    };

    var PHASE_DEFS = [
        { phase: 1, name: 'Benih', hstRange: '1–10 HST (Sudah Lewat)', hstMid: 5, defaultPct: 14, icon: BOTANICAL_SVGS.sprout, badgeColor: '#a3e635', badgeBg: 'rgba(163,230,53,0.16)', color: '--ok' },
        { phase: 2, name: 'Bibit', hstRange: '11–27 HST', hstMid: 11, defaultPct: 35, icon: BOTANICAL_SVGS.expanding, badgeColor: '#38bdf8', badgeBg: 'rgba(56,189,248,0.16)', color: '--ok' },
        { phase: 3, name: 'Mendekati Panen', hstRange: '28–37 HST', hstMid: 32, defaultPct: 74, icon: BOTANICAL_SVGS.crisphead, badgeColor: '#facc15', badgeBg: 'rgba(234,179,8,0.16)', color: '--dry' },
        { phase: 4, name: 'Masa Panen', hstRange: '38–42 HST', hstMid: 42, defaultPct: 95, icon: BOTANICAL_SVGS.harvest, badgeColor: '#4ade80', badgeBg: 'rgba(34,197,94,0.22)', color: '--bad' }
    ];

    function stageInfo(pct) {
        if (pct < STAGE0_MAX) return { phase: 1, name: 'Benih', color: '--ok', short: 'Benih', badgeColor: '#a3e635', badgeBg: 'rgba(163,230,53,0.16)' };
        if (pct < STAGE1_MAX) return { phase: 2, name: 'Bibit', color: '--ok', short: 'Bibit', badgeColor: '#38bdf8', badgeBg: 'rgba(56,189,248,0.16)' };
        if (pct < STAGE2_MAX) return { phase: 3, name: 'Mendekati Panen', color: '--dry', short: 'Mendekati Panen', badgeColor: '#facc15', badgeBg: 'rgba(234,179,8,0.16)' };
        return { phase: 4, name: 'Masa Panen', color: '--bad', short: 'Siap Panen', badgeColor: '#4ade80', badgeBg: 'rgba(34,197,94,0.22)' };
    }

    function sigmoidAct(z) { return 1 / (1 + Math.exp(-z)); }
    function tanhAct(z) {
        if (Math.tanh) return Math.tanh(z);
        var e2 = Math.exp(2 * z);
        return (e2 - 1) / (e2 + 1);
    }
    function atanhAct(v) {
        var c = Math.max(-0.985, Math.min(0.985, v));
        return 0.5 * Math.log((1 + c) / (1 - c));
    }

    window.SeladaModules = window.SeladaModules || [];
    window.SeladaModules.push(function (core) {

        var $ = function (s) { return document.querySelector(s); };
        var TIMELINE_KEY = 'selada_lstm_cnn_timeline_v1';

        var DEFAULT_BIBIT_DAY = 11;
        var harvestDay = HARVEST_TARGET_DEFAULT;
        var cardImages = { 1: null, 2: null, 3: null, 4: null };
        var cnnTimeline = {
            startTs: null,
            sliderDay: DEFAULT_BIBIT_DAY,
            sliderActive: false,
            activePhase: 0,
            activePct: 0,
            slots: { 1: null, 2: null, 3: null, 4: null },
            deletedSlots: {},
            dailyForecast: [],
            clearedByUser: false
        };
        var phaseCardsData = [];
        var dailyForecastRows = [];
        var currentModalDay = 1;
        var targetUploadDay = 1;

        function saveLSTMCardData() {
            try {
                localStorage.setItem('selada_lstm_card_images', JSON.stringify(cardImages));
                localStorage.setItem(TIMELINE_KEY, JSON.stringify(cnnTimeline));
            } catch (e) { }
            if (core && core.backupNow) core.backupNow('lstm');
        }

        function currentSensorSnapshot() {
            var r = (core && core.last) ? core.last() : null;
            if (!r && core && core.captured) {
                var caps = core.captured();
                if (Array.isArray(caps) && caps.length) r = caps[0];
            }
            if (!r) return { hasSensor: false, soil: 0, temp: 0, hum: 0 };
            return {
                hasSensor: true,
                soil: Number(r.tanah) || 0,
                temp: Number(r.suhu) || 0,
                hum: Number(r.udara) || 0
            };
        }

        /* ── Urutan Hari -> Fase & Persentase Siklus 42 Hari ── */
        function dayOrderToMaturity(dayVal) {
            var d = Math.max(1, Math.min(harvestDay, Number(dayVal) || 1));
            // Hari ke-1 saat ini masuk fase awal Bibit (Benih sudah lewat) bila tanaman mulai dipantau sbg bibit
            // atau mengikuti proporsi 42 HST: Benih 1..7 (<15%), Bibit 8..27 (18%..62%), Mendekati Panen 28..37 (65%..84%), Masa Panen 38..42 (85%..100%)
            if (d <= DEFAULT_BIBIT_DAY && cnnTimeline.activePhase === 2) {
                var sl2 = cnnTimeline.slots && cnnTimeline.slots[2];
                return sl2 ? Number(sl2.pct) : 35;
            }
            return Math.min(100, Math.round((d / harvestDay) * 100));
        }

        /* ── Mesin Prediksi TimeDistributed CNN-LSTM (Hochreiter & Schmidhuber, 1997) ── */
        function runTimeDistributedCnnLstm(cnn, overrideBasePct, overrideDay) {
            var snap = currentSensorSnapshot();
            var leafCm = cnn ? Number(cnn.leafWidthCm || 5.0) : 5.0;
            var rawPct = overrideBasePct !== undefined
                ? overrideBasePct
                : (cnn ? Math.max(0, Math.min(100, Math.round(Number(cnn.maturityPct || 0)))) : 35);
            var greenPct = cnn ? Number(cnn.greenRatio || 85) : 85;

            var isBibitNow = (leafCm >= 2.2 && leafCm < 10.5) || (rawPct >= STAGE0_MAX && rawPct < STAGE1_MAX);
            var basePct = (overrideBasePct === undefined && isBibitNow)
                ? Math.max(STAGE0_MAX + 3, Math.min(54, rawPct))
                : rawPct;

            var yObs = Math.max(0.04, basePct / 100.0);
            var xWidth = Math.min(1.05, Math.max(0.05, leafCm / 15.0));
            var xGreen = Math.min(1.0, Math.max(0.1, greenPct / 100.0));
            var xSoil = snap.hasSensor ? Math.max(0.2, Math.min(1.0, 1.0 - Math.abs(snap.soil - 70.0) / 50.0)) : 0.85;
            var xTemp = snap.hasSensor ? Math.max(0.2, Math.min(1.0, 1.0 - Math.abs(snap.temp - 24.0) / 20.0)) : 0.85;
            var xHum  = snap.hasSensor ? Math.max(0.2, Math.min(1.0, 1.0 - Math.abs(snap.hum - 70.0) / 50.0)) : 0.85;
            var xEnv  = 0.40 * xGreen + 0.25 * xSoil + 0.20 * xTemp + 0.15 * xHum;
            var uVec  = 0.45 * yObs + 0.30 * xWidth + 0.25 * xEnv;

            var wf_h = 0.25, wf_x = 0.30, bf = 3.25;
            var wi_h = 0.15, wi_x = 0.65, bi = -2.95;
            var wC_h = -0.15, wC_x = 0.85, bC = 0.35;
            var wo_h = 0.20, wo_x = 0.25, bo = 2.75;

            var oInit = sigmoidAct(wo_h * yObs + wo_x * uVec + bo);
            var hPrev = yObs;
            var CPrev = atanhAct(Math.max(0.04, Math.min(0.985, yObs / oInit)));

            var startDay = Number(overrideDay || cnnTimeline.sliderDay || DEFAULT_BIBIT_DAY);
            var now = Date.now();
            var seq = [];

            for (var step = 0; step < 4; step++) {
                var t = step + 1;
                var f_t = sigmoidAct(wf_h * hPrev + wf_x * uVec + bf);
                var i_t = sigmoidAct(wi_h * hPrev + wi_x * xEnv + bi);
                var cTilde = tanhAct(wC_h * hPrev + wC_x * uVec + bC);
                var C_t, o_t, h_t, yHat;

                if (t === 1) {
                    C_t = CPrev;
                    o_t = oInit;
                    h_t = o_t * tanhAct(C_t);
                    yHat = yObs;
                } else {
                    C_t = f_t * CPrev + i_t * cTilde;
                    o_t = sigmoidAct(wo_h * hPrev + wo_x * uVec + bo);
                    h_t = o_t * tanhAct(C_t);
                    var minStep = yObs + step * (0.015 + 0.012 * xEnv);
                    yHat = Math.min(0.99, Math.max(minStep, h_t));
                }

                var predPct = Math.round(yHat * 100);
                // Jika kondisi awal masih fase Bibit, pastikan 4 hari ke depan berkembang bertahap tetap dalam rentang Bibit (< 65%)
                if (basePct >= STAGE0_MAX && basePct < STAGE1_MAX) {
                    predPct = Math.min(STAGE1_MAX - 1, Math.max(basePct + step * 2, predPct));
                } else {
                    predPct = Math.min(100, Math.max(basePct + step, predPct));
                }

                var futDay = Math.min(harvestDay, startDay + step);
                var targetDate = new Date(now + step * 86400000);
                seq.push({
                    step: t,
                    dayOrder: futDay,
                    hst: futDay,
                    dateStr: targetDate.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' }),
                    soil: snap.hasSensor ? snap.soil.toFixed(1) : '70.0',
                    temp: snap.hasSensor ? snap.temp.toFixed(1) : '27.0',
                    hum: snap.hasSensor ? snap.hum.toFixed(1) : '72.0',
                    pct: predPct,
                    stage: stageInfo(predPct)
                });

                CPrev = C_t;
                hPrev = h_t;
            }
            return { basePct: basePct, activePhase: stageInfo(basePct).phase, sequence: seq };
        }

        function ingestCnnToTimeline(cnn, opts) {
            opts = opts || {};
            if (!cnn || cnn.isLettuce === false) return;
            var ts = Number(cnn.timestamp) || Date.now();
            var snap = currentSensorSnapshot();

            var out = runTimeDistributedCnnLstm(cnn);
            var activePhase = out.activePhase; // 1=Benih, 2=Bibit, 3=Mendekati Panen, 4=Masa Panen

            cnnTimeline.startTs = ts;
            cnnTimeline.activePhase = activePhase;
            cnnTimeline.activePct = out.basePct;
            cnnTimeline.clearedByUser = false;
            cnnTimeline.sliderActive = false;
            cnnTimeline.deletedSlots = {};
            cnnTimeline.deletedForecastSteps = {};
            var todayHst = (core && core.calcHst) ? Math.max(DEFAULT_BIBIT_DAY, core.calcHst(Date.now())) : DEFAULT_BIBIT_DAY;
            cnnTimeline.sliderDay = activePhase === 2 ? todayHst : (activePhase === 1 ? 5 : (activePhase === 3 ? 30 : 40));
            if (!cnnTimeline.slots) cnnTimeline.slots = { 1: null, 2: null, 3: null, 4: null };

            // Tempatkan gambar CNN pada kartu fase yang sesuai (Benih=1, Bibit=2, Mendekati Panen=3, Siap Panen=4)
            if (cnn.imgDataUrl) {
                cardImages[activePhase] = cnn.imgDataUrl;
            }

            // Isi keempat kartu fase sepanjang siklus 42 hari
            PHASE_DEFS.forEach(function (pd) {
                var pIdx = pd.phase;
                var pctVal = pd.defaultPct;
                if (pIdx === activePhase) {
                    pctVal = out.basePct;
                } else if (pIdx < activePhase) {
                    pctVal = pIdx === 1 ? 14 : (pIdx === 2 ? 62 : 84);
                } else {
                    pctVal = pd.defaultPct;
                }
                cnnTimeline.slots[pIdx] = {
                    phase: pIdx,
                    name: pd.name,
                    hstRange: pd.hstRange,
                    hst: pIdx === activePhase ? Number(cnnTimeline.sliderDay || 1) : pd.hstMid,
                    pct: pctVal,
                    statusLabel: pIdx < activePhase ? 'Sudah Lewat ✓' : (pIdx === activePhase ? '● Aktif Hari Ini' : 'Proyeksi LSTM'),
                    passed: pIdx < activePhase,
                    active: pIdx === activePhase,
                    soil: snap.hasSensor ? snap.soil.toFixed(1) : '70.0',
                    temp: snap.hasSensor ? snap.temp.toFixed(1) : '27.0',
                    hum: snap.hasSensor ? snap.hum.toFixed(1) : '72.0',
                    img: cardImages[pIdx] || (pIdx === activePhase ? (cnn.imgDataUrl || '') : ''),
                    ts: ts
                };
            });

            cnnTimeline.dailyForecast = out.sequence;
            saveLSTMCardData();

            if (!opts.silent) {
                render();
                if (core && core.toast) {
                    var phName = PHASE_DEFS[activePhase - 1] ? PHASE_DEFS[activePhase - 1].name : 'Bibit';
                    core.toast('🧠 Foto CNN masuk ke LSTM (Card ' + activePhase + ': ' + phName + ' · Siklus 42 hari diperbarui).');
                }
            }
        }

        function loadLSTMState() {
            try {
                var s = core.settings();
                harvestDay = Number(s.harvestDay) || HARVEST_TARGET_DEFAULT;
            } catch (e) { }

            try {
                var rawImgs = localStorage.getItem('selada_lstm_card_images');
                if (rawImgs) {
                    var parsedImgs = JSON.parse(rawImgs);
                    if (parsedImgs && typeof parsedImgs === 'object') {
                        [1, 2, 3, 4].forEach(function (k) { cardImages[k] = parsedImgs[k] || null; });
                    }
                }
            } catch (e) { }

            try {
                var rawTl = localStorage.getItem(TIMELINE_KEY);
                if (rawTl) {
                    var parsedTl = JSON.parse(rawTl);
                    if (parsedTl && typeof parsedTl === 'object') {
                        cnnTimeline.startTs = parsedTl.startTs || null;
                        cnnTimeline.sliderDay = Number(parsedTl.sliderDay) || DEFAULT_BIBIT_DAY;
                        cnnTimeline.sliderActive = !!parsedTl.sliderActive;
                        cnnTimeline.activePhase = Number(parsedTl.activePhase) || 0;
                        cnnTimeline.activePct = Number(parsedTl.activePct) || 0;
                        cnnTimeline.slots = parsedTl.slots || { 1: null, 2: null, 3: null, 4: null };
                        cnnTimeline.deletedSlots = (parsedTl.deletedSlots && typeof parsedTl.deletedSlots === 'object') ? parsedTl.deletedSlots : {};
                        cnnTimeline.deletedForecastSteps = (parsedTl.deletedForecastSteps && typeof parsedTl.deletedForecastSteps === 'object') ? parsedTl.deletedForecastSteps : {};
                        cnnTimeline.dailyForecast = Array.isArray(parsedTl.dailyForecast) ? parsedTl.dailyForecast : [];
                        cnnTimeline.clearedByUser = !!parsedTl.clearedByUser;
                    }
                }
            } catch (e) { }

            var lastCnn = window.SeladaLastCNN;
            if (!lastCnn) {
                try { lastCnn = JSON.parse(localStorage.getItem('selada_last_cnn') || 'null'); } catch (e) { }
            }
            var hasSlot = !!(cnnTimeline.slots && (cnnTimeline.slots[1] || cnnTimeline.slots[2] || cnnTimeline.slots[3] || cnnTimeline.slots[4]));
            var isNewerCnn = !!(lastCnn && Number(lastCnn.timestamp || 0) > Number(cnnTimeline.startTs || 0));
            if (lastCnn && lastCnn.isLettuce === true && (!cnnTimeline.clearedByUser && (!hasSlot || isNewerCnn))) {
                ingestCnnToTimeline(lastCnn, { silent: true });
            }
        }

        function saveLSTMState() {
            try {
                var s = core.settings();
                s.harvestDay = harvestDay;
                core.save();
            } catch (e) { }
        }

        function getEffectiveState() {
            var hasCnn = !!(cnnTimeline.slots && (cnnTimeline.slots[1] || cnnTimeline.slots[2] || cnnTimeline.slots[3] || cnnTimeline.slots[4]));
            var dayIdx = Math.max(1, Math.min(harvestDay, Number(cnnTimeline.sliderDay) || DEFAULT_BIBIT_DAY));

            if (!hasCnn && !cnnTimeline.sliderActive) {
                return { hasData: false, day: dayIdx, pct: 0, phase: 0, stage: null, source: 'standby' };
            }

            // Jika pengguna menggeser urutan hari (> 1 atau slider digeser manual), sesuaikan fase di siklus 42 hari
            var pct = 0;
            if (cnnTimeline.sliderActive) {
                pct = dayOrderToMaturity(dayIdx);
                if (dayIdx === DEFAULT_BIBIT_DAY && hasCnn) {
                    var activeSlot = cnnTimeline.slots[cnnTimeline.activePhase || 2];
                    if (activeSlot) pct = Number(activeSlot.pct);
                }
            } else if (hasCnn) {
                var slot = cnnTimeline.slots[cnnTimeline.activePhase || 2];
                pct = (slot && slot.pct) ? Number(slot.pct) : (cnnTimeline.activePct || 35);
            }
            var st = stageInfo(pct);
            return { hasData: true, day: dayIdx, pct: pct, phase: st.phase, stage: st, source: hasCnn ? 'cnn_lstm' : 'slider' };
        }

        function updateGauge(pct, isStandby) {
            var st = stageInfo(pct);
            var fill = $('#gaugeFill');
            if (fill) {
                var offset = CIRC * (1 - Math.min(100, Math.max(0, pct)) / 100);
                fill.style.strokeDashoffset = offset.toFixed(1);
                fill.style.stroke = isStandby ? 'var(--muted)' : 'var(' + st.color + ')';
            }
            var pctEl = $('#gaugePct'), stEl = $('#gaugeStage');
            if (pctEl) {
                pctEl.textContent = Math.round(pct) + '%';
                pctEl.style.color = isStandby ? '#94a3b8' : st.badgeColor;
            }
            if (stEl) {
                stEl.textContent = isStandby ? 'STANDBY (Menunggu CNN)' : st.name;
            }
        }

        function updateAgeDisplay() {
            var eff = getEffectiveState();
            var target = harvestDay || HARVEST_TARGET_DEFAULT;
            var dayNum = eff.day;
            var pct = eff.pct;
            var stage = eff.hasData ? eff.stage : { name: 'STANDBY (Hari 1)', color: '--muted', badgeColor: '#94a3b8' };

            if ($('#lstmHst')) $('#lstmHst').textContent = dayNum;
            if ($('#lstmTargetInline')) $('#lstmTargetInline').textContent = target;
            if ($('#lstmSliderMaxLabel')) $('#lstmSliderMaxLabel').textContent = target + ' Hari';
            if ($('#lstmDaySlider')) {
                $('#lstmDaySlider').max = String(target);
                $('#lstmDaySlider').value = String(dayNum);
            }
            if ($('#lstmDaySliderVal')) $('#lstmDaySliderVal').textContent = 'Hari ' + dayNum;

            var pill = $('#lstmAgePill');
            if (pill) {
                pill.textContent = eff.hasData ? (stage.name + ' (Hari ' + dayNum + ')') : ('STANDBY (Hari ' + dayNum + ')');
                pill.style.setProperty('--z', 'var(' + stage.color + ')');
                pill.style.color = stage.badgeColor;
            }

            var hintEl = $('#lstmAgeHint');
            if (hintEl) {
                if (!eff.hasData) {
                    hintEl.textContent = 'STANDBY: Unggah foto di CNN atau geser urutan hari ke-1 s/d ' + target + ' untuk melihat prediksi.';
                } else {
                    var rem = target - dayNum;
                    hintEl.textContent = 'Hari ke-' + dayNum + ' · Fase ' + stage.name + (rem > 0 ? (' · Sisa ' + rem + ' hari menuju panen (' + target + ' HST)') : ' · Target panen tercapai!');
                }
            }

            var bar = $('#lstmAgeBar'), prog = $('#lstmAgeProgress');
            if (bar) bar.style.width = pct.toFixed(1) + '%';
            if (prog) prog.textContent = eff.hasData ? (Math.round(pct) + '% · Fase ' + stage.name) : 'STANDBY: 0% (Menunggu Foto CNN)';

            updateGauge(pct, !eff.hasData);
        }

        function computeFourPhaseCards() {
            var eff = getEffectiveState();
            var snap = currentSensorSnapshot();

            if (!eff.hasData) {
                phaseCardsData = PHASE_DEFS.map(function (pd) {
                    return {
                        day: pd.phase,
                        phaseName: pd.name,
                        hstRange: pd.hstRange,
                        locked: true,
                        standby: true,
                        statusPill: 'STANDBY',
                        pct: 0,
                        stageName: pd.name,
                        svgIcon: pd.icon,
                        soil: snap.hasSensor ? snap.soil.toFixed(1) : '0.0',
                        temp: snap.hasSensor ? snap.temp.toFixed(1) : '0.0',
                        hum: snap.hasSensor ? snap.hum.toFixed(1) : '0.0',
                        badgeColor: '#94a3b8',
                        badgeBg: 'rgba(100,116,139,0.18)',
                        color: '--muted',
                        recom: 'Unggah foto tanaman selada keriting di halaman CNN agar TimeDistributed CNN-LSTM otomatis mengisi fase ' + pd.name + '.'
                    };
                });
                return phaseCardsData;
            }

            var curPhase = eff.phase;
            phaseCardsData = PHASE_DEFS.map(function (pd) {
                var p = pd.phase;
                var isDel = cnnTimeline.deletedSlots && cnnTimeline.deletedSlots[p];
                if (isDel) {
                    return {
                        day: p,
                        phaseName: pd.name,
                        hstRange: pd.hstRange,
                        locked: true,
                        standby: true,
                        statusPill: 'Dihapus',
                        pct: 0,
                        stageName: pd.name,
                        svgIcon: pd.icon,
                        soil: '0.0',
                        temp: '0.0',
                        hum: '0.0',
                        badgeColor: '#f87171',
                        badgeBg: 'rgba(239,68,68,0.14)',
                        color: '--bad',
                        recom: 'Kartu ' + pd.name + ' telah dihapus. Unggah foto baru di CNN atau klik Ganti Foto.'
                    };
                }
                var sl = cnnTimeline.slots ? cnnTimeline.slots[p] : null;
                var pct = pd.defaultPct;
                var pillTxt = 'Proyeksi';
                if (p === curPhase) {
                    pct = Math.round(eff.pct);
                    pillTxt = '● Aktif (' + eff.day + ' HST)';
                } else if (p < curPhase) {
                    pct = p === 1 ? 14 : (p === 2 ? 62 : 84);
                    pillTxt = 'Sudah Lewat ✓';
                } else {
                    pct = sl && sl.pct ? Number(sl.pct) : pd.defaultPct;
                    pillTxt = 'Akan Datang';
                }

                return {
                    day: p,
                    phaseName: pd.name,
                    hstRange: pd.hstRange,
                    locked: false,
                    standby: false,
                    statusPill: pillTxt,
                    pct: pct,
                    stageName: pd.name,
                    svgIcon: pd.icon,
                    soil: snap.hasSensor ? snap.soil.toFixed(1) : (sl && sl.soil ? sl.soil : '70.0'),
                    temp: snap.hasSensor ? snap.temp.toFixed(1) : (sl && sl.temp ? sl.temp : '27.0'),
                    hum: snap.hasSensor ? snap.hum.toFixed(1) : (sl && sl.hum ? sl.hum : '72.0'),
                    badgeColor: pd.badgeColor,
                    badgeBg: pd.badgeBg,
                    color: pd.color,
                    recom: p < curPhase
                        ? ('Fase ' + pd.name + ' (' + pd.hstRange + ') telah terlewati.')
                        : (p === curPhase
                            ? ('Tanaman berada pada fase ' + pd.name + ' (' + pct + '%).')
                            : ('Proyeksi TimeDistributed CNN-LSTM memasuki fase ' + pd.name + ' pada rentang ' + pd.hstRange + '.'))
                };
            });
            return phaseCardsData;
        }

        function renderMiniSparkline(phaseNum) {
            var host = $('#miniGraphDay' + phaseNum);
            if (!host) return;
            var W = Math.max(host.clientWidth || 180, 140), H = 36;
            var pcts = phaseCardsData.length === 4 ? phaseCardsData.map(function (f) { return f.pct; }) : [0, 0, 0, 0];

            var lbl = $('#miniGraphLabel' + phaseNum);
            if (lbl) lbl.textContent = PHASE_DEFS[phaseNum - 1].name + ' (' + (pcts[phaseNum - 1] || 0) + '%)';

            var pts = [];
            for (var i = 0; i < 4; i++) {
                var x = 8 + (i / 3) * (W - 16);
                var y = H - 6 - (pcts[i] / 100) * (H - 12);
                pts.push({ x: x, y: y });
            }
            var activePts = pts.slice(0, phaseNum);
            var pathD = 'M' + activePts.map(function (p) { return p.x.toFixed(1) + ' ' + p.y.toFixed(1); }).join(' L');
            var areaD = pathD + ' L' + activePts[activePts.length - 1].x.toFixed(1) + ' ' + (H - 2) + ' L' + activePts[0].x.toFixed(1) + ' ' + (H - 2) + ' Z';

            var svg = '<svg width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" style="display:block;overflow:visible">';
            svg += '<path d="' + areaD + '" fill="rgba(34,197,94,0.18)"/>';
            svg += '<path d="' + pathD + '" fill="none" stroke="#22c55e" stroke-width="2.2" stroke-linecap="round"/>';
            pts.forEach(function (p, idx) {
                var isCur = (idx + 1) === phaseNum;
                svg += '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="' + (isCur ? 4.5 : 2.5) + '" fill="' + (isCur ? '#4ade80' : '#10b981') + '"/>';
            });
            svg += '</svg>';
            host.innerHTML = svg;
        }

        function renderFourPhaseCards(list) {
            var eff = getEffectiveState();
            list.forEach(function (d) {
                var card = $('#cardDay' + d.day);
                if (card) card.style.opacity = d.locked ? '0.82' : '1';

                if ($('#daySub' + d.day)) $('#daySub' + d.day).textContent = '(' + d.hstRange + ')';
                if ($('#pillDay' + d.day)) {
                    $('#pillDay' + d.day).textContent = d.statusPill;
                    $('#pillDay' + d.day).style.background = d.badgeBg;
                    $('#pillDay' + d.day).style.color = d.badgeColor;
                }
                if ($('#pctDay' + d.day))   $('#pctDay' + d.day).textContent = d.pct + '%';
                if ($('#iconDay' + d.day))  $('#iconDay' + d.day).innerHTML = d.svgIcon;
                if ($('#stageDay' + d.day)) $('#stageDay' + d.day).textContent = d.phaseName;
                if ($('#soilDay' + d.day))  $('#soilDay' + d.day).textContent = d.soil + ' %';
                if ($('#tempDay' + d.day))  $('#tempDay' + d.day).textContent = d.temp + ' °C';
                if ($('#humDay' + d.day))   $('#humDay' + d.day).textContent  = d.hum + ' %';

                renderMiniSparkline(d.day);

                var thumbImg = $('#leafImgThumb' + d.day);
                var thumbPh = $('#leafThumbPlaceholder' + d.day);
                var imgSrc = cardImages[d.day] || (cnnTimeline.slots && cnnTimeline.slots[d.day] && cnnTimeline.slots[d.day].img);
                if (imgSrc && !d.standby) {
                    if (thumbImg) { thumbImg.src = imgSrc; thumbImg.style.display = 'block'; }
                    if (thumbPh) thumbPh.style.display = 'none';
                } else {
                    if (thumbImg) thumbImg.style.display = 'none';
                    if (thumbPh) thumbPh.style.display = 'flex';
                }
            });

            var pipeBadge = $('#lstmPipelineBadge');
            if (pipeBadge) {
                if (!eff.hasData) {
                    pipeBadge.textContent = '⏸️ Standby · Menunggu Foto CNN';
                    pipeBadge.classList.add('standby');
                } else {
                    pipeBadge.textContent = '🧠 CNN-LSTM Aktif · Fase ' + eff.stage.name;
                    pipeBadge.classList.remove('standby');
                }
            }
            var srcBadge = $('#lstmSourceBadge');
            if (srcBadge) {
                srcBadge.textContent = eff.hasData ? ('Aktif: ' + eff.stage.name + ' (Hari ' + eff.day + ')') : 'Standby (Menunggu CNN)';
                srcBadge.style.setProperty('--z', eff.hasData ? 'var(--ok)' : 'var(--muted)');
            }
            var srcText = $('#lstmPredSrcText');
            if (srcText) {
                srcText.textContent = eff.hasData
                    ? ('Siklus 42 Hari · Aktif: ' + eff.stage.name + ' (Hari ke-' + eff.day + ')')
                    : 'STANDBY (Otomatis berjalan ketika foto CNN dimasukkan)';
            }
        }

        function computeDailyForecastRows() {
            var eff = getEffectiveState();
            if (!eff.hasData) {
                dailyForecastRows = [];
                return dailyForecastRows;
            }
            var lastCnn = window.SeladaLastCNN;
            if (!lastCnn) { try { lastCnn = JSON.parse(localStorage.getItem('selada_last_cnn') || 'null'); } catch (e) { } }
            var out = runTimeDistributedCnnLstm(lastCnn, eff.pct, eff.day);
            dailyForecastRows = out.sequence;
            return dailyForecastRows;
        }

        function renderSummaryTable() {
            var tbody = $('#lstmTableBody');
            if (!tbody) return;
            var delMap = (cnnTimeline && cnnTimeline.deletedForecastSteps) || {};
            var rows = computeDailyForecastRows().filter(function (rw) { return !delMap[rw.step]; });
            if (!rows.length) {
                tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:22px;color:var(--muted)">STANDBY: Unggah foto di halaman CNN, geser urutan hari, atau klik "Perbarui Perhitungan" untuk menampilkan prediksi 4 hari ke depan.</td></tr>';
                return;
            }
            tbody.innerHTML = rows.map(function (rw) {
                return '<tr>' +
                    '<td><b>' + rw.dateStr + '</b></td>' +
                    '<td><span class="pill" style="--z:var(' + rw.stage.color + ')">Hari +' + rw.step + '</span></td>' +
                    '<td>' + rw.hst + ' HST</td>' +
                    '<td><b style="color:#38bdf8">' + rw.soil + ' %</b></td>' +
                    '<td>' + rw.temp + ' &deg;C</td>' +
                    '<td>' + rw.hum + ' %</td>' +
                    '<td><b style="color:' + rw.stage.badgeColor + ';font-size:14px">' + rw.pct + '%</b></td>' +
                    '<td><span class="pill" style="--z:var(' + rw.stage.color + ')">' + rw.stage.name + '</span></td>' +
                    '<td style="text-align:center"><button type="button" class="btn-row-del" data-del-lstm-step="' + rw.step + '">🗑️ Hapus</button></td>' +
                '</tr>';
            }).join('');
        }

        function downloadLstmTableExcel() {
            var delMap = (cnnTimeline && cnnTimeline.deletedForecastSteps) || {};
            var rows = (dailyForecastRows.length ? dailyForecastRows : computeDailyForecastRows()).filter(function (rw) { return !delMap[rw.step]; });
            if (!rows.length) {
                core.toast('Belum ada data prediksi LSTM untuk diunduh. Unggah foto CNN terlebih dahulu.');
                return;
            }
            var aoa = [['Hari / Tanggal', 'Urutan', 'Est. HST', 'Kelembaban Tanah (%)', 'Suhu (°C)', 'Kelembaban Udara (%)', 'Kesiapan Panen (%)', 'Tahap Perkembangan']];
            rows.forEach(function (r) {
                aoa.push([r.dateStr, 'Hari +' + r.step, r.hst + ' HST', Number(r.soil), Number(r.temp), Number(r.hum), Number(r.pct), r.stage.name]);
            });
            var fname = 'prediksi_lstm_4hari_' + new Date().toISOString().slice(0, 10) + '.xlsx';
            if (window.SeladaXlsx) {
                var blob = window.SeladaXlsx.build(aoa, 'Prediksi LSTM');
                window.SeladaXlsx.download(blob, fname);
                core.toast('Tabel ringkasan LSTM berhasil diunduh: ' + fname);
            } else {
                var csv = aoa.map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
                var b = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = fname.replace('.xlsx', '.csv');
                document.body.appendChild(a); a.click(); a.remove();
            }
        }

        function renderLongChart() {
            var host = $('#lstmLongChart');
            if (!host) return;
            var eff = getEffectiveState();
            var totalDays = harvestDay || HARVEST_TARGET_DEFAULT;
            var w = Math.max(host.clientWidth || 300, 300), h = 230;
            var m = { l: 44, r: 16, t: 16, b: 32 };
            var iw = w - m.l - m.r, ih = h - m.t - m.b;
            var X = function (d) { return m.l + (d / totalDays) * iw; };
            var Y = function (p) { return m.t + (1 - p / 100) * ih; };

            var out = '';
            [0, 15, 50, 65, 85, 100].forEach(function (v) {
                var y = Y(v);
                out += '<line x1="' + m.l + '" x2="' + (w - m.r) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.08)"/>';
                out += '<text x="' + (m.l - 6) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" fill="var(--muted)" font-size="10">' + v + '</text>';
            });
            [0, 7, 14, 21, 28, 35, 42].forEach(function (xd) {
                if (xd <= totalDays) out += '<text x="' + X(xd).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" fill="var(--muted)" font-size="10">H-' + xd + '</text>';
            });

            if (!eff.hasData) {
                out += '<text x="' + (w / 2) + '" y="' + (h / 2) + '" text-anchor="middle" fill="var(--muted)" font-size="12">📷 Standby: Unggah foto selada keriting di CNN untuk memulai kurva perkembangan 42 hari</text>';
                host.innerHTML = '<svg width="100%" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' + out + '</svg>';
                return;
            }

            out += '<rect x="' + m.l + '" y="' + Y(15) + '" width="' + iw + '" height="' + (Y(0) - Y(15)) + '" fill="#a3e635" fill-opacity="0.05"/>';
            out += '<rect x="' + m.l + '" y="' + Y(65) + '" width="' + iw + '" height="' + (Y(15) - Y(65)) + '" fill="#38bdf8" fill-opacity="0.05"/>';
            out += '<rect x="' + m.l + '" y="' + Y(85) + '" width="' + iw + '" height="' + (Y(65) - Y(85)) + '" fill="#facc15" fill-opacity="0.05"/>';
            out += '<rect x="' + m.l + '" y="' + Y(100) + '" width="' + iw + '" height="' + (Y(85) - Y(100)) + '" fill="#22c55e" fill-opacity="0.05"/>';

            var pts = [];
            for (var d = 0; d <= totalDays; d++) {
                var pv = d === eff.day ? eff.pct : Math.min(100, (d / totalDays) * 100);
                pts.push({ d: d, pct: pv });
            }
            var histPts = pts.filter(function (p) { return p.d <= eff.day; });
            var futPts = pts.filter(function (p) { return p.d >= eff.day; });

            if (histPts.length >= 2) {
                var hd = 'M' + histPts.map(function (p) { return X(p.d).toFixed(1) + ' ' + Y(p.pct).toFixed(1); }).join('L');
                out += '<path d="' + hd + '" fill="none" stroke="#10b981" stroke-width="2.6" stroke-linecap="round"/>';
            }
            if (futPts.length >= 2) {
                var fd = 'M' + futPts.map(function (p) { return X(p.d).toFixed(1) + ' ' + Y(p.pct).toFixed(1); }).join('L');
                out += '<path d="' + fd + '" fill="none" stroke="#facc15" stroke-width="2" stroke-dasharray="5 3" stroke-linecap="round"/>';
            }

            var cx = X(eff.day), cy = Y(eff.pct);
            out += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="7" fill="#38bdf8" fill-opacity="0.28"/>';
            out += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4" fill="#38bdf8"/>';
            out += '<text x="' + Math.min(w - 140, cx + 8).toFixed(1) + '" y="' + (m.t + 14) + '" fill="#38bdf8" font-size="11" font-weight="600">Hari ke-' + eff.day + ' (' + eff.stage.name + ' · ' + Math.round(eff.pct) + '%)</text>';

            host.innerHTML = '<svg width="100%" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' + out + '</svg>';
        }

        function openDetailModal(phaseNum) {
            var modal = $('#lstmDetailModalBackdrop');
            if (!modal) return;
            var list = phaseCardsData.length ? phaseCardsData : computeFourPhaseCards();
            var d = list[phaseNum - 1] || list[0];

            if ($('#lstmModalDayTitle')) $('#lstmModalDayTitle').textContent = 'Detail Fase ' + d.day + ': ' + d.phaseName + ' (' + d.hstRange + ')';
            if ($('#lstmModalDaySub')) $('#lstmModalDaySub').textContent = d.recom;
            if ($('#lstmMdlIcon')) $('#lstmMdlIcon').innerHTML = d.svgIcon;
            if ($('#lstmMdlStageBadge')) {
                $('#lstmMdlStageBadge').textContent = d.phaseName;
                $('#lstmMdlStageBadge').style.background = d.badgeBg;
                $('#lstmMdlStageBadge').style.color = d.badgeColor;
            }
            if ($('#lstmMdlPct')) {
                $('#lstmMdlPct').textContent = d.pct + '% (' + d.statusPill + ')';
                $('#lstmMdlPct').style.color = d.badgeColor;
            }
            if ($('#lstmMdlDate')) $('#lstmMdlDate').textContent = 'Rentang Siklus: ' + d.hstRange;
            if ($('#lstmMdlSoil')) $('#lstmMdlSoil').textContent = d.soil + ' %';
            if ($('#lstmMdlTemp')) $('#lstmMdlTemp').textContent = d.temp + ' °C';
            if ($('#lstmMdlHum'))  $('#lstmMdlHum').textContent  = d.hum + ' %';
            if ($('#lstmMdlRecomText')) $('#lstmMdlRecomText').textContent = d.recom;

            currentModalDay = d.day;
            var mdlImg = $('#lstmMdlLeafImg'), mdlPh = $('#lstmMdlLeafPlaceholder');
            var imgSrc = cardImages[d.day] || (cnnTimeline.slots && cnnTimeline.slots[d.day] && cnnTimeline.slots[d.day].img);
            if ($('#lstmMdlLeafDayBadge')) $('#lstmMdlLeafDayBadge').textContent = 'Fase ' + d.day;
            if (imgSrc) {
                if (mdlImg) { mdlImg.src = imgSrc; mdlImg.style.display = 'block'; }
                if (mdlPh) mdlPh.style.display = 'none';
                if ($('#lstmMdlLeafStatus')) $('#lstmMdlLeafStatus').textContent = 'Citra fase ' + d.phaseName + ' tersimpan.';
            } else {
                if (mdlImg) mdlImg.style.display = 'none';
                if (mdlPh) mdlPh.style.display = 'flex';
                if ($('#lstmMdlLeafStatus')) $('#lstmMdlLeafStatus').textContent = 'Belum ada citra khusus untuk fase ' + d.phaseName + '.';
            }

            modal.hidden = false;
        }

        function closeDetailModal() {
            var modal = $('#lstmDetailModalBackdrop');
            if (modal) modal.hidden = true;
        }

        function render() {
            updateAgeDisplay();
            var list = computeFourPhaseCards();
            renderFourPhaseCards(list);
            renderSummaryTable();
            renderLongChart();
        }

        function setupBindings() {
            var harvestInput = $('#lstmHarvestDay');
            if (harvestInput) harvestInput.value = harvestDay;

            if ($('#lstmSaveHarvest')) {
                $('#lstmSaveHarvest').addEventListener('click', function () {
                    var val = harvestInput ? Number(harvestInput.value) : HARVEST_TARGET_DEFAULT;
                    if (!val || val < 20 || val > 60) { core.toast('Masukkan target panen antara 20–60 hari.'); return; }
                    harvestDay = val;
                    if (cnnTimeline.sliderDay > harvestDay) cnnTimeline.sliderDay = harvestDay;
                    saveLSTMState();
                    saveLSTMCardData();
                    core.toast('Target panen selada disimpan: ' + harvestDay + ' HST');
                    render();
                });
            }

            if ($('#lstmDaySlider')) {
                $('#lstmDaySlider').addEventListener('input', function () {
                    cnnTimeline.sliderDay = Number(this.value) || 1;
                    cnnTimeline.sliderActive = true;
                    cnnTimeline.clearedByUser = false;
                    saveLSTMCardData();
                    render();
                });
            }

            function clearAllPhaseCards(msg) {
                cnnTimeline = {
                    startTs: null,
                    sliderDay: DEFAULT_BIBIT_DAY,
                    sliderActive: false,
                    activePhase: 0,
                    activePct: 0,
                    slots: { 1: null, 2: null, 3: null, 4: null },
                    deletedSlots: {},
                    dailyForecast: [],
                    clearedByUser: true
                };
                cardImages = { 1: null, 2: null, 3: null, 4: null };
                saveLSTMCardData();
                render();
                core.toast(msg || 'Semua kartu prediksi LSTM dihapus (Standby Hari 11).');
            }

            function deletePhaseCard(phaseNum) {
                var p = Math.max(1, Math.min(4, Number(phaseNum) || 1));
                if (!cnnTimeline.slots) cnnTimeline.slots = { 1: null, 2: null, 3: null, 4: null };
                if (!cnnTimeline.deletedSlots) cnnTimeline.deletedSlots = {};
                cnnTimeline.slots[p] = null;
                cnnTimeline.deletedSlots[p] = true;
                cardImages[p] = null;
                var allDeleted = [1, 2, 3, 4].every(function (k) {
                    return cnnTimeline.deletedSlots[k] || !cnnTimeline.slots[k];
                });
                if (allDeleted) {
                    clearAllPhaseCards('Semua kartu fase LSTM telah dihapus.');
                    return;
                }
                saveLSTMCardData();
                render();
                core.toast('Data kartu Fase ' + p + ' (' + PHASE_DEFS[p - 1].name + ') dihapus.');
            }

            if ($('#btnLstmClearAllDays')) {
                $('#btnLstmClearAllDays').addEventListener('click', function () {
                    clearAllPhaseCards('Semua kartu tahapan LSTM berhasil dihapus.');
                });
            }

            if ($('#btnRunLstmPredict')) {
                $('#btnRunLstmPredict').addEventListener('click', function () {
                    var lastCnn = window.SeladaLastCNN;
                    if (!lastCnn) { try { lastCnn = JSON.parse(localStorage.getItem('selada_last_cnn') || 'null'); } catch (e) { } }
                    if (!lastCnn || lastCnn.isLettuce === false) {
                        core.toast('Unggah foto selada keriting di halaman CNN terlebih dahulu agar LSTM otomatis memprediksi.');
                        return;
                    }
                    ingestCnnToTimeline(lastCnn);
                });
            }

            if ($('#btnLstmTableExcel')) {
                $('#btnLstmTableExcel').addEventListener('click', downloadLstmTableExcel);
            }
            if ($('#lstmTableRefresh')) {
                $('#lstmTableRefresh').addEventListener('click', function () {
                    if (cnnTimeline) cnnTimeline.deletedForecastSteps = {};
                    saveLSTMCardData();
                    render();
                    core.toast('Tabel prediksi LSTM 4 hari diperbarui.');
                });
            }
            if ($('#lstmTableBody')) {
                $('#lstmTableBody').addEventListener('click', function (e) {
                    var b = e.target.closest('[data-del-lstm-step]');
                    if (!b) return;
                    var step = Number(b.getAttribute('data-del-lstm-step'));
                    if (!step) return;
                    if (!cnnTimeline.deletedForecastSteps) cnnTimeline.deletedForecastSteps = {};
                    cnnTimeline.deletedForecastSteps[step] = true;
                    saveLSTMCardData();
                    renderSummaryTable();
                    core.toast('1 baris prediksi LSTM (Hari +' + step + ') dihapus.');
                });
            }

            var fileInput = $('#lstmLamFileInput');
            document.addEventListener('click', function (e) {
                var btnUpload = e.target.closest('.btn-card-upload-leaf');
                if (btnUpload && fileInput) {
                    e.preventDefault(); e.stopPropagation();
                    targetUploadDay = Number(btnUpload.dataset.day) || 1;
                    fileInput.click();
                    return;
                }
                var btnMdl = e.target.closest('#btnMdlUploadLeaf');
                if (btnMdl && fileInput) {
                    e.preventDefault(); e.stopPropagation();
                    targetUploadDay = currentModalDay || 1;
                    fileInput.click();
                    return;
                }
                var btnExp = e.target.closest('.btn-expand-vis');
                if (btnExp) {
                    openDetailModal(Number(btnExp.dataset.day) || 1);
                    return;
                }
                var btnDel = e.target.closest('.btn-card-delete');
                if (btnDel) {
                    e.preventDefault(); e.stopPropagation();
                    deletePhaseCard(Number(btnDel.dataset.day) || 1);
                }
            });

            if (fileInput) {
                fileInput.addEventListener('change', function () {
                    var file = this.files[0];
                    if (!file) return;
                    var day = targetUploadDay || 1;
                    var reader = new FileReader();
                    reader.onload = function (ev) {
                        cardImages[day] = ev.target.result;
                        if (cnnTimeline.deletedSlots) delete cnnTimeline.deletedSlots[day];
                        if (cnnTimeline.slots && cnnTimeline.slots[day]) {
                            cnnTimeline.slots[day].img = ev.target.result;
                        }
                        saveLSTMCardData();
                        render();
                        core.toast('Foto fase ' + PHASE_DEFS[day - 1].name + ' berhasil diperbarui.');
                    };
                    reader.readAsDataURL(file);
                    this.value = '';
                });
            }

            if ($('#btnCloseLstmModalTop')) $('#btnCloseLstmModalTop').addEventListener('click', closeDetailModal);
            if ($('#btnCloseLstmModalBottom')) $('#btnCloseLstmModalBottom').addEventListener('click', closeDetailModal);
            if ($('#lstmDetailModalBackdrop')) {
                $('#lstmDetailModalBackdrop').addEventListener('click', function (e) {
                    if (e.target === this) closeDetailModal();
                });
            }
        }

        return {
            id: 'lstm',
            o: 40,
            name: 'LSTM',
            sub: 'Prediksi kematangan tanaman',
            ic: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7M17.5 14v7"/>',
            init: function () {
                loadLSTMState();
                harvestDay = (core.settings && core.settings().harvestDay) || HARVEST_TARGET_DEFAULT;
                if (!cnnTimeline.sliderActive && core.calcHst) {
                    cnnTimeline.sliderDay = Math.max(DEFAULT_BIBIT_DAY, core.calcHst(Date.now()));
                }
                setupBindings();
                window.addEventListener('selada-cnn-updated', function (ev) {
                    ingestCnnToTimeline(ev && ev.detail);
                });
            },
            enter: function () {
                loadLSTMState();
                harvestDay = (core.settings && core.settings().harvestDay) || HARVEST_TARGET_DEFAULT;
                if (!cnnTimeline.sliderActive && core.calcHst) {
                    cnnTimeline.sliderDay = Math.max(DEFAULT_BIBIT_DAY, core.calcHst(Date.now()));
                }
                render();
            },
            render: function () {
                harvestDay = (core.settings && core.settings().harvestDay) || HARVEST_TARGET_DEFAULT;
                if (!cnnTimeline.sliderActive && core.calcHst) {
                    cnnTimeline.sliderDay = Math.max(DEFAULT_BIBIT_DAY, core.calcHst(Date.now()));
                }
                render();
            },
            leave: function () {
                closeDetailModal();
            }
        };
    });
})();
