'use strict';
/**
 * link.js - the Bluetooth LE link to the exhaust module, through BMW's own Bluetooth service.
 *
 * GeniviBTService puts a BlueZ-like interface on the head unit's connectivity bus (docs/BMW-BLUETOOTH.md). It
 * also carries the phone's calls and music, so this file is careful with it. The rules, each learnt on a car:
 *
 *   - never disconnect before the module's characteristics are all listed, however long ago the list stopped: that
 *     hung the service until the head unit was restarted, twice;
 *   - the service refuses to connect a phone while a search runs: searches are short, with growing pauses, and
 *     none in the first minutes after a start, when the phone comes back;
 *   - a search somebody else runs (the car's own "add a device") is left alone;
 *   - the search filter is ours only while our search runs;
 *   - when the service stops answering, nothing more is sent to it until the next start or until the user asks.
 *
 *   - never write through the service (GattCharacteristic.WriteValue). Its library takes one read of its terminal
 *     for one message: when an answer comes together with something the module sent by itself, the answer is lost,
 *     and the service waits for it for ever, with a lock held that the phone's Bluetooth needs too. The commands go
 *     into that terminal directly (tty.js), where nobody waits for an answer. The listing after a connect asks
 *     the same way and can stop halfway for the same reason. Then its open request is sent once more (pending.js),
 *     which gets it going again. That matters: the car itself disconnects everything before it goes to sleep, and
 *     with a list that is stuck the service hangs there, and the phone has no Bluetooth when the driver is back;
 *   - after a sleep it is as after a start: the phone first.
 *
 * States: off, waiting, searching, connecting, loading, ready, fault. Events: 'state', 'ready'.
 */
const { EventEmitter } = require('events');
const tty = require('./tty');
const pending = require('./pending');

const ADAPTER = 'org.bluez.hci0', ADAPTER_PATH = '/org/bluez/hci0', ADAPTER_IF = 'org.bluez.bluez.Adapter';
const DEVICE_IF = 'org.bluez.bluez.Device.v3_0', SERVICE_IF = 'org.bluez.bluez.Service.v3_0';
const FFF2_HANDLE = 19;                   // on the module this was made with, for when the list stopped before it
// the head unit's clock jumps by years while it starts: every wait is measured with this one
const now = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; };
const VARIANT_STRING = 3;                 // a string's place in the service's variants, counted from the end (CommonAPI)

const TIMES = {
    boot: 75000,                          // no search before the head unit is up this long
    search: 12000, poll: 1000, settle: 3000,
    connect: 25000, load: 90000, loadStable: 3000, loadGiveUp: 4000, nudges: 12,
    watch: 10000, gap: 250, call: 5000,
    pauses: [20000, 30000, 60000, 120000, 300000],
};

class Fault extends Error {}

class Link extends EventEmitter {
    /** o: { uptime() ms since the start or the last sleep, pending(terminal) -> Buffer or null, connectBus() -> Promise<Bus>, name (the module's name starts with it), address ('' or 'AA:BB:..'), log, times } */
    constructor(o) {
        super();
        this.o = o;
        this.log = o.log || (() => {});
        this.t = Object.assign({}, TIMES, o.times);
        this.state = 'off';
        this.detail = '';
        this.address = o.address || '';
        this.fails = 0;
        this.silent = 0;
        this.queue = [];
        this.gen = 0;                     // a new number stops the loop of the old one at its next step
        this.on_ = false;
    }
    _set(state, detail) {
        if (this.state === state && this.detail === (detail || '')) return;
        this.state = state;
        this.detail = detail || '';
        this.log('link: ' + state + (detail ? ' (' + detail + ')' : ''));
        this.emit('state');
    }

    /* ---------- calls ---------- */
    async _call(dest, path, iface, member, sig, args, ms) {
        try {
            const r = await this.bus.call(dest, path, iface, member, sig, args, ms || this.t.call);
            this.silent = 0;
            return r;
        } catch (e) {
            if (e.timeout && ++this.silent >= 2) throw new Fault('the car\'s Bluetooth service does not answer');
            throw e;
        }
    }
    _adapter(member, sig, args) { return this._call(ADAPTER, ADAPTER_PATH, ADAPTER_IF, member, sig, args); }
    async _filter(le) {
        const r = await this._adapter('SetDiscoveryFilter', 'a{s(yv)}', [le ? [['Transport', [VARIANT_STRING, { sig: 's', value: 'le' }]]] : []]);
        if (r[0]) throw new Error('search filter refused: ' + r[0]);
    }
    _service(dev, member, ms) {
        return this._call('org.bluez.bluez.Service.v3_0_org.bluez.hci0.' + dev + '.GATT', ADAPTER_PATH + '/' + dev + '/GATT', SERVICE_IF, member, '', [], ms);
    }
    async _ours(dev) { const names = await this.bus.names(); return names.filter((n) => n.indexOf('.' + dev) > 0); }
    _sleep(ms) { return new Promise((r) => { this._wake = r; this._timer = setTimeout(r, ms); }); }
    _check(gen) { if (gen !== this.gen) throw new Error('stopped'); }

    /* ---------- on and off ---------- */
    start() {
        if (this.on_) return;
        this.on_ = true;
        this.fails = 0;
        this.silent = 0;
        this.running = (this.running || Promise.resolve()).then(() => this._run(++this.gen));
    }
    /** Resolves when the link is down (or was left alone because it must not be cut now). */
    stop(keep) {
        this.keep = !!keep;
        if (!this.on_) return this.running || Promise.resolve();
        this.on_ = false;
        this.gen++;
        clearTimeout(this._timer);
        if (this._wake) this._wake();
        return this.running;
    }
    /** The user asks for it now: no waiting, and a fault is tried again. */
    retry() {
        if (!this.on_) { this.start(); return; }
        if (this.state === 'waiting') { this.fails = 0; this.hurry = true; clearTimeout(this._timer); if (this._wake) this._wake(); }
        if (this.state === 'fault') this.stop().then(() => { this.hurry = true; this.start(); });
    }

    async _run(gen) {
        const alive = () => gen === this.gen;
        while (alive()) {
            try {
                await this._session(gen);
                this.fails = 0;
            } catch (e) {
                if (e instanceof Fault) {
                    this._closeBus();
                    this._set('fault', e.message);
                    while (alive()) await this._sleep(3600000);
                    break;
                }
                if (alive()) this._note = e.message;
            }
            if (!alive()) break;
            const pause = this.t.pauses[Math.min(this.fails++, this.t.pauses.length - 1)];
            this._set('waiting', this._note || '');
            await this._sleep(pause);
        }
        this._closeBus();
        this._set('off', this.held ? 'the module stays connected' : '');
        this.held = false;
    }
    _closeBus() { if (this.bus) { this.bus.removeAllListeners('close'); this.bus.close(); this.bus = null; } }

    async _session(gen) {
        this._note = '';
        const early = this.t.boot - this.o.uptime();
        if (early > 0 && !this.hurry) { this._set('waiting', 'the car is starting'); await this._sleep(early); this._check(gen); }
        this.hurry = false;
        if (!this.bus || !this.bus.open) { this._closeBus(); this.bus = await this.o.connectBus(); this.bus.on('close', () => { if (this._wake) this._wake(); }); }
        const powered = await this._adapter('getPoweredAttribute');
        if (!powered[0]) throw new Error('Bluetooth is off');
        // a link left by an earlier run of this service is taken over
        let dev = await this._leftOver();
        let fresh = false;
        if (!dev) {
            dev = await this._search(gen);
            if (!dev) throw new Error('module not found');
            await this._sleep(this.t.settle);
            this._check(gen);
            this._set('connecting');
            const r = await this._service(dev, 'Connect', this.t.connect);
            if (r[0]) throw new Error('connection refused: ' + r[0]);
            fresh = true;
        }
        this._set('loading');
        const list = await this._load(dev, gen);
        this.out = { dev, handle: list.handle };
        this.address = dev.slice(7).replace(/_/g, ':');
        this.fails = 0;
        if (gen === this.gen) { this._set('ready'); this.emit('ready', fresh); }
        try {
            this._pump();
            await this._watch(dev, gen);
        } finally {
            this.out = null;
            this.queue.length = 0;
        }
        this.held = !list.complete && !this.keep;
        // told to stop. Only a complete list makes a disconnect safe; at the end of the service the link is left to the next one
        if (list.complete && !this.keep) await this._service(dev, 'Disconnect', 15000).catch((e) => this.log('disconnect: ' + e.message));
    }
    /** A module that is still connected (its object stays on the bus as long), however much of its list is there. */
    async _leftOver() {
        const dev = await this._match(new Set());
        if (!dev) return null;
        const st = await this._service(dev, 'getStatusAttribute').catch((e) => { if (e instanceof Fault || e.timeout) throw e; return ['gone']; });
        return st[0] === 'connected' ? dev : null;
    }
    async _search(gen) {
        const busy = await this._adapter('getDiscoveringAttribute');
        if (busy[0]) throw new Error('the car is searching for a device');
        this._set('searching');
        let found = null;
        await this._filter(true);
        try {
            const r = await this._adapter('StartDiscovery');
            if (r[0]) throw new Error('search refused: ' + r[0]);
            const end = now() + this.t.search, other = new Set();
            try {
                while (!found && now() < end && gen === this.gen) {
                    await this._sleep(this.t.poll);
                    found = await this._match(other);
                }
            } finally {
                await this._adapter('StopDiscovery');
                // the search ends a little after the answer, and the service connects nothing before that
                for (let i = 0; i < 10 && (await this._adapter('getDiscoveringAttribute'))[0]; i++) await new Promise((r) => setTimeout(r, Math.min(this.t.poll, 300)));
            }
        } finally { await this._filter(false); }
        this._check(gen);
        return found;
    }
    async _match(other) {
        const names = await this.bus.names();
        for (const n of names) {
            const m = /^org\.bluez\.bluez\.Device\.v3_0_org\.bluez\.hci0\.(dev_LE_[0-9A-F]{2}(?:_[0-9A-F]{2}){5})$/.exec(n);
            if (!m) continue;
            const dev = m[1];
            // once known, only that one: the next car can have such a module too
            let hit = !!this.address && dev === 'dev_LE_' + this.address.replace(/:/g, '_');
            if (!this.address && !other.has(dev)) {
                const r = await this._call(n, ADAPTER_PATH + '/' + dev, DEVICE_IF, 'getAliasAttribute').catch((e) => { if (e instanceof Fault) throw e; return ['']; });
                if (r[0]) { if (r[0].toUpperCase().indexOf(this.o.name.toUpperCase()) === 0) hit = true; else other.add(dev); }
            }
            // its GATT object is what we connect through: it comes right after the device
            if (hit && names.some((x) => x.slice(-(dev.length + 5)) === dev + '.GATT')) return dev;
        }
        return null;
    }
    /**
     * Waits for the write characteristic, and for the list to stop growing. The list can stop halfway with the link
     * up (seen on the car): after a while of nothing the open request is sent again, and if
     * that does not help either we go on with the known handle.
     * -> { complete, handle: the value handle of FFF2 }
     */
    async _load(dev, gen) {
        const t0 = now();
        let count = -1, since = t0, nudges = 0;
        for (;;) {
            const names = await this._ours(dev), at = now();
            if (names.length !== count) { count = names.length; since = at; }
            const char = names.filter((n) => /\.char_FFF2_\d+$/i.test(n))[0], still = at - since;
            if (char && still >= this.t.loadStable) return { complete: true, handle: Number(/(\d+)$/.exec(char)[1]) + 1 };
            if (!char && still >= this.t.loadGiveUp) {
                const st = await this._service(dev, 'getStatusAttribute').catch((e) => { if (e instanceof Fault || e.timeout) throw e; return ['gone']; });
                if (st[0] !== 'connected') throw new Error('connection lost');
                const what = nudges < this.t.nudges && this._nudge(dev);
                if (what) {
                    this.log('link: the list stopped at ' + count + ' objects, asked again: ' + what);
                    nudges++;
                    since = now();
                    continue;
                }
                this.log('link: the list stopped at ' + count + ' objects, going on without it');
                return { complete: false, handle: FFF2_HANDLE };
            }
            if (at - t0 > this.t.load) throw new Fault('the module\'s list never ended');
            // (also while told to stop: a list that still grows has to end first)
            await new Promise((r) => setTimeout(r, Math.min(this.t.poll, 500)));
        }
    }
    /** The service's open request once more: what was sent, or null. */
    _nudge(dev) {
        try {
            const t = tty.terminal(this.o.ttyDir || tty.DIR, dev), r = (this.o.pending || pending.find)(t);
            if (!r) return null;
            tty.raw(t, r);
            return r.toString('hex');
        } catch (e) { this.log('link: ' + e.message); return null; }
    }
    async _watch(dev, gen) {
        while (gen === this.gen) {
            await this._sleep(this.t.watch);
            if (gen !== this.gen) return;
            if (!this.bus || !this.bus.open) throw new Error('bus connection closed');
            if (this.dead) { const e = this.dead; this.dead = null; throw e; }
            const st = await this._service(dev, 'getStatusAttribute').catch((e) => { if (e instanceof Fault || e.timeout) throw e; return ['gone']; });
            if (st[0] !== 'connected') throw new Error('connection lost');
        }
    }

    /* ---------- sending ---------- */
    /** Queue one packet; a newer one of the same key replaces one still waiting. false when there is no link. */
    send(key, bytes) {
        if (this.state !== 'ready') return false;
        const old = this.queue.filter((q) => q.key === key)[0];
        if (old) old.bytes = bytes; else this.queue.push({ key, bytes });
        this._pump();
        return true;
    }
    async _pump() {
        if (this.pumping) return;
        this.pumping = true;
        try {
            while (this.out && this.queue.length) {
                const q = this.queue.shift();
                tty.send(this.o.ttyDir || tty.DIR, this.out.dev, this.out.handle, q.bytes);
                this.emit('sent', q.key);
                await new Promise((res) => setTimeout(res, this.t.gap));
            }
        } catch (e) {
            this.log('send: ' + e.message);
            this.queue.length = 0;
            this.dead = e;                // the watch loop ends the session with it
            clearTimeout(this._timer);
            if (this._wake) this._wake();
        } finally { this.pumping = false; }
    }
}

module.exports = { Link, Fault, TIMES };
