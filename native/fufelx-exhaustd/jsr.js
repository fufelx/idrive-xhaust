'use strict';
/**
 * jsr.js - the JSR / XHAUST module's packets (docs/PROTOCOL.md).
 *
 *   FA A6 LEN CMD payload... SUM      LEN = 1 + payload length, SUM = LEN + CMD + payload, mod 256
 */
const CMD = { VOLUME: 3, BOOST: 4, MUTE: 5, TONE: 13, RPM: 17, STARTUP: 14, POPCORN: 16, SOUND: 18 };

function packet(cmd, payload) {
    const body = [1 + payload.length, cmd].concat(payload);
    const sum = body.reduce((a, b) => a + b, 0) & 0xff;
    return Buffer.from([0xfa, 0xa6].concat(body, [sum]));
}

/** The app's slider, 0-100, as the module takes it: 0, or 55-100. */
function volumeByte(v) { return v === 0 ? 0 : Math.round(0.45 * v) + 55; }

const int = (lo, hi) => (v) => (typeof v === 'number' && Math.floor(v) === v && v >= lo && v <= hi ? v : undefined);
/** [low, high], both in range, low not above high. */
const pair = (lo, hi) => (v) => (Array.isArray(v) && v.length === 2 && v.every((x) => int(lo, hi)(x) !== undefined) && v[0] <= v[1] ? [v[0], v[1]] : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);

/** Everything that can be set, in the order it is sent. */
const FIELDS = {
    sound: { check: int(1, 8), packet: (v) => packet(CMD.SOUND, [v]) },
    volume: { check: int(0, 100), packet: (v) => packet(CMD.VOLUME, [volumeByte(v)]) },
    // the phone app's Dynamic is the boost command (command 10, "dynamic", is never sent by it). 1 is quiet at low
    // revs, 6 loud at all of them: the manual counts the same steps the other way round, its level 6 is our 1
    dynamic: { check: int(1, 6), packet: (v) => packet(CMD.BOOST, [6 * (v - 1)]) },
    popcorn: { check: bool, packet: (v) => packet(CMD.POPCORN, [v ? 1 : 0]) },
    rpm: { check: pair(700, 5000), packet: (v) => packet(CMD.RPM, [v[0] & 0xff, v[0] >> 8, v[1] & 0xff, v[1] >> 8]) },   // popcorn from, shift sound from
    tone: { check: pair(0, 100), packet: (v) => packet(CMD.TONE, v) },                                                // at low revs, at high revs
    startup: { check: bool, packet: (v) => packet(CMD.STARTUP, [v ? 1 : 0]) },
    mute: { check: bool, packet: (v) => packet(CMD.MUTE, [v ? 1 : 0]) },
};
const ORDER = Object.keys(FIELDS);

/** Only the known fields with values in range; everything else is dropped. */
function clean(patch, only) {
    const out = {};
    if (!patch || typeof patch !== 'object') return out;
    ORDER.forEach((k) => {
        if (only && only.indexOf(k) < 0) return;
        const v = FIELDS[k].check(patch[k]);
        if (v !== undefined) out[k] = v;
    });
    return out;
}

module.exports = { packet, volumeByte, FIELDS, ORDER, clean };
