'use strict';
/**
 * Exhaust - a JSR / XHAUST active-sound module from the iDrive screen.
 *
 * The app draws and passes on the driving mode; fufelx-exhaustd (native/fufelx-exhaustd) holds the Bluetooth
 * link and every setting. The platform starts the app with the head unit ("autostart"), so the mode is followed
 * without the app being opened.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const i18n = require('./kit/i18n');
const { Client } = require('./client');
const { modeOf } = require('./modes');

const W = 1600, H = 520;
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const MODES = [['SPORT', 'Sport'], ['COMFORT', 'Comfort'], ['ECO', 'Eco']];
const TABS = ['Exhaust', 'Modes', 'Tuning', 'Connection'];
const RPM = [1500, 3500], TONE = [0, 100];       // the phone app's, where a first change starts
const LINK = { off: 'Released', waiting: 'Waiting', searching: 'Searching', connecting: 'Connecting', loading: 'Connecting', ready: 'Connected', fault: 'Bluetooth fault' };
const GREEN = '#2fd27a';

mgu.run({
    async background(bg) {
        const client = new Client(bg.log);
        bg.signals.watch(FES, '1', {
            statusFESVehicleDynamicSwitchHMI: (s) => client.setMode(modeOf(s && s.actualValueModeDrivingExperience)),
        }, bg.log).then((s) => bg.log.info('driving mode ' + (s && s.error ? 'error: ' + s.error : 'subscribed')), (e) => bg.log.warn('driving mode: ' + (e && e.message || e)));
        return { client };
    },

    async start(ctx) {
        const { ui, settings } = ctx, client = ctx.background ? ctx.background.client : new Client(ctx.log);
        let page = 0, loop = null;
        const kick = () => { if (loop) loop.kick(); };
        const st = () => client.state || { live: {}, presets: {}, sounds: [], link: null };
        const set = (patch) => client.send({ cmd: 'set', patch });
        const preset = (mode, patch) => client.send({ cmd: 'preset', mode, patch });
        client.on('state', kick);

        const language = () => {
            const v = settings.get('language');
            if (i18n.forceLanguage(v === 'auto' ? null : v) && ui.refreshLanguage) Promise.resolve(ui.refreshLanguage()).catch((e) => ctx.log.warn('language: ' + e));
            kick();
        };
        settings.onChange((key) => { if (key === 'language') language(); else kick(); });

        ui.onClick('BTN_NEXT', () => set({ sound: (st().live.sound || 0) % 8 + 1 }));
        ui.onClick('BTN_MUTE', () => set({ mute: !st().live.mute }));
        ui.onClick('BTN_PAGE', () => { page = (page + 1) % TABS.length; kick(); });
        ctx.onTab((i) => { page = i; kick(); });

        /* ---------- drawing ---------- */
        const num = (v) => (v === undefined ? '--' : String(v));
        /** value with - and +; without touch (the head unit's own button bar) only the value. */
        function volume(cv, t, x, y, w, v, change, key) {
            cv.text(num(v), x + w / 2, y + 40, 40, t.text, { font: 'bold', align: 'center' });
            const to = (d) => () => change(G.clamp((v === undefined ? 60 : v) + d, 0, 100));
            G.button(cv, t, x, y, 84, 54, '-', to(-5), { key: key + '-' });
            G.button(cv, t, x + w - 84, y, 84, 54, '+', to(5), { key: key + '+' });
        }
        function onOff(cv, t, x, y, w, on, change, key) {
            if (!cv.own) { cv.text(on === undefined ? '--' : on ? 'On' : 'Off', x + w, y + 34, 26, t.text, { font: 'bold', align: 'right' }); return; }
            G.segment(cv, t, x, y, w, 48, [{ label: 'On', on: on === true, run: () => change(true), key: key + '1' }, { label: 'Off', on: on === false, run: () => change(false), key: key + '0' }]);
        }
        function dynamic(cv, t, x, y, w, v, change, key) {
            if (!cv.own) { cv.text(num(v), x + w, y + 34, 26, t.text, { font: 'bold', align: 'right' }); return; }
            G.segment(cv, t, x, y, w, 48, [1, 2, 3, 4, 5, 6].map((n) => ({ label: String(n), on: v === n, run: () => change(n), key: key + n })));
        }

        function drawExhaust(cv, t) {
            const s = st(), L = s.live;
            G.panel(cv, t, 24, 44, 900, 468, 'Sound');
            for (let i = 0; i < 8; i++) {
                const x = 48 + (i % 2) * 434, y = 108 + Math.floor(i / 2) * 97, on = L.sound === i + 1;
                if (cv.own) G.chip(cv, t, x, y, 418, 82, s.sounds[i] || String(i + 1), on, () => set({ sound: i + 1 }), { key: 'snd' + i, maxSize: 32 });
                else cv.text((on ? '> ' : '') + (s.sounds[i] || String(i + 1)), x, y + 52, 32, on ? t.sel || t.accent : t.dim, { font: 'bold' });
            }
            G.panel(cv, t, 948, 44, 628, 468, 'Now');
            // whose setup the changes go to
            const cur = s.auto && MODES.filter((m) => m[0] === s.mode)[0];
            if (cur) cv.text(cur[1], 1548, 84, 24, GREEN, { font: 'bold', align: 'right' });
            const row = (y, label) => cv.text(label, 976, y + 33, 24, t.dim);
            row(108, 'Volume'); volume(cv, t, 1220, 104, 328, L.volume, (v) => set({ volume: v }), 'vol');
            cv.text('1 quiet at low revs, 6 loud', 976, 246, 17, t.dim);
            row(188, 'Dynamic'); dynamic(cv, t, 1220, 188, 328, L.dynamic, (v) => set({ dynamic: v }), 'dyn');
            row(268, 'Popcorn'); onOff(cv, t, 1220, 268, 328, L.popcorn, (v) => set({ popcorn: v }), 'pop');
            row(348, 'Start-up sound'); onOff(cv, t, 1220, 348, 328, L.startup, (v) => set({ startup: v }), 'sta');
            row(428, 'Exhaust sound'); onOff(cv, t, 1220, 428, 328, L.mute === undefined ? undefined : !L.mute, (v) => set({ mute: !v }), 'mut');
        }

        function drawModes(cv, t) {
            const s = st();
            cv.text('Follow the driving mode', 40, 92, 26, t.text, { font: 'bold' });
            onOff(cv, t, 520, 60, 260, client.state ? !!s.auto : undefined, (v) => client.send({ cmd: 'auto', on: v }), 'aut');
            cv.text('Driving mode', 1040, 92, 24, t.dim);
            const cur = MODES.filter((m) => m[0] === s.mode)[0];
            cv.text(cur ? cur[1] : 'not reported yet', 1560, 92, 26, cur ? t.text : t.dim, { font: 'bold', align: 'right' });
            MODES.forEach((m, i) => {
                const x = 24 + i * 524, p = s.presets[m[0]] || {}, save = (patch) => preset(m[0], patch);
                G.panel(cv, t, x, 124, 504, 388, m[1]);
                if (s.auto && s.mode === m[0]) cv.strokeRoundRect(x, 124, 504, 388 + (cv.extra || 0), 8, 2, GREEN);
                const turn = (d) => () => save({ sound: ((p.sound || 1) - 1 + d + 8) % 8 + 1 });
                cv.text(p.sound ? s.sounds[p.sound - 1] : '--', x + 252, 222, 34, t.text, { font: 'bold', align: 'center' });
                G.button(cv, t, x + 24, 184, 84, 54, '<', turn(-1), { key: m[0] + 's<' });
                G.button(cv, t, x + 396, 184, 84, 54, '>', turn(1), { key: m[0] + 's>' });
                volume(cv, t, x + 24, 250, 456, p.volume, (v) => save({ volume: v }), m[0] + 'v');
                cv.text('Dynamic', x + 24, 349, 22, t.dim);
                dynamic(cv, t, x + 210, 316, 270, p.dynamic, (v) => save({ dynamic: v }), m[0] + 'd');
                cv.text('Popcorn', x + 24, 407, 22, t.dim);
                onOff(cv, t, x + 210, 374, 270, p.popcorn, (v) => save({ popcorn: v }), m[0] + 'p');
                G.button(cv, t, x + 24, 440, 456, 50, 'Save current sound', () => client.send({ cmd: 'store', mode: m[0] }), { key: m[0] + 'w', busy: !client.state });
            });
        }

        /** One end of a pair with - and +, kept in range and on its side of the other end. */
        function end(cv, t, x, y, pair, first, i, step, lo, hi, field) {
            const v = pair && pair[i];
            cv.text(num(v), x + 164, y + 40, 40, v === undefined ? t.dim : t.text, { font: 'bold', align: 'center' });
            const to = (d) => () => {
                const p = (pair || first).slice();
                p[i] = i ? G.clamp(p[1] + d, p[0], hi) : G.clamp(p[0] + d, lo, p[1]);
                set({ [field]: p });
            };
            G.button(cv, t, x, y, 84, 54, '-', to(-step), { key: field + i + '-' });
            G.button(cv, t, x + 244, y, 84, 54, '+', to(step), { key: field + i + '+' });
        }
        function drawTuning(cv, t) {
            const L = st().live;
            G.panel(cv, t, 24, 44, 764, 380, 'Popcorn and shift sound');
            cv.text('Popcorn from, rpm', 56, 162, 24, t.dim); end(cv, t, 428, 124, L.rpm, RPM, 0, 100, 700, 5000, 'rpm');
            cv.text('Shift sound from, rpm', 56, 252, 24, t.dim); end(cv, t, 428, 214, L.rpm, RPM, 1, 100, 700, 5000, 'rpm');
            cv.text('Heard only above these revs', 56, 350, 20, t.dim);
            G.panel(cv, t, 812, 44, 764, 380, 'Tone');
            cv.text('At low revs', 844, 162, 24, t.dim); end(cv, t, 1216, 124, L.tone, TONE, 0, 5, 0, 100, 'tone');
            cv.text('At high revs', 844, 252, 24, t.dim); end(cv, t, 1216, 214, L.tone, TONE, 1, 5, 0, 100, 'tone');
            cv.text('Pitch of the exhaust sound', 844, 350, 20, t.dim);
            cv.text('For all modes. Nothing is sent to the module until you change it here', 40, 476, 22, t.dim);
        }

        function drawLink(cv, t) {
            const s = st(), on = !!client.state;
            G.panel(cv, t, 24, 44, 1552, 468, 'Module');
            const rows = [['Status', on ? LINK[s.link] || s.link : 'Service not running'], ['Address', s.address || '--'], ['Service', s.version || '--']];
            rows.forEach((r, i) => {
                cv.text(r[0], 64, 150 + i * 62, 26, t.dim);
                cv.text(r[1], 420, 150 + i * 62, 30, i === 0 && s.link === 'ready' ? GREEN : i === 0 && (!on || s.link === 'fault') ? t.crit : t.text, { font: 'bold' });
            });
            if (on && s.link === 'waiting' && s.detail) cv.text(s.detail, 760, 150, 24, t.dim);
            const hint = !on ? 'Restart the head unit once after the installation' : s.link === 'fault' ? 'Restart the head unit to get Bluetooth back'
                : s.link === 'off' ? (s.detail ? 'Restart the head unit to release the module' : 'The phone app can connect now') : s.link === 'waiting' ? 'The next search starts by itself' : '';
            if (hint) cv.text(hint, 64, 350, 24, t.text);
            if (on && s.link !== 'off' && s.link !== 'fault' && s.link !== 'ready') cv.text('The module keeps one connection: close the phone app', 64, 390, 24, t.dim);
            if (!on) return;
            if (s.enabled) {
                G.button(cv, t, 64, 420, 460, 64, 'Search now', () => client.send({ cmd: 'retry' }), { key: 'retry', busy: s.link !== 'waiting' && s.link !== 'fault' });
                G.button(cv, t, 548, 420, 460, 64, 'Release for the phone', () => client.send({ cmd: 'link', on: false }), { key: 'release' });
            } else G.button(cv, t, 64, 420, 460, 64, 'Connect', () => client.send({ cmd: 'link', on: true }), { key: 'connect', primary: true });
            // (one module is kept: another one, in the next car, is never taken)
            if (s.address) G.button(cv, t, 1032, 420, 460, 64, 'Forget this module', () => client.send({ cmd: 'forget' }), { key: 'forget', confirm: true });
        }

        function render() {
            const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg), s = st();
            const text = client.state ? LINK[s.link] || s.link : 'Service not running';
            G.frame(cv, t, TABS, page, [{ text, color: s.link === 'ready' ? GREEN : !client.state || s.link === 'fault' ? 'crit' : 'dim' }]);
            [drawExhaust, drawModes, drawTuning, drawLink][page](cv, t);
            return ui.image('MAIN_GFX', cv);
        }
        language();
        loop = ctx.loop('MAIN', 2, render);
    },
});
