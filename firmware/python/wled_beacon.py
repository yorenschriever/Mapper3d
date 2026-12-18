#!/usr/bin/env python3
"""Send Mapper3D beacon frames to WLED's UDP realtime interface."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import ipaddress
import json
from pathlib import Path
import socket
import sys
import threading
import time
from urllib.error import URLError
from urllib.request import urlopen


DEFAULT_PORT = 21324
MAX_DEVICE_LEDS = 490
MAX_TOTAL_LEDS = 10000
PERIOD = 0.060
FLASH_DURATION = 0.350
OFFSETS = (17, 3, 11, 20, 6, 14, 1, 9, 22, 12, 5, 18, 8, 15)
COLORS = ((255, 0, 0), (0, 255, 0), (0, 0, 255),
          (255, 255, 0), (255, 0, 255))


@dataclass(frozen=True)
class Device:
    ip: str
    length: int
    port: int = DEFAULT_PORT
    name: str = ""


def validate_devices(devices):
    if not devices:
        raise ValueError("Select at least one device")
    seen = set()
    for device in devices:
        try:
            ip = str(ipaddress.IPv4Address(device.ip))
        except ipaddress.AddressValueError as exc:
            raise ValueError(f"Invalid IPv4 address: {device.ip!r}") from exc
        if ip in seen:
            raise ValueError(f"Duplicate device: {ip}")
        seen.add(ip)
        if type(device.length) is not int or not 1 <= device.length <= MAX_DEVICE_LEDS:
            raise ValueError(f"{ip}: length must be between 1 and {MAX_DEVICE_LEDS} for DRGB")
        if type(device.port) is not int or not 1 <= device.port <= 65535:
            raise ValueError(f"{ip}: UDP port must be between 1 and 65535")
    if sum(device.length for device in devices) > MAX_TOTAL_LEDS:
        raise ValueError(f"Total LED count must not exceed {MAX_TOTAL_LEDS}")


def load_config(path):
    with open(path, encoding="utf-8") as file:
        config = json.load(file)
    if not isinstance(config, dict) or not isinstance(config.get("devices"), list):
        raise ValueError("Config must contain a 'devices' array")
    devices = []
    for entry in config["devices"]:
        if not isinstance(entry, dict) or "ip" not in entry or "length" not in entry:
            raise ValueError("Each device must contain 'ip' and 'length'")
        if not isinstance(entry["ip"], str):
            raise ValueError("Device IP must be a string")
        devices.append(Device(entry["ip"], entry["length"], entry.get("port", DEFAULT_PORT)))
    validate_devices(devices)
    return devices


def encode(value, length, offset):
    digits = (value % 23, value // 23 % 23, value // 529 % 23)
    return tuple((digits[0] + digits[1] * (j + 1) + digits[2] * (j + 1) ** 2 + offset[j]) % 23
                 for j in range(length))


def make_packets(devices):
    """Precompute the 28 DRGB packets for each controller."""
    validate_devices(devices)
    count = sum(device.length for device in devices)
    count_words = encode(count, 4, OFFSETS[10:])
    packets = []
    index = 0
    for device in devices:
        frames = [bytearray((2, 2)) for _ in range(28)]
        for led in range(index, index + device.length):
            words = encode(led, 10, OFFSETS[:10]) + count_words
            for position in range(28):
                word = words[position // 2]
                color = word // 5 if position % 2 == 0 else word % 5
                frames[position].extend(COLORS[color])
        packets.append(tuple(bytes(frame) for frame in frames))
        index += device.length
    return packets


def stream(devices):
    packets = make_packets(devices)
    print(f"Streaming {sum(device.length for device in devices)} LEDs across "
          f"{len(devices)} device(s). Press Ctrl-C to stop.", flush=True)
    print("Check the startup flashes: dark, red, green, blue, then dark.", flush=True)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        for color in ((0, 0, 0), *COLORS[:3], (0, 0, 0)):
            for device in devices:
                packet = bytes((2, 2)) + bytes(color) * device.length
                udp.sendto(packet, (device.ip, device.port))
            time.sleep(FLASH_DURATION)
        deadline = time.monotonic()
        position = 0
        while True:
            deadline += PERIOD
            for device, frames in zip(devices, packets):
                udp.sendto(frames[position], (device.ip, device.port))
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise RuntimeError("Sending a frame exceeded the 60 ms deadline; streaming stopped")
            time.sleep(remaining)
            position = (position + 1) % 28


def probe_device(ip, http_port):
    try:
        with urlopen(f"http://{ip}:{http_port}/json/info", timeout=1) as response:
            info = json.load(response)
        if not isinstance(info, dict) or not isinstance(info.get("leds"), dict):
            return None
        if not isinstance(info.get("ver"), str) or not isinstance(info.get("name"), str):
            return None
        length = info["leds"].get("count")
        port = info.get("udpport", DEFAULT_PORT)
        if type(length) is not int or length < 1 or type(port) is not int or not 1 <= port <= 65535:
            return None
        return Device(ip, length, port, info["name"])
    except (OSError, URLError, ValueError, UnicodeError):
        return None


def discover_devices():
    try:
        from zeroconf import ServiceBrowser, Zeroconf
    except ImportError as exc:
        raise RuntimeError(
            "Discovery requires zeroconf. Install it with: "
            "python3 -m pip install -r firmware/python/requirements.txt"
        ) from exc

    services = set()
    lock = threading.Lock()

    class Listener:
        def add_service(self, zeroconf, service_type, name):
            with lock:
                services.add((service_type, name))

        def update_service(self, zeroconf, service_type, name):
            self.add_service(zeroconf, service_type, name)

        def remove_service(self, zeroconf, service_type, name):
            pass

    print("Discovering WLED devices (about 3 seconds)...", flush=True)
    zeroconf = Zeroconf()
    browsers = []
    try:
        listener = Listener()
        for service_type in ("_wled._tcp.local.", "_http._tcp.local."):
            browsers.append(ServiceBrowser(zeroconf, service_type, listener))
        time.sleep(3)
        with lock:
            names = list(services)
        addresses = set()
        for service_type, name in names:
            info = zeroconf.get_service_info(service_type, name, timeout=500)
            if info:
                for address in info.parsed_addresses():
                    try:
                        ip = str(ipaddress.IPv4Address(address))
                    except ipaddress.AddressValueError:
                        continue
                    addresses.add((ip, info.port))
    finally:
        for browser in browsers:
            browser.cancel()
        zeroconf.close()

    with ThreadPoolExecutor(max_workers=16) as executor:
        results = executor.map(lambda address: probe_device(*address), sorted(addresses))
        devices = {}
        for device in results:
            if device is not None:
                devices[device.ip] = device
    return sorted(devices.values(), key=lambda device: (device.name.casefold(), device.ip))


def print_devices(discovered, selected):
    print("\nDiscovered devices:")
    if not discovered:
        print("  None found. Use 'refresh' to try again, or quit and supply an IP/config.")
    for number, device in enumerate(discovered, 1):
        marker = " [selected]" if any(item.ip == device.ip for item in selected) else ""
        if device.length > MAX_DEVICE_LEDS:
            marker += " [exceeds DRGB limit]"
        print(f"  {number}. {device.name} ({device.ip}, {device.length} LEDs, "
              f"UDP {device.port}){marker}")
    print("Selected order:")
    if not selected:
        print("  (empty)")
    for number, device in enumerate(selected, 1):
        print(f"  {number}. {device.name} ({device.ip}, {device.length} LEDs)")
    print("Commands: add <discovered numbers>, remove <selected number>, "
          "move <selected number> <new position>, refresh, start, quit")


def interactive():
    discovered = discover_devices()
    selected = []
    while True:
        print_devices(discovered, selected)
        parts = input("> ").strip().lower().split()
        if not parts:
            continue
        command, args = parts[0], parts[1:]
        try:
            if command in ("quit", "q") and not args:
                return None
            if command == "refresh" and not args:
                discovered = discover_devices()
            elif command == "start" and not args:
                validate_devices(selected)
                return selected
            elif command == "add" and args:
                indices = [int(arg) for arg in args]
                if any(index < 1 or index > len(discovered) for index in indices):
                    raise ValueError("Discovered device number out of range")
                additions = [discovered[index - 1] for index in indices]
                validate_devices(selected + additions)
                selected.extend(additions)
            elif command == "remove" and len(args) == 1:
                index = int(args[0])
                if not 1 <= index <= len(selected):
                    raise ValueError("Selected device number out of range")
                selected.pop(index - 1)
            elif command == "move" and len(args) == 2:
                source, target = map(int, args)
                if not 1 <= source <= len(selected) or not 1 <= target <= len(selected):
                    raise ValueError("Selected device number out of range")
                selected.insert(target - 1, selected.pop(source - 1))
            else:
                raise ValueError("Invalid command")
        except ValueError as exc:
            print(f"Error: {exc}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--ip", help="WLED IPv4 address (requires --length)")
    group.add_argument("--config", type=Path, help="JSON file containing ordered devices")
    parser.add_argument("--length", type=int, help="Number of LEDs for --ip")
    parser.add_argument("--port", type=int, help="WLED UDP port for --ip (default: 21324)")
    args = parser.parse_args(argv)
    if args.ip and args.length is None:
        parser.error("--ip requires --length")
    if not args.ip and (args.length is not None or args.port is not None):
        parser.error("--length and --port require --ip")

    try:
        if args.ip:
            devices = [Device(args.ip, args.length, args.port if args.port is not None else DEFAULT_PORT)]
        elif args.config:
            devices = load_config(args.config)
        else:
            devices = interactive()
        if devices is not None:
            stream(devices)
    except KeyboardInterrupt:
        print("\nStopped.")
    except EOFError:
        print("\nNo input; stopped.", file=sys.stderr)
        return 1
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
