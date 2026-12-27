'use strict';
/**
 * exhaustd.js - the service behind the Exhaust app: holds the Bluetooth link to a JSR / XHAUST active-sound
 * module and a sound setup per driving mode. Root, because the connectivity bus lets in only root and BMW's own
 * services.
 *
 * Control socket /run/fufelx-exhaustd/ctl.sock (0660, group tm_oap_app: the head unit's apps), JSON lines.
 * Every client gets the whole state at once and after every change. Requests:
 *   {"cmd":"set","patch":{"sound":3,"volume":60}}      now, and kept for the current mode with auto on:
 *                                                      sound 1-8, volume 0-100, dynamic 1-6, popcorn;
 *                                                      for all modes: startup, mute, rpm [popcorn from, shift
 *                                                      sound from] 700-5000, tone [low revs, high revs] 0-100
 *   {"cmd":"mode","mode":"SPORT"}                      the car's driving mode: SPORT, COMFORT or ECO
 *   {"cmd":"preset","mode":"ECO","patch":{...}}        change a mode's setup
 *   {"cmd":"store","mode":"ECO"}                       what plays now becomes that mode's setup
 *   {"cmd":"auto","on":true}                           follow the driving mode
 *   {"cmd":"link","on":false}                          let go of the module (for the phone app)
 *   {"cmd":"forget"}                                   take the next module that is found, not only the known one
 *   {"cmd":"retry"}                                    search now
 *
 * Data in /var/opt/fufelx-exhaustd: state.json (ours), config.json (optional, yours):
 *   { "name": "JSR", "address": "", "sounds": ["G63", ...] }
 */
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Bus } = require('./dbus');
const { Link } = require('./link');
const { FIELDS, ORDER, clean } = require('./jsr');

const VERSION = '0.1.5';
const DATA = process.env.EXHAUST_DATA || '/var/opt/fufelx-exhaustd';
const CTL = process.env.EXHAUST_CTL || '/run/fufelx-exhaustd/ctl.sock';
const BUS = process.env.EXHAUST_BUS || '/var/run/dbus/connectivity_socket';
const APP_GROUP = 'tm_oap_app';
const MODES = ['SPORT', 'COMFORT', 'ECO'];
// (mute and the start-up sound are for all modes: a mode never turns a silenced exhaust on again)
const PRESET_FIELDS = ['sound', 'volume', 'dynamic', 'popcorn'];
const MAX_LINE = 4096, MAX_CLIENTS = 8;
// the usual set; the maker's PC program can load others into the module (config.json "sounds")
const SOUNDS = ['G63', 'R35', 'SLS', 'M5', 'GT500', 'RS3', 'RAPTOR', 'M4'];
const PRESETS = {
    SPORT: { sound: 3, volume: 100, dynamic: 6, popcorn: true },
    COMFORT: { sound: 8, volume: 60, dynamic: 2, popcorn: false },
    ECO: { sound: 8, volume: 35, dynamic: 1, popcorn: false },
};

const log = (s) => console.log(s);
function readJson(file) {
    try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' ? v : {}; } catch (e) {
        if (e.code !== 'ENOENT') log(path.basename(file) + ': ' + e.message);
        return {};
    }
}

/**
 * ms since the head unit started or last woke up. The monotonic clock stands still in its sleep, the uptime does
 * not: when they drift apart, it slept.
 */
function awakeClock(uptime, monotonic) {
    let gap = uptime() - monotonic(), woke = null;
    return () => {
        const u = uptime(), m = monotonic();
        if (u - m - gap > 5000) { gap = u - m; woke = m; }
        return woke === null ? u : m - woke;
    };
}

class Exhaust {
    constructor(o) {
        const saved = readJson(path.join(DATA, 'state.json')), conf = readJson(path.join(DATA, 'config.json'));
        this.auto = saved.auto !== false;
        this.enabled = saved.enabled !== false;
        this.live = clean(saved.live);              // only what was ever chosen: nothing else is sent to the module
        this.presets = {};
        MODES.forEach((m) => { this.presets[m] = Object.assign({}, PRESETS[m], clean((saved.presets || {})[m], PRESET_FIELDS)); });
        this.mode = null;
        this.sounds = SOUNDS.map((n, i) => (Array.isArray(conf.sounds) && typeof conf.sounds[i] === 'string' && conf.sounds[i] ? conf.sounds[i].slice(0, 16) : n));
        this.clients = new Set();
        const mac = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i;
        const address = [conf.address, saved.address].filter((a) => typeof a === 'string' && mac.test(a))[0] || '';
        const awake = awakeClock(() => os.uptime() * 1000, () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; });
        const tick = setInterval(awake, 5000);          // (so that a sleep is noticed when it ends)
        if (tick.unref) tick.unref();
        this.link = new Link(Object.assign({
            connectBus: () => new Bus(BUS).connect(),
            name: typeof conf.name === 'string' && conf.name ? conf.name : 'JSR',
            address: address.toUpperCase(), log, uptime: awake,
        }, o));
        this.link.on('state', () => this.changed());
        this.link.on('ready', () => { this.save(); this.apply(this.auto && this.mode ? this.presets[this.mode] : {}, true); });
    }
    state() {
        return {
            type: 'state', version: VERSION, link: this.link.state, detail: this.link.detail, address: this.link.address, enabled: this.enabled,
            auto: this.auto, mode: this.mode, live: this.live, presets: this.presets, sounds: this.sounds,
        };
    }
    changed() {
        if (this._soon) return;
        this._soon = setTimeout(() => {
            this._soon = null;
            const s = JSON.stringify(this.state()) + '\n';
            this.clients.forEach((c) => c.write(s));
        }, 20);
    }
    save() {
        clearTimeout(this._saving);
        this._saving = setTimeout(() => this.saveNow(), 1500);
    }
    saveNow() {
        clearTimeout(this._saving);
        const file = path.join(DATA, 'state.json'), s = JSON.stringify({ auto: this.auto, enabled: this.enabled, live: this.live, presets: this.presets, address: this.link.address }, null, 1);
        if (s === this._saved) return;
        try { fs.writeFileSync(file + '.new', s); fs.renameSync(file + '.new', file); this._saved = s; } catch (e) { log('state.json: ' + e.message); }
    }
    /** Take these values and send them; all: everything chosen so far again (a new link). */
    apply(patch, all) {
        Object.assign(this.live, patch);
        const send = all ? this.live : patch;
        ORDER.forEach((k) => { if (send[k] !== undefined) this.link.send(k, FIELDS[k].packet(send[k])); });
        this.save();
        this.changed();
    }
    request(r) {
        const mode = MODES.indexOf(r.mode) >= 0 ? r.mode : null;
        switch (r.cmd) {
        case 'set':
            // while the driving mode is followed, what is changed belongs to the mode driven in
            if (this.auto && this.mode) Object.assign(this.presets[this.mode], clean(r.patch, PRESET_FIELDS));
            this.apply(clean(r.patch));
            return true;
        case 'mode':
            if (!mode) return false;
            if (mode === this.mode) return true;
            this.mode = mode;
            log('driving mode: ' + mode);
            if (this.auto) this.apply(this.presets[mode]); else this.changed();
            return true;
        case 'preset': case 'store': {
            if (!mode) return false;
            const p = clean(r.cmd === 'store' ? this.live : r.patch, PRESET_FIELDS);
            Object.assign(this.presets[mode], p);
            if (r.cmd === 'preset' && this.auto && this.mode === mode) this.apply(p); else { this.save(); this.changed(); }
            return true;
        }
        case 'auto':
            this.auto = !!r.on;
            if (this.auto && this.mode) this.apply(this.presets[this.mode]); else { this.save(); this.changed(); }
            return true;
        case 'link':
            this.enabled = !!r.on;
            if (this.enabled) this.link.start(); else this.link.stop();
            this.save();
            this.changed();
            return true;
        case 'forget':
            this.link.stop().then(() => {
                this.link.address = '';
                this.save();
                this.changed();
                if (this.enabled) { this.link.start(); this.link.retry(); }
            });
            return true;
        case 'retry': if (this.enabled) this.link.retry(); return true;
        case 'get': this.changed(); return true;
        default: return false;
        }
    }
    serve(sock) {
        if (this.clients.size >= MAX_CLIENTS) { sock.destroy(); return; }
        let buf = '';
        this.clients.add(sock);
        sock.setEncoding('utf8');
        sock.on('error', () => {});
        sock.on('close', () => this.clients.delete(sock));
        sock.on('data', (d) => {
            buf += d;
            for (let i; (i = buf.indexOf('\n')) >= 0;) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 1);
                let r = null;
                try { r = JSON.parse(line); } catch (e) { /* below */ }
                if (!r || typeof r !== 'object' || !this.request(r)) sock.write('{"type":"error","error":"bad request"}\n');
            }
            if (buf.length > MAX_LINE) sock.destroy();
        });
        sock.write(JSON.stringify(this.state()) + '\n');
    }
}

function groupId(name) {
    try { const m = new RegExp('^' + name + ':[^:]*:(\\d+):', 'm').exec(fs.readFileSync('/etc/group', 'utf8')); return m ? Number(m[1]) : null; } catch (e) { return null; }
}

function main() {
    try { fs.mkdirSync(DATA); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const ex = new Exhaust();
    try { fs.unlinkSync(CTL); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const server = net.createServer((s) => ex.serve(s)), mask = process.umask(0o117);
    server.listen(CTL, () => {
        process.umask(mask);
        const gid = groupId(APP_GROUP);
        if (gid !== null && process.getuid() === 0) fs.chownSync(CTL, 0, gid); else log('no group ' + APP_GROUP + ': the apps cannot reach the socket');
        log('exhaustd ' + VERSION + ' ready');
        if (ex.enabled) ex.link.start();
    });
    let ending = false;
    const end = () => {
        if (ending) return;
        ending = true;
        ex.saveNow();
        server.close();
        const t = setTimeout(() => process.exit(0), 18000);
        ex.link.stop(true).then(() => { clearTimeout(t); process.exit(0); });
    };
    process.on('SIGTERM', end);
    process.on('SIGINT', end);
}

if (require.main === module) main();
module.exports = { Exhaust, awakeClock, MODES, PRESETS, SOUNDS };
