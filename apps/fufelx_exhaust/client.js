'use strict';
/** client.js - the app's connection to fufelx-exhaustd: JSON lines on a socket, connected again when it drops. */
const net = require('net');
const { EventEmitter } = require('events');
const CTL = process.env.EXHAUST_CTL || '/run/fufelx-exhaustd/ctl.sock';
const AGAIN_MS = 3000, MAX = 65536;

/** Events: 'state'. state: the service's last state, or null while it is not there. */
class Client extends EventEmitter {
    constructor(log) { super(); this.log = log; this.state = null; this.mode = null; this._open(); }
    _open() {
        let buf = '';
        const s = this.sock = net.connect(CTL);
        s.setEncoding('utf8');
        s.on('connect', () => { this.up = true; this.log.info('service connected'); if (this.mode) this.send({ cmd: 'mode', mode: this.mode }); });
        s.on('data', (d) => {
            buf += d;
            for (let i; (i = buf.indexOf('\n')) >= 0;) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 1);
                try { const m = JSON.parse(line); if (m.type === 'state') { this.state = m; this.emit('state'); } } catch (e) { this.log.warn('service: ' + e.message); }
            }
            if (buf.length > MAX) s.destroy();
        });
        s.on('error', (e) => { if (e.message !== this.last) { this.last = e.message; this.log.info('service: ' + e.message); } });
        s.on('close', () => {
            this.up = false;
            if (this.state) { this.state = null; this.emit('state'); }
            setTimeout(() => this._open(), AGAIN_MS);
        });
    }
    send(r) { if (this.up) this.sock.write(JSON.stringify(r) + '\n'); return !!this.up; }
    /** The driving mode; kept, and told again to a service that comes later. */
    setMode(mode) { if (!mode || mode === this.mode) return; this.mode = mode; this.send({ cmd: 'mode', mode }); }
}
module.exports = { Client };
