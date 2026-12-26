'use strict';
/**
 * modes.js - the car's driving mode (FES statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience, a
 * name or a number) as one of the three setups; null for anything else (starting, invalid, unknown).
 * The numbers as in idrive7-apps' Engine Config.
 */
const NUMBERS = { 1: 'SPORT', 2: 'SPORT', 3: 'SPORT', 4: 'COMFORT', 5: 'COMFORT', 6: 'COMFORT', 7: 'ECO', 8: 'ECO', 9: 'ECO', 10: 'COMFORT',
    15: 'SPORT', 16: 'SPORT', 17: 'COMFORT', 18: 'ECO', 19: 'COMFORT', 20: 'ECO', 21: 'ECO', 23: 'SPORT', 28: 'SPORT' };

function modeOf(raw) {
    if (raw && typeof raw === 'object') raw = raw.name !== undefined ? raw.name : raw.value;
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    if (!isNaN(Number(raw))) return NUMBERS[Number(raw)] || null;
    const s = String(raw).toUpperCase();
    if (/SPORT|BOOST/.test(s)) return 'SPORT';
    if (/ECO|ELECTRIC|ELEKTR/.test(s)) return 'ECO';
    if (/COMFORT|ADAPTIVE|HYBRID/.test(s)) return 'COMFORT';
    return null;
}
module.exports = { modeOf };
