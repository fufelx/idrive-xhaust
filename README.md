# Exhaust for iDrive 7

Control a **JSR / XHAUST active-sound exhaust** from the BMW iDrive screen instead of the phone app, with a sound setup for each driving mode.

**No extra hardware.** The head unit talks to the exhaust module over its own built-in Bluetooth.

![Exhaust page](docs/media/exhaust.png)

> **Early version (0.1.5).** It works on the one car it was made on, for a few days so far. Do not use anything older: it can hang the
> head unit's Bluetooth, up to 0.1.4 when the car goes to sleep.
> Read [What is tested](#what-is-tested) and [Risks](#risks) first.

## Features

- Pick one of the module's 8 sounds, by touch
- Volume, dynamic (1–6), popcorn, start-up sound, and the exhaust sound on or off
- From which revs popcorn and the shift sound are heard, and the tone at low and high revs
- **A setup for Sport, Comfort and Eco**, applied when you switch the driving mode
- Works in the background: the app does not have to be open
- Reconnects by itself, and can release the module for the phone app
- English and Russian

| Driving modes | Tuning | Connection |
|---|---|---|
| ![Modes page](docs/media/modes.png) | ![Tuning page](docs/media/tuning.png) | ![Connection page](docs/media/connection.png) |

*Screenshots from the emulator.*

## Requirements

- A BMW with **iDrive 7 (MGU)** and [root SSH](https://github.com/cauliflowermossgrape/idrive7-8-ssh-root)
- The [MGU Store](https://github.com/robertnisipeanu/mgu-store), with its Renderer for touch
- A JSR / XHAUST module that works with the XHAUST phone app

iDrive 8 is not supported.

## What is tested

| | Status |
|---|---|
| Finding the module and connecting over the head unit's Bluetooth | ✅ on the car (G22, Broadcom BCM89359) |
| Sounds, volume, dynamic, popcorn, mute from the head unit | ✅ on the car: 38 commands in a row, with music playing |
| Installing from the Store, the screens | ✅ on the car (0.1.0 and 0.1.1) |
| Changing the sound with the driving mode | ✅ on the car |
| Search, reconnect, error handling | ✅ on a bench, against a simulated BMW Bluetooth service |
| Disconnecting without hanging Bluetooth | ✅ on the car: 4 of 4 with 0.1.5 |
| The car going to sleep and waking up | ❌ hung Bluetooth up to 0.1.4. 0.1.5 has the fix, a real sleep is not tried yet |
| Hours of driving next to calls, music and CarPlay | ❌ not yet |
| Start-up sound, revs for popcorn and shift sound, tone | ❌ not yet, taken from the phone app's code |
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

**Exhaust** changes what plays now, and keeps it for the driving mode you are in (its name is shown at the top right). **Modes** shows the
setups of all three:

| Mode | Sound | Volume | Dynamic | Popcorn |
|---|---|---:|---:|---|
| Sport | 3 (SLS) | 100 | 6 | on |
| Comfort | 8 (M4) | 60 | 2 | off |
| Eco | 8 (M4) | 35 | 1 | off |

These are the defaults. Change them there, or set up a sound on the first page and press **Save current sound**
under a mode. Adaptive counts as Comfort, Sport Plus and Sport Individual as Sport. The start-up
sound and turning the exhaust sound off count for all modes. Turn **Follow the driving mode** off to choose everything by hand.

**Dynamic** sets how loud the sound is at low revs: 1 is quiet at idle and grows with the revs, 6 is loud at all of them. XHAUST's manual
counts the same six steps the other way round, so its level 6 is 1 here.

**Tuning** holds what counts for all modes: the revs from which popcorn and the shift sound are heard, and the tone. Nothing of it is
sent until you change it, so what you set with the phone app is left alone.

**Connection → Release for the phone** disconnects the module so the phone app can use it. It stays released until you press **Connect**.
Sometimes the module cannot be released safely; the page then asks you to restart the head unit.

The app keeps to the first module it finds, so it never takes the one in a car next to you. After changing the module, press **Forget this module**.

### Other sound names

The names are those of the usual set of sounds. If others were loaded into your module with the maker's PC program, create `/var/opt/fufelx-exhaustd/config.json` on the head unit:

```json
{ "sounds": ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"] }
```

`"name": "XYZ"` sets how the module's Bluetooth name starts (default `JSR`), and `"address": "AA:BB:CC:DD:EE:FF"` picks one module
when there are several. Restart the head unit afterwards.

## Risks

- **The Bluetooth service is shared with your phone.** Earlier versions hung it several times, and the phone had no Bluetooth until
  the head unit was restarted. The causes are known and [worked around](docs/BMW-BLUETOOTH.md#what-goes-wrong). It can still happen.
- If it does: restart the head unit. If it keeps happening, remove **Exhaust** and **Exhaust service** in the Store and restart.
- Your car, your risk. Root access and third-party software can cause faults and affect the warranty.
- Loud exhaust sound may be illegal where you drive. Set the sound up while parked.

## Troubleshooting

| You see | Do |
|---|---|
| Service not running | Restart the head unit once after installing |
| Waiting: module not found | Start the engine, close the phone app, then press **Search now**. The module prefers a phone it knows: turn that phone's Bluetooth off for a moment. New module: **Forget this module** |
| No popcorn although it is on | It is heard only above the revs set under **Tuning** |
| Waiting: the car is searching for a device | Leave the car's Bluetooth menu |
| Bluetooth fault | Restart the head unit |
| The app does not open, or closes after a minute | Look at the head unit's date (`date` over SSH). Each app gets a certificate for 30 years. When the clock has jumped past its end, 2179 on one car, the head unit does not let the app in. Remove **Exhaust** in the Store and install it again: the new certificate counts from the wrong date and works with the right one too. The setups are kept, the service has them |
| The app disappears for about 8 seconds after a mode change | That is BMW's own driving-mode menu on top of it. The app comes back when the menu closes |
| Driving mode: not reported yet | Switch the mode once. If it stays, open an issue |

Log, over SSH on the head unit:

```sh
journalctl -u fufelx-exhaustd -b --no-pager
```

It contains the module's state changes and driving modes. The module's Bluetooth address is in `state.json`, not in the log.

## How it works

```
driving mode ──► Exhaust app ──JSON, unix socket──► fufelx-exhaustd ─────────► BMW Bluetooth ──BLE──► module
                 (screen)                           (root service)            (D-Bus to connect,
                                                                                    a terminal to write)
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
