# WLED UDP beacon

This script sends the Mapper3D beacon directly to WLED using UDP realtime
DRGB. Use a **wired Ethernet connection** for the sender and controllers where
possible: Wi-Fi timing and packet loss are likely to make scanning unreliable.
This has not been verified on WLED hardware.

## Interactive discovery

Install Python 3, install the dependency and run the beacon:

```sh
python3 -m pip install -r firmware/python/requirements.txt
python3 firmware/python/wled_beacon.py
```

The script finds mDNS services and checks their WLED JSON API. Enter `add 1 2`
to select discovered devices, `remove 1` to remove one from the selection, and
`move 2 1` to change the selected order. `refresh` repeats discovery; existing
selections are retained. Enter `start` to begin sending or `quit` to exit.
Discovery can miss devices when multicast is blocked, across subnets, or when
mDNS is disabled. Use direct or config mode in that case.

## Check color configuration

At startup, all selected LEDs flash **red, green, then blue** before the beacon starts. 
Check that every controller displays these colors in that order. If the colors are wrong, stop
with Ctrl-C, correct the LED color order in WLED's LED settings, and restart
to check again before scanning.

## Start immediately

Direct and config modes use only Python's standard library and start sending
without an interactive prompt. Give the controller's configured LED count and,
if different from the default, its WLED UDP sync port:

```sh
python3 firmware/python/wled_beacon.py --ip 192.168.1.50 --length 150
python3 firmware/python/wled_beacon.py --ip 192.168.1.50 --length 150 --port 21324
python3 firmware/python/wled_beacon.py --config devices.json
```

Example `devices.json`:

```json
{
  "devices": [
    { "ip": "192.168.1.50", "length": 150 },
    { "ip": "192.168.1.51", "length": 100, "port": 21324 }
  ]
}
```

The order defines consecutive, zero-based LED indices across controllers; the
common encoded count is the sum of their lengths. Arrange the devices in the
desired physical string order. Each controller must have 1–490 LEDs (the DRGB
packet limit), and the combined count must not exceed 10,000.

WLED must allow UDP realtime input; its configured UDP port defaults to 21324.
The sender does not change WLED settings. Existing brightness, gamma and realtime
settings can affect the result.

Stop with Ctrl-C; the two-second realtime
timeout lets WLED return to normal operation. Frames are sent every 60 ms; if
the sender cannot finish within that period it reports an error and stops.
Network delivery and simultaneous display across controllers are not guaranteed.

Run the focused tests from the repository root:

```sh
python3 -m unittest discover -s firmware/python -p 'test_*.py'
```
