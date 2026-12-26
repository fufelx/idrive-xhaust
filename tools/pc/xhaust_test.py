#!/usr/bin/env python3
"""
JSR / XHAUST BLE test client.

Connects to the active-sound exhaust module over BLE and lets you send
commands interactively, so you can confirm the reverse-engineered protocol


Works on macOS, Linux and Raspberry Pi.

Install deps:   pip install bleak
Run:            python3 xhaust_test.py               # scan + pick device
                python3 xhaust_test.py --address AA:BB:CC:DD:EE:FF
                python3 xhaust_test.py --name JSR  # connect to first match

Once connected, type commands at the prompt (see `help`).
"""
import argparse
import asyncio
import sys

from bleak import BleakClient, BleakScanner

SERVICE_UUID     = "0000fff0-0000-1000-8000-00805f9b34fb"
WRITE_CHAR_UUID  = "0000fff2-0000-1000-8000-00805f9b34fb"  # commands -> module (write w/o response)
NOTIFY_CHAR_UUID = "0000fff1-0000-1000-8000-00805f9b34fb"  # module -> us (notify)

SOH = [0xFA, 0xA6]

# --- command codes (see PROTOCOL.md) ---
CMD_INIT                  = 0
CMD_DIAG_REQ              = 1
CMD_SET_VOLUME            = 3
CMD_SET_BOOST             = 4
CMD_SET_MUTE              = 5
CMD_NEXT_SOUND_REQ        = 6
CMD_DYNAMIC_REQ           = 10
CMD_QUERY_SOUND_FILE_LIST = 11
CMD_SET_RPM_RANGE         = 13
CMD_POPCORN_SOUND         = 16
CMD_SET_SOUND_REQ         = 18
CMD_LOGIN_ID              = 22
CMD_LOGIN_PWD             = 23
CMD_FW_VERSION_REQ        = 27


def build(cmd, payload=()):
    """Build a protocol packet: FA A6 LEN CMD <payload...> CHK."""
    payload = list(payload)
    body = [1 + len(payload), cmd] + payload   # LEN, CMD, payload...
    chk = sum(body) & 0xFF
    return bytes(SOH + body + [chk])


def vol_byte(v):
    """Slider value 0..100 -> module volume byte."""
    v = max(0, min(100, int(v)))
    return 0 if v == 0 else round(0.45 * v) + 55


# --- high-level command builders ---
def pkt_init():            return build(CMD_INIT)
def pkt_fw():              return build(CMD_FW_VERSION_REQ)
def pkt_mute(on):          return build(CMD_SET_MUTE, [1 if on else 0])
def pkt_volume(v):         return build(CMD_SET_VOLUME, [vol_byte(v)])
def pkt_sound(n):          return build(CMD_SET_SOUND_REQ, [int(n) & 0xFF])
def pkt_next_sound():      return build(CMD_NEXT_SOUND_REQ)
def pkt_popcorn(on):       return build(CMD_POPCORN_SOUND, [1 if on else 0])
def pkt_dynamic(step):     return build(CMD_SET_BOOST, [6 * (max(1, min(6, int(step))) - 1)])
def pkt_boost(step):       return build(CMD_SET_BOOST, [(6 * int(step)) & 0xFF])
def pkt_query_sounds():    return build(CMD_QUERY_SOUND_FILE_LIST, [3])
def pkt_login_id(s):       return build(CMD_LOGIN_ID, list(s.encode("ascii")))
def pkt_login_pwd(s):      return build(CMD_LOGIN_PWD, list(s.encode("ascii")))


HELP = """
commands:
  init                 ping module (FA A6 01 00 01)
  fw                   firmware version request
  mute on|off          mute / unmute
  vol <0-100>          set volume
  sound <n>            select sound preset n
  next                 next sound
  popcorn on|off       pops & bangs
  dynamic <1-6>        1 quiet at low revs, 6 loud (the phone app's Dynamic)
  query                ask module for its stored sound list
  login <id> <pwd>     send LOGIN_ID + LOGIN_PWD (only if module requires it)
  raw <hex...>         send raw bytes, e.g.  raw FA A6 02 05 01 08
  map                  send sound 1..8 one by one (3s apart) to map them by ear
  help                 this text
  quit                 disconnect and exit
"""


def notify_handler(_char, data: bytearray):
    print(f"\n<-- module: {data.hex(' ')}")
    print("> ", end="", flush=True)


async def pick_device(name_filter=None):
    print("scanning 6s ...")
    devices = await BleakScanner.discover(timeout=6.0)
    cands = []
    for d in devices:
        label = (d.name or "").strip()
        if name_filter and name_filter.lower() not in label.lower():
            continue
        cands.append(d)
    if not cands:
        print("no devices found" + (f" matching '{name_filter}'" if name_filter else ""))
        print("tip: close the phone XHAUST app first (module allows one connection).")
        return None
    if len(cands) == 1 and name_filter:
        return cands[0].address
    print("\nfound:")
    for i, d in enumerate(cands):
        print(f"  [{i}] {d.name or '(no name)':20} {d.address}")
    sel = input("pick index: ").strip()
    try:
        return cands[int(sel)].address
    except Exception:
        return None


async def send(client, pkt):
    print(f"--> {pkt.hex(' ')}")
    # write WITHOUT response to FFF2
    await client.write_gatt_char(WRITE_CHAR_UUID, pkt, response=False)


async def run_repl(client):
    # subscribe to replies (best effort)
    try:
        await client.start_notify(NOTIFY_CHAR_UUID, notify_handler)
    except Exception as e:
        print(f"(notify subscribe failed, continuing: {e})")

    print(HELP)
    loop = asyncio.get_event_loop()
    while True:
        line = (await loop.run_in_executor(None, lambda: input("> "))).strip()
        if not line:
            continue
        parts = line.split()
        c = parts[0].lower()
        try:
            if c in ("quit", "exit", "q"):
                break
            elif c == "help":
                print(HELP)
            elif c == "init":
                await send(client, pkt_init())
            elif c == "fw":
                await send(client, pkt_fw())
            elif c == "mute":
                await send(client, pkt_mute(parts[1].lower() == "on"))
            elif c == "vol":
                await send(client, pkt_volume(parts[1]))
            elif c == "sound":
                await send(client, pkt_sound(parts[1]))
            elif c == "next":
                await send(client, pkt_next_sound())
            elif c == "popcorn":
                await send(client, pkt_popcorn(parts[1].lower() == "on"))
            elif c == "dynamic":
                await send(client, pkt_dynamic(parts[1]))
            elif c == "boost":
                await send(client, pkt_boost(parts[1]))
            elif c == "query":
                await send(client, pkt_query_sounds())
            elif c == "login":
                await send(client, pkt_login_id(parts[1]))
                await asyncio.sleep(0.3)
                await send(client, pkt_login_pwd(parts[2]))
            elif c == "raw":
                data = bytes(int(x, 16) for x in parts[1:])
                await send(client, data)
            elif c == "map":
                for n in range(1, 9):
                    print(f"--- sound #{n} ---")
                    await send(client, pkt_sound(n))
                    await asyncio.sleep(3)
            else:
                print("unknown command; type 'help'")
        except IndexError:
            print("missing argument; type 'help'")
        except Exception as e:
            print(f"error: {e}")

    try:
        await client.stop_notify(NOTIFY_CHAR_UUID)
    except Exception:
        pass


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--address", help="BLE address / UUID of the module")
    ap.add_argument("--name", help="connect to first device whose name contains this")
    args = ap.parse_args()

    address = args.address
    if not address:
        address = await pick_device(args.name)
    if not address:
        sys.exit(1)

    print(f"connecting to {address} ...")
    async with BleakClient(address) as client:
        print("connected.")
        # show services (handy to confirm FFF0/FFF1 exist)
        for s in client.services:
            if s.uuid.lower().startswith("0000fff0"):
                print(f"service {s.uuid}")
                for ch in s.characteristics:
                    print(f"  char {ch.uuid}  props={','.join(ch.properties)}")
        await run_repl(client)
    print("disconnected.")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
