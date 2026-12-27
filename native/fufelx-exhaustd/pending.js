'use strict';
/**
 * pending.js - the request GeniviBTService still waits for an answer to, read from its memory. Nothing is written.
 *
 * Its library (libwicome_gatt.so) loses an answer that arrives together with something else, and waits for ever
 * (docs/BMW-BLUETOOTH.md). The same request sent again brings the same answer again, and it goes on. What it
 * asked is in a buffer its device structure points to:
 *
 *   +0 the terminal's file number   +8 its callback   +24 sequence   +32 semaphore   +48 -> the request
 *
 * Everything is checked before it is believed: the file number is this terminal's, the callback is in the service's
 * code, the sequences agree, and the request is one that only reads.
 */
const fs = require('fs');
const LIBRARY = '/usr/lib/wicome/libwicome_gatt.so', SERVICE = 'GeniviBTService';
const STEP = 1 << 20, SIZE = 64;

const u64 = (b, o) => b.readUInt32LE(o) + b.readUInt32LE(o + 4) * 4294967296;

/** A request that only reads: 00 seq 01 (01-0A) length rest. Null for anything else. */
function readRequest(b, seq) {
    if (b.length < 6 || b[0] !== 0 || b[1] !== seq || b[2] !== 1 || b[3] < 1 || b[3] > 0x0a) return null;
    const size = 6 + b.readUInt16BE(4);
    return size <= SIZE && size <= b.length ? Buffer.from(b.slice(0, size)) : null;
}
/** The structures in the first `end` bytes of block: fn(file number, sequence, request address). */
function structures(block, end, isCode, fn) {
    for (let o = 0; o < end && o + 56 <= block.length; o += 8) {
        const file = block.readUInt32LE(o);
        if (file < 3 || file > 4095 || block.readUInt32LE(o + 4) > 1 || !isCode(u64(block, o + 8))) continue;
        fn(file, block[o + 24], u64(block, o + 48));
    }
}

function find(terminal) {
    const pid = fs.readdirSync('/proc').filter((p) => {
        if (!/^\d+$/.test(p)) return false;
        try { return fs.readFileSync('/proc/' + p + '/comm', 'latin1').trim() === SERVICE; } catch (e) { return false; }
    })[0];
    if (!pid) return null;
    const maps = fs.readFileSync('/proc/' + pid + '/maps', 'latin1').trim().split('\n').map((l) => {
        const m = /^(\w+)-(\w+) (\S+) \w+ \S+ \d+\s*(.*)$/.exec(l);
        return { from: parseInt(m[1], 16), to: parseInt(m[2], 16), mode: m[3], file: m[4] };
    });
    if (!maps.some((m) => m.file === LIBRARY)) return null;
    const code = maps.filter((m) => /x/.test(m.mode) && m.file.slice(-SERVICE.length - 1) === '/' + SERVICE);
    const isCode = (a) => code.some((m) => a >= m.from && a < m.to);
    const mem = fs.openSync('/proc/' + pid + '/mem', 'r');
    try {
        const read = (at, n, into) => { const b = into || Buffer.alloc(n); try { return b.slice(0, fs.readSync(mem, b, 0, n, at)); } catch (e) { return b.slice(0, 0); } };
        const block = Buffer.alloc(STEP + SIZE);
        let found = null;
        for (const m of maps) {
            if (found || !/^rw/.test(m.mode) || (m.file && m.file[0] === '/')) continue;       // (the heaps have no file)
            for (let a = m.from; a < m.to && !found; a += STEP) {
                structures(read(a, Math.min(STEP + SIZE, m.to - a), block), STEP, isCode, (file, seq, at) => {
                    if (found) return;
                    try { if (fs.readlinkSync('/proc/' + pid + '/fd/' + file) !== terminal) return; } catch (e) { return; }
                    found = readRequest(read(at, SIZE), seq);
                });
            }
        }
        return found;
    } finally { fs.closeSync(mem); }
}
module.exports = { find, readRequest, structures };
