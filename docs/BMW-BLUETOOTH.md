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
   false and a few seconds more. The devices disappear again a
   while after the search.
4. `Connect()` on the device's **`GATT` object**. `Device.Connect` refuses LE devices.
5. Wait until the characteristics have appeared on the bus and their number stays the same.
6. `GattCharacteristic.WriteValue(ay value, a{s(yv)} options)`, options empty.
7. `Disconnect()` on the `GATT` object.

```sh
A=unix:path=/var/run/dbus/connectivity_socket
busctl --address=$A call org.bluez.hci0 /org/bluez/hci0 org.bluez.bluez.Adapter \
  SetDiscoveryFilter 'a{s(yv)}' 1 Transport 3 s le
```

## What goes wrong

- **The list of characteristics can stop halfway, with the link still up.** `libwicome_gatt.so` waits for each answer
  on a semaphore without a timeout, so one lost answer stops the listing for good. Seen in 2 of 3 connections. Those
  two were made 1 and 1.5 seconds after the search was stopped, the good one after 2, which may or may not be the reason.
- **`Disconnect` then hangs all of `GeniviBTService`**, even minutes later. Calls, music and CarPlay lose Bluetooth until
  the head unit is restarted (hold the volume knob for about 30 seconds). Leave a stuck device alone; once it loses power, try again.
- The clock jumps by years while the head unit starts. Measure waits with `process.hrtime()`, not `Date.now()`.
- While a search runs, the service refuses to connect other devices, phones included
  (`Error, discovery is in progress`, from its code). Keep searches short, and do not search right after the start.
- The search filter is shared with the car's own "add a device". Put it back.

`native/fufelx-exhaustd/link.js` follows these rules; `dbus.js` next to it is a small D-Bus client in plain Node 8
and can be used for other devices.
