'use strict';
/**
 * dbus.js - a small D-Bus client in plain Node (8.16 on the head unit), no dependencies.
 *
 * Little-endian only. Values: numbers, strings, booleans, arrays; a struct is an array, a dict is an array of
 * [key, value] pairs, a variant is { sig, value }, `ay` is a Buffer. 64-bit integers are read as numbers.
 */
const net = require('net');
const { EventEmitter } = require('events');

const ALIGN = { y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, a: 4, '(': 8, '{': 8, v: 1, h: 4 };
const MAX_MESSAGE = 16 * 1024 * 1024;

/** One complete type at position i of a signature: its end. */
function typeEnd(sig, i) {
    const c = sig[i];
    if (c === undefined) throw new Error('bad signature ' + sig);
    if (c === 'a') return typeEnd(sig, i + 1);
    if (c === '(' || c === '{') {
        const close = c === '(' ? ')' : '}';
        let p = i + 1;
        while (sig[p] !== close) p = typeEnd(sig, p);
        return p + 1;
    }
    if (!ALIGN[c]) throw new Error('bad type ' + c + ' in ' + sig);
    return i + 1;
}
function split(sig) {
    const out = [];
    for (let i = 0; i < sig.length;) { const e = typeEnd(sig, i); out.push(sig.slice(i, e)); i = e; }
    return out;
}

class Writer {
    constructor() { this.parts = []; this.len = 0; }
    push(b) { this.parts.push(b); this.len += b.length; }
    align(n) { const p = (n - (this.len % n)) % n; if (p) this.push(Buffer.alloc(p)); }
    u32(v) { this.align(4); const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); this.push(b); }
    write(type, v) {
        const c = type[0];
        this.align(ALIGN[c]);
        let b;
        switch (c) {
        case 'y': this.push(Buffer.from([v & 0xff])); break;
        case 'b': this.u32(v ? 1 : 0); break;
        case 'q': b = Buffer.alloc(2); b.writeUInt16LE(v, 0); this.push(b); break;
        case 'n': b = Buffer.alloc(2); b.writeInt16LE(v, 0); this.push(b); break;
        case 'u': this.u32(v); break;
        case 'i': b = Buffer.alloc(4); b.writeInt32LE(v, 0); this.push(b); break;
        case 'd': b = Buffer.alloc(8); b.writeDoubleLE(v, 0); this.push(b); break;
        case 's': case 'o': b = Buffer.from(v, 'utf8'); this.u32(b.length); this.push(b); this.push(Buffer.alloc(1)); break;
        case 'g': b = Buffer.from(v, 'latin1'); this.push(Buffer.from([b.length])); this.push(b); this.push(Buffer.alloc(1)); break;
        case 'v': this.write('g', v.sig); this.write(v.sig, v.value); break;
        case '(': case '{': split(type.slice(1, -1)).forEach((t, i) => this.write(t, v[i])); break;
        case 'a': {
            const el = type.slice(1), head = Buffer.alloc(4);
            this.push(head);
            this.align(ALIGN[el[0]]);          // (the padding is not part of the array's length)
            const start = this.len;
            if (el === 'y') this.push(Buffer.from(v)); else for (const x of v) this.write(el, x);
            head.writeUInt32LE(this.len - start, 0);
            break;
        }
        default: throw new Error('cannot write type ' + type);
        }
    }
    done() { return Buffer.concat(this.parts, this.len); }
}

class Reader {
    constructor(buf, pos) { this.b = buf; this.p = pos || 0; }
    align(n) { this.p += (n - (this.p % n)) % n; }
    read(type) {
        const c = type[0], b = this.b;
        this.align(ALIGN[c]);
        const at = this.p;
        switch (c) {
        case 'y': this.p += 1; return b.readUInt8(at);
        case 'b': this.p += 4; return b.readUInt32LE(at) !== 0;
        case 'q': this.p += 2; return b.readUInt16LE(at);
        case 'n': this.p += 2; return b.readInt16LE(at);
        case 'u': case 'h': this.p += 4; return b.readUInt32LE(at);
        case 'i': this.p += 4; return b.readInt32LE(at);
        case 'x': this.p += 8; return b.readInt32LE(at + 4) * 4294967296 + b.readUInt32LE(at);
        case 't': this.p += 8; return b.readUInt32LE(at + 4) * 4294967296 + b.readUInt32LE(at);
        case 'd': this.p += 8; return b.readDoubleLE(at);
        case 's': case 'o': { const n = b.readUInt32LE(at); this.p = at + 4 + n + 1; return b.toString('utf8', at + 4, at + 4 + n); }
        case 'g': { const n = b.readUInt8(at); this.p = at + 1 + n + 1; return b.toString('latin1', at + 1, at + 1 + n); }
        case 'v': { const sig = this.read('g'); return { sig, value: this.read(sig) }; }
        case '(': case '{': return split(type.slice(1, -1)).map((t) => this.read(t));
        case 'a': {
            const n = b.readUInt32LE(at), el = type.slice(1);
            this.p = at + 4;
            this.align(ALIGN[el[0]]);
            const end = this.p + n;
            if (end > b.length) throw new Error('array past the message');
            if (el === 'y') { const out = Buffer.from(b.slice(this.p, end)); this.p = end; return out; }
            const out = [];
            while (this.p < end) out.push(this.read(el));
            return out;
        }
        default: throw new Error('cannot read type ' + type);
        }
    }
}

const HEADER = { path: [1, 'o'], iface: [2, 's'], member: [3, 's'], error: [4, 's'], replySerial: [5, 'u'], dest: [6, 's'], sender: [7, 's'], sig: [8, 'g'] };
const HEADER_NAME = {};
Object.keys(HEADER).forEach((k) => { HEADER_NAME[HEADER[k][0]] = k; });
const TYPE = { CALL: 1, RETURN: 2, ERROR: 3, SIGNAL: 4 };

/** m = { type, serial, path, iface, member, dest, sig, args, replySerial, error } */
function encode(m) {
    const body = new Writer();
    split(m.sig || '').forEach((t, i) => body.write(t, m.args[i]));
    const bytes = body.done(), h = new Writer();
    h.push(Buffer.from([0x6c, m.type, 0, 1]));
    h.u32(bytes.length);
    h.u32(m.serial);
    const fields = Object.keys(HEADER).filter((k) => m[k] !== undefined && m[k] !== '').map((k) => [HEADER[k][0], { sig: HEADER[k][1], value: m[k] }]);
    h.write('a(yv)', fields);
    h.align(8);
    return Buffer.concat([h.done(), bytes]);
}
/** The first message in buf: { size, message }, or null when it is not all there yet. */
function decode(buf) {
    if (buf.length < 16) return null;
    if (buf[0] !== 0x6c) throw new Error('big-endian or broken message');
    const bodyLen = buf.readUInt32LE(4), fieldsLen = buf.readUInt32LE(12);
    const start = Math.ceil((16 + fieldsLen) / 8) * 8, size = start + bodyLen;
    if (size > MAX_MESSAGE) throw new Error('message too long');
    if (buf.length < size) return null;
    const m = { type: buf[1], serial: buf.readUInt32LE(8), args: [] };
    new Reader(buf.slice(0, start), 12).read('a(yv)').forEach((f) => { if (HEADER_NAME[f[0]]) m[HEADER_NAME[f[0]]] = f[1].value; });
    if (m.sig) { const r = new Reader(buf.slice(start, size)); m.args = split(m.sig).map((t) => r.read(t)); }
    return { size, message: m };
}

class DBusError extends Error {
    constructor(name, text) { super(name + (text ? ': ' + text : '')); this.dbus = name; }
}

/** Events: 'close' (error or null), 'signal' (message). */
class Bus extends EventEmitter {
    constructor(socketPath) { super(); this.path = socketPath; this.serial = 0; this.waiting = new Map(); this.buf = Buffer.alloc(0); this.open = false; this.onCall = null; }
    connect() {
        return new Promise((resolve, reject) => {
            const s = this.sock = net.connect(this.path);
            let auth = true, line = '';
            const uid = Buffer.from(String(process.getuid())).toString('hex');
            const fail = (e) => { this._close(e); reject(e); };
            const timer = setTimeout(() => fail(new Error('no answer from the bus')), 8000);
            s.on('connect', () => s.write('\0AUTH EXTERNAL ' + uid + '\r\n'));
            s.on('error', (e) => { clearTimeout(timer); fail(e); });
            s.on('close', () => { clearTimeout(timer); fail(new Error('bus connection closed')); });
            s.on('data', (d) => {
                if (auth) {
                    line += d.toString('latin1');
                    if (line.indexOf('\r\n') < 0) return;
                    if (line.slice(0, 3) !== 'OK ') { clearTimeout(timer); fail(new Error('the bus refused us: ' + line.trim())); return; }
                    auth = false;
                    s.write('BEGIN\r\n');
                    this.open = true;
                    this.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'Hello')
                        .then((r) => { clearTimeout(timer); this.name = r[0]; resolve(this); }, (e) => { clearTimeout(timer); fail(e); });
                    return;
                }
                try { this._data(d); } catch (e) { fail(e); }
            });
        });
    }
    _data(d) {
        this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
        for (let r; (r = decode(this.buf));) {
            this.buf = this.buf.slice(r.size);
            const m = r.message;
            if (m.type === TYPE.SIGNAL) this.emit('signal', m);
            else if (m.type === TYPE.CALL) this._called(m);
            else {
                const w = this.waiting.get(m.replySerial);
                if (!w) continue;                // answered after we gave up on it
                this.waiting.delete(m.replySerial);
                clearTimeout(w.timer);
                if (m.type === TYPE.ERROR) w.reject(new DBusError(m.error, typeof m.args[0] === 'string' ? m.args[0] : ''));
                else w.resolve(m.args);
            }
        }
    }
    _called(m) {
        const answer = (o) => { if (this.open) this.sock.write(encode(Object.assign({ serial: ++this.serial, replySerial: m.serial, dest: m.sender }, o))); };
        if (this.onCall) this.onCall(m, (sig, args) => answer({ type: TYPE.RETURN, sig, args }));
        else answer({ type: TYPE.ERROR, error: 'org.freedesktop.DBus.Error.UnknownMethod' });
    }
    call(dest, path, iface, member, sig, args, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (!this.open) { reject(new Error('not connected to the bus')); return; }
            const serial = ++this.serial;
            const bytes = encode({ type: TYPE.CALL, serial, dest, path, iface, member, sig: sig || '', args: args || [] });
            const timer = setTimeout(() => {
                this.waiting.delete(serial);
                const e = new DBusError('timeout', member);
                e.timeout = true;
                reject(e);
            }, timeoutMs || 5000);
            this.waiting.set(serial, { resolve, reject, timer });
            this.sock.write(bytes);
        });
    }
    names() { return this.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames').then((r) => r[0]); }
    close() { if (this.sock) this.sock.destroy(); this._close(null); }
    _close(e) {
        if (this.closed) return;
        this.closed = true;
        this.open = false;
        this.waiting.forEach((w) => { clearTimeout(w.timer); w.reject(new Error('bus connection closed')); });
        this.waiting.clear();
        if (this.sock) this.sock.destroy();
        this.emit('close', e);
    }
}

module.exports = { Bus, DBusError, encode, decode, split, Writer, Reader, TYPE };
