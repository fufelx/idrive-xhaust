'use strict';
/**
 * fake-bmw.js - a stand-in for GeniviBTService on a real dbus-daemon, as far as link.js uses it, with what was
 * seen on the car: LE devices only with the search filter set, a characteristic list that grows after Connect,
 * and a service that hangs for good when it is disconnected while the list grows.
 */
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const { Bus } = require('../native/fufelx-exhaustd/dbus');

const children = [];
process.on('exit', () => children.forEach((c) => c.kill()));       // also after a failed test

function startBus() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-')), sock = path.join(dir, 'bus');
    const conf = path.join(dir, 'bus.conf');
    fs.writeFileSync(conf, '<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">' +
        '<busconfig><listen>unix:path=' + sock + '</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>');
    const p = spawn('dbus-daemon', ['--config-file=' + conf, '--nofork'], { stdio: 'inherit' });
    children.push(p);
    return new Promise((res, rej) => {
        let n = 0;
        const t = setInterval(() => { if (fs.existsSync(sock)) { clearInterval(t); res({ sock, dir, stop: () => p.kill() }); } else if (++n > 100) { clearInterval(t); rej(new Error('no bus')); } }, 20);
    });
}

/** The stack's side of a device's terminal: what is written to it, message by message. */
class Terminal {
    constructor(onMessage) {
        this.p = spawn('python3', ['-u', '-c', 'import os,pty,tty\nm,s=pty.openpty()\ntty.setraw(s)\nprint(os.ttyname(s))\nwhile 1: print(os.read(m,1024).hex())']);
        children.push(this.p);
        this.ready = new Promise((res) => {
            let buf = '', name = null;
            this.p.stdout.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); l.forEach((x) => { if (name) onMessage(x); else res(name = x); }); });
        });
    }
    stop() { this.p.kill(); }
}

class FakeBmw {
    constructor(o) {
        Object.assign(this, { mac: 'AA_BB_CC_DD_EE_01', alias: 'JSR-ED29', present: true, growMs: 150, connectError: 0, foreignSearch: false, stalls: 0 }, o);
        this.calls = []; this.writes = []; this.searching = false; this.le = false; this.status = 'disconnected'; this.hung = false; this.listed = true;
    }
    async start(sock) {
        this.ttyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-tty-'));
        this.raw = [];
        this.tty = new Terminal((hex) => { if (hex === this.open) { this.resume(); return; } this.raw.push(hex); this.writes.push(hex.slice(24)); });
        fs.symlinkSync(await this.tty.ready, path.join(this.ttyDir, 'GATT_' + this.mac));
        this.bus = await new Bus(sock).connect(); this.bus.onCall = (m, reply) => this.called(m, reply); await this.own('org.bluez.hci0'); return this; }
    own(n) { return this.bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName', 'su', [n, 0]).catch(() => {}); }
    disown(n) { return this.bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ReleaseName', 's', [n]).catch(() => {}); }
    get dev() { return 'dev_LE_' + this.mac; }
    get chars() { return ['GAP_1.char_2A00_2', 'svc_FFF0_13.char_FFF1_14', 'svc_FFF0_13.char_FFF2_18', 'svc_FFF0_13.char_FFF3_21'].map((c) => 'org.bluez.bluez.GattCharacteristic.v1_0_org.bluez.hci0.' + this.dev + '.' + c); }
    async appear(mac) {
        await this.own('org.bluez.bluez.Device.v3_0_org.bluez.hci0.dev_LE_' + mac);
        await this.own('org.bluez.bluez.Service.v3_0_org.bluez.hci0.dev_LE_' + mac + '.GATT');
    }
    /** The lost answer came after all: the list goes on, and stops again while there are stalls left. */
    async resume() {
        this.open = null;
        if (this.stalls-- > 0) { await this.own(this.chars[1]); this.open = '000701040006000e000d0017'; return; }
        for (const c of this.chars) { await new Promise((r) => setTimeout(r, this.growMs)); await this.own(c); }
        this.listed = true;
    }
    async called(m, reply) {
        const args = JSON.stringify(m.args);
        this.calls.push(m.member);
        if (this.hung) return;
        const err = (n) => reply('i', [n]);
        switch (m.member) {
        case 'getPoweredAttribute': reply('b', [true]); break;
        case 'getDiscoveringAttribute': reply('b', [this.foreignSearch || this.searching]); break;
        case 'SetDiscoveryFilter': this.le = args === '[[["Transport",[3,{"sig":"s","value":"le"}]]]]'; this.filterArgs = args; err(0); break;
        case 'StartDiscovery':
            this.searching = true; err(0);
            if (this.le) setTimeout(async () => { await this.appear('11_22_33_44_55_66'); if (this.present) await this.appear(this.mac); }, 60);
            break;
        case 'StopDiscovery': this.searching = false; err(0); break;
        case 'getAliasAttribute': reply('s', [m.path.indexOf(this.dev) >= 0 ? this.alias : 'Headphones']); break;
        case 'getStatusAttribute': reply('s', [this.status]); break;
        case 'Connect':
            if (this.connectError) { err(this.connectError); break; }
            this.status = 'connected'; this.listed = false; err(0);
            const stalled = this.stalls-- > 0;
            for (const c of (stalled ? this.chars.slice(0, 1) : this.chars)) { await new Promise((r) => setTimeout(r, this.growMs)); await this.own(c); }
            if (stalled) this.open = '000501040006000a0009000c'; else this.listed = true;
            break;
        case 'Disconnect':
            if (!this.listed) { this.hung = true; break; }
            this.status = 'disconnected'; err(0);
            for (const c of this.chars) await this.disown(c);
            break;
        case 'WriteValue': this.hung = true; break;          // (as good as: it did sooner or later)
        default: break;
        }
    }
}
module.exports = { startBus, FakeBmw };
