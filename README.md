# Exhaust for iDrive 7

Control a **JSR / XHAUST active-sound exhaust** from the BMW iDrive screen instead of the phone app, with a sound setup for each driving mode.

**No extra hardware.** The head unit talks to the exhaust module over its own built-in Bluetooth.

![Exhaust page](docs/media/exhaust.png)

> **Early version (0.1.1), not reliable yet.** It installs and runs, but on the first car the connection got stuck at the first try with 0.1.0.
> 0.1.1 has a likely fix that has not been tried on a car.
> Read [What is tested](#what-is-tested) and [Risks](#risks) first.

## Features

- Pick one of the module's 8 sounds, by touch
- Volume, dynamic (1–6), popcorn, start-up sound, and the exhaust sound on or off
- **A setup for Sport, Comfort and Eco**, applied when you switch the driving mode
- Works in the background: the app does not have to be open
- Reconnects by itself, and can release the module for the phone app
- English and Russian

| Driving modes | Connection |
|---|---|
| ![Modes page](docs/media/modes.png) | ![Connection page](docs/media/connection.png) |

*Screenshots from the emulator.*

## Requirements

- A BMW with **iDrive 7 (MGU)** and [root SSH](https://github.com/cauliflowermossgrape/idrive7-8-ssh-root)
- The [MGU Store](https://github.com/robertnisipeanu/mgu-store), with its Renderer for touch
- A JSR / XHAUST module that works with the XHAUST phone app

iDrive 8 is not supported.

## What is tested

| | Status |
|---|---|
| Sounds, volume, popcorn, mute on a JSR-281C | ✅ on the car, from a laptop |
| Dynamic | ❌ not yet: 0.1.1 sends the command the phone app uses |
| Finding the module, connecting and muting it from the head unit's Bluetooth | ✅ on the car (G22, Broadcom BCM89359), with a script |
| The service: search, reconnect, driving modes, error handling | ✅ on a bench, against a simulated BMW Bluetooth service |
| The screens | ✅ in the emulator |
| Installing from the Store and running the app | ✅ on the car |
| Reading the driving mode | ✅ on the car (Comfort; the others not checked) |
| The app connecting to the module | ❌ stuck halfway with 0.1.0, 0.1.1 not tried |
| Hours of connection next to calls, music and CarPlay | ❌ not yet |
| Start-up sound | ❌ not yet, taken from the phone app's code |
| Other JSR / XHAUST modules, head units with an NXP chip | ❌ unknown |

If you try it, please open an issue with your car, module and result, good or bad.

## Install

1. In the Store open **Sources → Add source** and enter `fufelx/idrive-xhaust`, branch `main`.
2. Install **Exhaust**. The Store installs the **Exhaust service** with it.
3. **Restart the head unit** (hold the volume knob for about 30 seconds). The service only starts after a restart.
4. Close the XHAUST app on your phone: the module accepts one connection at a time.
5. Start the engine and open **Exhaust**. The badge at the top shows **Connected**. After a start the first search
   waits until the head unit has been up for 75 seconds, so that your phone can connect first.

## Use

**Exhaust** changes what plays now. **Modes** holds the setup of each driving mode:

| Mode | Sound | Volume | Dynamic | Popcorn |
|---|---|---:|---:|---|
| Sport | 3 (SLS) | 100 | 6 | on |
| Comfort | 8 (M4) | 60 | 2 | off |
| Eco | 8 (M4) | 35 | 1 | off |

These are the defaults. Change them there, or set up a sound on the first page and press **Save current sound**
under a mode. Adaptive counts as Comfort, Sport Plus and Sport Individual as Sport. A change on the first page lasts until the next change
of the driving mode. Turn **Follow the driving mode** off to choose everything by hand.

**Connection → Release for the phone** disconnects the module so the phone app can use it. It stays released until you press **Connect**.

### Other sound names

The names are those of a JSR-281C. If your module has other sounds, create `/var/opt/fufelx-exhaustd/config.json` on the head unit:

```json
{ "sounds": ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"] }
```

`"name": "XYZ"` sets how the module's Bluetooth name starts (default `JSR`), and `"address": "AA:BB:CC:DD:EE:FF"` picks one module
when there are several. Restart the head unit afterwards.

## Risks

- **The Bluetooth service is shared with your phone.** While this was being developed, a disconnect hung it twice, and
  the phone had no Bluetooth until the head unit was restarted. The service no longer disconnects in that situation, and stops sending anything when Bluetooth
  stops answering. It can still happen.
- If it does: restart the head unit. If it keeps happening, remove **Exhaust** and **Exhaust service** in the Store and restart.
- Your car, your risk. Root access and third-party software can cause faults and affect the warranty.
- Loud exhaust sound may be illegal where you drive. Set the sound up while parked.

## Troubleshooting

| You see | Do |
|---|---|
| Service not running | Restart the head unit once after installing |
| Waiting: module not found | Start the engine, close the phone app, then press **Search now** |
| Waiting: the car is searching for a device | Leave the car's Bluetooth menu |
| Module stuck | Switch the engine off for a minute so the module loses power, or restart the head unit |
| Bluetooth fault | Restart the head unit |
| Driving mode: not reported yet | Switch the mode once. If it stays, open an issue |

Log, over SSH on the head unit:

```sh
journalctl -u fufelx-exhaustd -b --no-pager
```

It contains the module's state changes and driving modes. The module's Bluetooth address is in `state.json`, not in the log.

## How it works

```
driving mode ──► Exhaust app ──JSON, unix socket──► fufelx-exhaustd ──D-Bus──► BMW Bluetooth ──BLE──► module
                 (screen)                           (root service)            (GeniviBTService)
```

Apps on the head unit cannot use Bluetooth themselves, so a small root service holds the connection. It is plain JavaScript on the
head unit's own Node 8, with no dependencies and no binaries.

- [docs/PROTOCOL.md](docs/PROTOCOL.md): the module's Bluetooth protocol
- [docs/BMW-BLUETOOTH.md](docs/BMW-BLUETOOTH.md): **using BLE devices from an iDrive 7 head unit**, useful for other projects too

| Path | |
|---|---|
| `apps/fufelx_exhaust` | the app |
| `native/fufelx-exhaustd` | the service |
| `kit` | app kit from idrive7-apps, slightly changed |
| `test` | bench tests |
| `tools/pc` | command-line client for a computer |

## Development

```sh
node test/run.js                                              # needs Linux and dbus-daemon
python3 kit/tools/build.py --preview-only fufelx_exhaust      # stages the app without BMW's SDK
```

The tests also pass on Node 8.16.2, the version on the head unit. BMW's SDK is not in this repository and must not be added:
the head unit supplies it when it builds the app.

## Credits

- [cauliflowermossgrape](https://github.com/cauliflowermossgrape): the app kit and SSH root
- [robertnisipeanu](https://github.com/robertnisipeanu): MGU Store

[MIT](LICENSE). Other people's code: [THIRD_PARTY.md](THIRD_PARTY.md).

Not affiliated with BMW, JSR Performance or XHAUST. Names of cars and brands belong to their owners.
