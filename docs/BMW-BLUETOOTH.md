# Bluetooth LE from an iDrive 7 head unit

How to reach a BLE device from Linux on a rooted BMW MGU, over its built-in Bluetooth. Found on one car:
a G22, iDrive 7, kernel `4.14.198-apl`, Broadcom **BCM89359**. Units with the NXP chip may differ.

There is no BlueZ, no `hci0` in `/sys/class/bluetooth` and no `bluetoothctl`, which looks like a dead end. It is not:

```
wicome            owns the chip on /dev/ttyS1 (Bluetooth stack)
GeniviBTService   BlueZ-like D-Bus interface on top of it
/var/run/dbus/connectivity_socket    its bus, separate from the system bus
```

The bus lets in root and the group `con_2101` (`/etc/dbus-1/connectivity.conf`). Apps run as other users, so they
need a root service in between.

## Names

The services are CommonAPI's, so each object has a bus name of its own, and the interfaces are not BlueZ's:

| Object | Bus name | Interface |
|---|---|---|
| `/org/bluez/hci0` | `org.bluez.hci0` | `org.bluez.bluez.Adapter` |
| `…/dev_LE_AA_BB_…` | `org.bluez.bluez.Device.v3_0_org.bluez.hci0.dev_LE_AA_BB_…` | `org.bluez.bluez.Device.v3_0` |
| `…/dev_LE_…/GATT` | `org.bluez.bluez.Service.v3_0_org.bluez.hci0.dev_LE_….GATT` | `org.bluez.bluez.Service.v3_0` |
| `…/svc_FFF0_13/char_FFF2_18` | `org.bluez.bluez.GattCharacteristic.v1_0_org.bluez.hci0.dev_LE_….svc_FFF0_13.char_FFF2_18` | `org.bluez.bluez.GattCharacteristic.v1_0` |

Properties are methods (`getPoweredAttribute`), and most calls return an `int32` error, 0 for success.

## Search, connect, write

1. `Adapter.SetDiscoveryFilter(a{s(yv)})` with `{"Transport": (3, "le")}`. **After a restart the search
   finds no LE devices without it.** The byte is the value's type in the CommonAPI variant, counted from the
   end; a string is 3.
2. `Adapter.StartDiscovery()`. LE devices appear on the bus as `dev_LE_…`; `getAliasAttribute` gives the name.
3. `Adapter.StopDiscovery()`, then the filter back with an empty dictionary. Wait until `getDiscoveringAttribute` is
   false. The devices disappear again a
   while after the search.
4. `Connect()` on the device's **`GATT` object**. `Device.Connect` refuses LE devices.
5. Wait until the characteristics have appeared on the bus and their number stays the same.
6. Write [through the terminal](#writing). `GattCharacteristic.WriteValue(ay, a{s(yv)})` works too, until it hangs everything.
7. `Disconnect()` on the `GATT` object, **only if the list was complete**.

```sh
A=unix:path=/var/run/dbus/connectivity_socket
busctl --address=$A call org.bluez.hci0 /org/bluez/hci0 org.bluez.bluez.Adapter \
  SetDiscoveryFilter 'a{s(yv)}' 1 Transport 3 s le
```

## Writing

For each connected LE device the stack has a pseudo-terminal, `/tmp/spp/GATT_AA_BB_CC_DD_EE_FF`, a link to `/dev/pts/N`.
`GeniviBTService` talks to the stack through it, and root can write to it as well. A "write without response", numbers big-endian:

```
00 | seq | 01 0B | length of the rest (2) | handle (2) | offset (2) | data length (2) | data
00   F0    01 0B   00 0C                    00 13        00 00        00 06             FA A6 02 05 01 08
```

- `handle` is the characteristic's value handle: the number at the end of its object name plus one (`char_FFF2_18` → 19).
- `seq` must not be the one `GeniviBTService` waits for. It counts up from 0 with each request and ignores other answers, so use a high one.
- Leave the answers alone: do not read from the terminal. Write only once the list of characteristics is complete or has long stopped.

## What goes wrong

`libwicome_gatt.so` takes one `read()` of the terminal for one message and waits for each answer on a semaphore without a timeout.
When an answer arrives together with something the device sent by itself, it is lost and the wait never ends. (Read from the
disassembly; it fits everything seen on the car.) A device that talks a lot, like this module, makes it likely:

- **`WriteValue` can hang all of `GeniviBTService`**, because it holds a lock meanwhile. Calls, music and CarPlay lose Bluetooth until
  the head unit is restarted (hold the volume knob for about 30 seconds).
- **The list of characteristics often stops halfway** after `Connect`, in 3 of 5 connections. The link is up and usable all the same.
- **`Disconnect` then hangs the service too**, even minutes later. Leave such a link alone.
- While a search runs, the service refuses to connect other devices, phones included (`Error, discovery is in progress`, from its
  code). Keep searches short, and do not search right after the start.
- The search filter is shared with the car's own "add a device". Put it back.
- The clock jumps by years while the head unit starts. Measure waits with `process.hrtime()`, not `Date.now()`.

`native/fufelx-exhaustd` follows these rules. `link.js` has the connection, `tty.js` the write, and `dbus.js` is a small D-Bus client in
plain Node 8. They can be used for other devices.
