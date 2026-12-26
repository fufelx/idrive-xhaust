# JSR / XHAUST Bluetooth LE protocol

Read from the official Android app and the [manual](https://www.teamxhaust.com/wp-content/uploads/2025/11/APP_EN.pdf), and tried on one module. The module is an active-sound
generator: it plays engine sounds through a speaker, there is no flap to open or close.

## GATT

The module advertises as `JSR-` and a code of its own, such as `JSR-ED29`. One client at a time: while the phone app is connected, nobody else gets in.

| UUID | Properties | Use |
|---|---|---|
| service `0000fff0-0000-1000-8000-00805f9b34fb` | | |
| `0000fff1-…` | read, notify | module → app |
| `0000fff2-…` | write without response | app → module: **every command goes here** |
| `0000fff3-…` | write | not used by the app |

No pairing and no bonding. The app first sends the user's account id and password (commands 22 and 23).
The module took commands without them.

## Packet

```
FA A6 | LEN | CMD | payload… | SUM
```

- `LEN` = 1 + number of payload bytes
- `SUM` = (LEN + CMD + all payload bytes) mod 256

Mute on: `FA A6 02 05 01 08`.

Notifications have the same format but arrive in pieces of one or two bytes: collect them and look for `FA A6`.

## Commands

| CMD | Name | Payload | On the car |
|---:|---|---|---|
| 3 | volume | 1 byte: `0`, or `round(0.45 · v) + 55` for v = 1–100 | works |
| 5 | mute | `1` mute, `0` unmute | works, also from the head unit |
| 4 | boost, the phone app's **Dynamic** | `6 · step`, step 0–5. Step 0 is quiet at low revs and is the manual's level 6, step 5 is loud at all revs and is level 1 | works from the head unit |
| 13 | tone at low and at high revs | 2 bytes, 0–100 each. The app starts with 0, 100 | not tried |
| 14 | start-up sound | `1` on, `0` off | not tried |
| 16 | popcorn (pops and bangs) | `1` on, `0` off | works |
| 17 | revs from which popcorn and the shift sound are heard | two 16-bit little-endian rpm values. The app starts with 1500, 3500 | not tried |
| 18 | select sound | `1`–`8` | works |

From the app's code, not tried here:

| CMD | Name | Payload |
|---:|---|---|
| 0 | init | none |
| 1 / 2 | diagnostics request / reply | none / ? |
| 6 | next sound | none |
| 10 | dynamic | `1`–`4`; the app has the command but never sends it. The module takes it, the effect is unclear |
| 11 / 12 | sound list request / reply | `3` / one packet per sound, its name as ASCII |
| 15 | rpm range, sent by the module about once a second | two 16-bit little-endian values |
| 19, 20, 21 | sound set, module started, mute state (from the module) | |
| 22, 23 | account id, password | ASCII |
| 24, 25, 26 | vehicle select and its replies | |
| 27 / 28 | firmware version request / reply | none / ASCII |

An observed packet: `FA A6 05 0F EE 02 88 13 9F` is command 15 with 750 and 5000 rpm.

## The usual sounds

1 G63 · 2 R35 · 3 SLS · 4 M5 · 5 GT500 · 6 RS3 · 7 RAPTOR · 8 M4

They are stored in the module. The app has no command to upload others; the manual says a PC program can, out of 33.

## Trying it from a computer

`tools/pc/xhaust_test.py` is an interactive client for macOS and Linux:

```sh
pip install bleak
python3 tools/pc/xhaust_test.py --name JSR
> mute on
> sound 3
> raw FA A6 02 05 00 07
```
