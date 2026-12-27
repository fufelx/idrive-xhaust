'use strict';
/**
 * tty.js - a GATT "write without response" straight to the Bluetooth stack (wicome).
 *
 * For each connected LE device the stack has a pseudo-terminal, /tmp/spp/GATT_<address>, through which
 * GeniviBTService talks to it (libwicome_gatt.so). A request there, numbers big-endian:
 *
 *   00 | sequence | 01 0B (write without response) | length of the rest | handle | offset | data length | data
 *
 * The answer goes to GeniviBTService's reader, which ignores one whose sequence is not the one it waits for. It
 * counts its own up from 0 with each request, a few dozen for a module's list, so ours is far above.
 */
const fs = require('fs');
const path = require('path');
const DIR = '/tmp/spp', SEQUENCE = 0xf0;

function request(handle, data) {
    const b = Buffer.alloc(12 + data.length);
    b[1] = SEQUENCE;
    b.writeUInt16BE(0x010b, 2);
    b.writeUInt16BE(6 + data.length, 4);
    b.writeUInt16BE(handle, 6);
    b.writeUInt16BE(data.length, 10);
    data.copy(b, 12);
    return b;
}
/** dev: 'dev_LE_AA_BB_..'. Throws when the terminal is gone (the link too, then). */
function terminal(dir, dev) {
    const link = path.join(dir, 'GATT_' + dev.slice(7)), t = fs.readlinkSync(link);
    if (!/^\/dev\/pts\/\d+$/.test(t)) throw new Error(link + ' is not a terminal');
    return t;
}
function send(dir, dev, handle, data) { raw(terminal(dir, dev), request(handle, data)); }
function raw(t, b) {
    const c = fs.constants, fd = fs.openSync(t, c.O_WRONLY | c.O_NOCTTY | c.O_NONBLOCK);
    try { if (fs.writeSync(fd, b, 0, b.length) !== b.length) throw new Error('short write'); } finally { fs.closeSync(fd); }
}
module.exports = { request, send, raw, terminal, DIR };
