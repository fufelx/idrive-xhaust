'use strict';
// node test/run.js [name part] - needs dbus-daemon; no car, no Bluetooth
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
process.env.EXHAUST_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-data-'));
const { Bus, encode, decode } = require('../native/fufelx-exhaustd/dbus');
const { Link } = require('../native/fufelx-exhaustd/link');
const jsr = require('../native/fufelx-exhaustd/jsr');
const { Exhaust, PRESETS, awakeClock } = require('../native/fufelx-exhaustd/exhaustd');
const { readRequest, structures } = require('../native/fufelx-exhaustd/pending');
const { modeOf } = require('../apps/fufelx_exhaust/modes');
const { startBus, FakeBmw } = require('./fake-bmw');

const FAST = { boot: 0, search: 1500, poll: 50, settle: 20, connect: 800, load: 6000, loadStable: 300, loadGiveUp: 700, watch: 100, gap: 5, call: 300, pauses: [100, 100, 200] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms) { const end = Date.now() + (ms || 6000); while (!fn()) { if (Date.now() > end) throw new Error('never: ' + what); await sleep(10); } }
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

async function rig(fakeOpts, linkOpts) {
    const b = await startBus(), bmw = await new FakeBmw(fakeOpts).start(b.sock);
    const link = new Link(Object.assign({ connectBus: () => new Bus(b.sock).connect(), name: 'JSR', ttyDir: bmw.ttyDir, pending: () => null, times: FAST, uptime: () => 1e9 }, linkOpts));
    const states = [];
    link.on('state', () => states.push(link.state));
    return { b, bmw, link, states, async end() { link.stop(); await Promise.race([link.running, sleep(3000)]); bmw.bus.close(); bmw.tty.stop(); b.stop(); } };
}

test('packets are the ones the module took on the car', () => {
    const hex = (k, v) => jsr.FIELDS[k].packet(v).toString('hex');
    assert.strictEqual(hex('mute', true), 'faa602050108');
    assert.strictEqual(hex('mute', false), 'faa602050007');
    assert.strictEqual(hex('volume', 100), 'faa602036469');
    assert.strictEqual(hex('volume', 0), 'faa602030005');
    assert.strictEqual(hex('volume', 60), 'faa602035257');
    assert.strictEqual(hex('sound', 8), 'faa60212081c');
    assert.strictEqual(hex('dynamic', 1), 'faa602040006');
    assert.strictEqual(hex('dynamic', 6), 'faa602041e24');
    assert.strictEqual(hex('popcorn', true), 'faa602100113');
    assert.strictEqual(hex('startup', true), 'faa6020e0111');
    assert.strictEqual(hex('rpm', [1500, 3500]), 'faa60511dc05ac0d' + 'b0');
    assert.strictEqual(hex('tone', [0, 100]), 'faa6030d006474');
});
test('values out of range never become packets', () => {
    assert.deepStrictEqual(jsr.clean({ sound: 9, volume: -1, dynamic: 0, popcorn: 1, mute: 'x', evil: 1 }), {});
    assert.deepStrictEqual(jsr.clean({ sound: 1.5, volume: 100 }), { volume: 100 });
    assert.deepStrictEqual(jsr.clean({ rpm: [3500, 1500], tone: [0, 101] }), {});
    assert.deepStrictEqual(jsr.clean({ rpm: [1500], tone: 'x' }), {});
    assert.deepStrictEqual(jsr.clean(null), {});
});
test('driving modes, names and numbers', () => {
    const want = { SPORT: [1, 2, 3, 'SPORT_DYNAMIC', 'SPORT_EXPERT', '1', { name: 'SPORT' }], COMFORT: [4, 5, 6, 10, 'COMFORT', 'ADAPTIVE'], ECO: [7, 8, 9, 'ECO_PRO_EFFICIENT'] };
    Object.keys(want).forEach((m) => want[m].forEach((v) => assert.strictEqual(modeOf(v), m, String(v))));
    [0, 61, 63, null, undefined, '', 'SIGNAL_UNBEFUELLT', {}].forEach((v) => assert.strictEqual(modeOf(v), null, String(v)));
});
test('D-Bus messages survive a round trip and arrive in pieces', () => {
    const m = { type: 1, serial: 7, path: '/a/b', iface: 'x.y', member: 'M', dest: 'd.e', sig: 'aya{s(yv)}sib', args: [Buffer.from([1, 2, 3]), [['Transport', [3, { sig: 's', value: 'le' }]]], 'häh', -5, true] };
    const b = encode(m);
    for (let i = 0; i < b.length; i++) assert.strictEqual(decode(b.slice(0, i)), null);
    const r = decode(Buffer.concat([b, b]));
    assert.strictEqual(r.size, b.length);
    assert.deepStrictEqual(r.message.args, m.args);
});
test('finds the module, connects, writes to FFF2, lets go cleanly', async () => {
    const r = await rig();
    r.link.start();
    await until(() => r.link.state === 'ready', 'ready');
    assert.deepStrictEqual(r.states, ['searching', 'connecting', 'loading', 'ready']);
    assert.strictEqual(r.bmw.filterArgs, '[[]]', 'the filter is given back');
    assert.strictEqual(r.bmw.searching, false);
    assert.strictEqual(r.link.address, 'AA:BB:CC:DD:EE:01');
    assert.ok(r.link.send('mute', jsr.FIELDS.mute.packet(true)));
    await until(() => r.bmw.writes.length === 1, 'a write');
    assert.strictEqual(r.bmw.writes[0], 'faa602050108');
    assert.strictEqual(r.bmw.raw[0], '00f0010b000c001300000006' + 'faa602050108');
    assert.strictEqual(r.bmw.calls.indexOf('WriteValue'), -1);
    await r.link.stop();
    assert.strictEqual(r.bmw.status, 'disconnected');
    assert.strictEqual(r.bmw.hung, false);
    await r.end();
});
test('stopped while the list grows: waits for its end before it disconnects', async () => {
    const r = await rig({ growMs: 250 });
    r.link.start();
    await until(() => r.link.state === 'loading', 'loading');
    await r.link.stop();
    assert.strictEqual(r.bmw.hung, false, 'the service hangs when cut here');
    assert.strictEqual(r.bmw.status, 'disconnected');
    await r.end();
});
test('stopped while searching: search ended, filter given back', async () => {
    const r = await rig({ present: false });
    r.link.start();
    await until(() => r.bmw.searching, 'a search');
    await r.link.stop();
    assert.strictEqual(r.bmw.searching, false);
    assert.strictEqual(r.bmw.filterArgs, '[[]]');
    assert.strictEqual(r.bmw.calls.indexOf('Connect'), -1);
    await r.end();
});
test('no module: waits, and finds it when it comes', async () => {
    const r = await rig({ present: false }, { times: Object.assign({}, FAST, { search: 400 }) });
    r.link.start();
    await until(() => r.link.state === 'waiting', 'waiting');
    assert.strictEqual(r.link.detail, 'module not found');
    r.bmw.present = true;
    await until(() => r.link.state === 'ready', 'ready');
    await r.end();
});
test('a known module only: the one in the next car is left alone', async () => {
    const r = await rig({}, { address: 'AA:BB:CC:DD:EE:99', times: Object.assign({}, FAST, { search: 400 }) });
    r.link.start();
    await until(() => r.link.state === 'waiting', 'waiting');
    assert.strictEqual(r.link.detail, 'module not found');
    assert.strictEqual(r.bmw.calls.indexOf('Connect'), -1);
    await r.end();
});
test('the car\'s own search is left alone', async () => {
    const r = await rig({ foreignSearch: true });
    r.link.start();
    await until(() => r.link.detail === 'the car is searching for a device', 'the wait');
    assert.strictEqual(r.bmw.calls.indexOf('StartDiscovery'), -1);
    assert.strictEqual(r.bmw.calls.indexOf('SetDiscoveryFilter'), -1);
    await r.end();
});
test('a silent Bluetooth service gets nothing more until asked', async () => {
    const r = await rig();
    r.link.start();
    await until(() => r.link.state === 'ready', 'ready');
    r.bmw.hung = true;
    await until(() => r.link.state === 'fault', 'fault');
    const n = r.bmw.calls.length;
    await sleep(800);
    assert.strictEqual(r.bmw.calls.length, n);
    r.bmw.hung = false;
    r.link.retry();
    await until(() => r.link.state === 'ready', 'ready again');
    await r.end();
});
test('a list that stops halfway, with the clock jumping: commands work, nothing is cut', async () => {
    const r = await rig({ stalls: 1 }), real = Date.now;
    try {
        r.link.start();
        await until(() => r.link.state === 'loading', 'loading');
        Date.now = () => real() - 3 * 365 * 86400000;           // the head unit's clock does this while it starts
        for (let i = 0; i < 300 && r.link.state !== 'ready'; i++) await sleep(10);
    } finally { Date.now = real; }
    assert.strictEqual(r.link.state, 'ready');
    r.link.send('mute', jsr.FIELDS.mute.packet(true));
    await until(() => r.bmw.writes.length === 1, 'a write');
    assert.strictEqual(r.bmw.raw[0], '00f0010b000c001300000006' + 'faa602050108');
    await r.link.stop();
    assert.strictEqual(r.link.detail, 'the module stays connected');
    assert.strictEqual(r.bmw.calls.indexOf('Disconnect'), -1);
    assert.strictEqual(r.bmw.hung, false);
    await r.end();
});
test('a list that stops, twice: the open request again, and it is complete and safe to cut', async () => {
    let bmw = null;
    const r = await rig({ stalls: 2 }, { pending: () => (bmw.open ? Buffer.from(bmw.open, 'hex') : null) });
    bmw = r.bmw;
    r.link.start();
    await until(() => r.link.state === 'ready', 'ready');
    assert.strictEqual(r.bmw.listed, true);
    assert.deepStrictEqual(r.bmw.raw, [], 'nothing but the two requests');
    await r.link.stop();
    assert.strictEqual(r.bmw.status, 'disconnected');
    assert.strictEqual(r.bmw.hung, false);
    await r.end();
});
test('the open request: found by its structure, and only if it reads', () => {
    const b = Buffer.alloc(256), code = 0x55fd17c64d20, at = 0x7f3cf0044a10;
    const put = (v, o) => { b.writeUInt32LE(v % 4294967296, o); b.writeUInt32LE(Math.floor(v / 4294967296), o + 4); };
    b.writeUInt32LE(46, 64); put(code, 72); b[88] = 5; put(at, 112);
    const got = [];
    structures(b, 256, (a) => a === code, (file, seq, p) => got.push([file, seq, p]));
    assert.deepStrictEqual(got, [[46, 5, at]]);
    const q = (h) => readRequest(Buffer.from(h, 'hex'), 5);
    assert.strictEqual(q('000501040006000a0009000c000000004000').toString('hex'), '000501040006000a0009000c');
    ['000601040006000a0009000c', '0005010b000c001300000006faa602050108', '010501040006000a0009000c', '00050104ffff000a', '0005', '000501040006000a'].forEach((h) => assert.strictEqual(q(h), null, h));
});
test('time awake: counts again after a sleep', () => {
    let up = 1000, mono = 1000;
    const awake = awakeClock(() => up, () => mono);
    up += 500000; mono += 500000; assert.strictEqual(awake(), 501000);
    up += 7200000 + 100; mono += 100; assert.strictEqual(awake(), 0);
    up += 30000; mono += 30000; assert.strictEqual(awake(), 30000);
});
test('the end of the service leaves the link to the next one', async () => {
    const r = await rig();
    r.link.start();
    await until(() => r.link.state === 'ready', 'ready');
    await r.link.stop(true);
    assert.strictEqual(r.bmw.calls.indexOf('Disconnect'), -1);
    await r.end();
});
test('a lost link comes back', async () => {
    const r = await rig();
    r.link.start();
    await until(() => r.link.state === 'ready', 'ready');
    r.bmw.status = 'disconnected';
    await until(() => r.link.state === 'waiting', 'the loss');
    await until(() => r.link.state === 'ready', 'ready again');
    await r.end();
});
test('a link left by a killed service is taken over, without a search', async () => {
    const r = await rig();
    r.link.start();
    await until(() => r.link.state === 'ready', 'ready');
    r.link.bus.sock.destroy(); r.link.gen++;                    // (as killed: nothing is cleaned up)
    const n = r.bmw.calls.length;
    const two = new Link({ connectBus: () => new Bus(r.b.sock).connect(), name: 'JSR', address: 'AA:BB:CC:DD:EE:01', times: FAST, uptime: () => 1e9 });
    two.start();
    await until(() => two.state === 'ready', 'ready');
    assert.strictEqual(r.bmw.calls.slice(n).indexOf('StartDiscovery'), -1);
    await two.stop();
    await r.end();
});
test('service: modes, setups, what is sent and what is kept', async () => {
    const b = await startBus(), bmw = await new FakeBmw({ growMs: 10 }).start(b.sock);
    const o = { ttyDir: bmw.ttyDir, pending: () => null, connectBus: () => new Bus(b.sock).connect(), times: FAST, uptime: () => 1e9 };
    const ex = new Exhaust(o), ctl = path.join(b.dir, 'ctl'), server = net.createServer((s) => ex.serve(s)).listen(ctl);
    const c = net.connect(ctl);
    let last = null, buf = '', errors = 0;
    c.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); l.forEach((x) => { const m = JSON.parse(x); if (m.type === 'state') last = m; else errors++; }); });
    const send = (r) => c.write((typeof r === 'string' ? r : JSON.stringify(r)) + '\n');
    ex.link.start();
    await until(() => last && last.link === 'ready', 'ready');
    await sleep(100);
    assert.deepStrictEqual(bmw.writes, [], 'nothing chosen yet: the module keeps its own setup');
    send({ cmd: 'mode', mode: 'SPORT' });
    await until(() => bmw.writes.length === 4, 'the sport setup');
    assert.deepStrictEqual(bmw.writes, ['faa602120317', 'faa602036469', 'faa602041e24', 'faa602100113']);
    await until(() => last.live.popcorn === true, 'its state');
    assert.deepStrictEqual(last.live, PRESETS.SPORT);
    send({ cmd: 'mode', mode: 'SPORT' }); send('nonsense'); send({ cmd: 'mode', mode: 'WARP' }); send('null');
    await until(() => errors === 3, 'errors');
    assert.strictEqual(bmw.writes.length, 4, 'the same mode again sends nothing');
    send({ cmd: 'set', patch: { popcorn: false, mute: true } });
    await until(() => bmw.writes.length === 6, 'the change');
    send({ cmd: 'mode', mode: 'COMFORT' });
    await until(() => bmw.writes.length === 10, 'comfort');
    await until(() => last.live.sound === 8, 'its state');
    assert.strictEqual(last.live.mute, true, 'a mode does not unmute');
    send({ cmd: 'mode', mode: 'SPORT' });
    await until(() => bmw.writes.length === 14, 'sport again');
    await until(() => last.live.sound === 3, 'its state');
    assert.strictEqual(last.live.popcorn, false, 'changed in Sport: kept for Sport');
    assert.strictEqual(last.presets.COMFORT.volume, 60);
    const n = bmw.writes.length;
    send({ cmd: 'auto', on: false }); send({ cmd: 'mode', mode: 'ECO' });
    await until(() => last.mode === 'ECO', 'eco');
    assert.strictEqual(bmw.writes.length, n, 'not followed');
    send({ cmd: 'set', patch: { volume: 20, startup: true } }); send({ cmd: 'store', mode: 'ECO' });
    await until(() => last.presets.ECO.volume === 20, 'stored');
    assert.strictEqual(last.presets.ECO.startup, undefined, 'the start-up sound is not part of a mode');
    await until(() => bmw.writes.length === n + 2, 'both');
    assert.strictEqual(last.presets.SPORT.volume, 100, 'without auto nothing goes to a mode by itself');
    send({ cmd: 'forget' });
    await until(() => last.address === '' || last.link === 'searching', 'forgotten');
    await until(() => last.link === 'ready' && last.address === 'AA:BB:CC:DD:EE:01', 'found again');
    ex.saveNow();
    const again = new Exhaust(o);
    assert.strictEqual(again.auto, false); assert.strictEqual(again.presets.ECO.volume, 20); assert.strictEqual(again.live.startup, true);
    assert.strictEqual(again.link.address, 'AA:BB:CC:DD:EE:01');
    clearTimeout(ex._saving);
    await ex.link.stop();
    c.destroy(); server.close(); bmw.bus.close(); bmw.tty.stop(); b.stop();
});

(async () => {
    let bad = 0;
    for (const [name, fn] of tests) {
        if (process.argv[2] && name.indexOf(process.argv[2]) < 0) continue;
        try { await fn(); console.log('ok   ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
    }
    process.exit(bad ? 1 : 0);
})();
