import contextlib
import io
import json
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import unittest
from unittest.mock import call, patch

import wled_beacon as beacon


class BeaconTests(unittest.TestCase):
    def test_packets_match_firmware_encoder(self):
        if not shutil.which("cc"):
            self.skipTest("C compiler is unavailable")
        root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "encode"
            subprocess.run(
                ["cc", "-std=c11", "-Wall", "-Wextra", "-Werror",
                 "-I", str(root / "firmware/esp-idf/main"), str(root / "test/encode.c"),
                 str(root / "firmware/esp-idf/main/protocol.c"), "-o", str(executable)],
                check=True,
            )
            for index, count in ((0, 1), (19, 20), (1999, 2000), (9999, 10000)):
                expected = subprocess.check_output(
                    [str(executable), str(index), str(count)], text=True
                )
                words = beacon.encode(index, 10, beacon.OFFSETS[:10]) + \
                    beacon.encode(count, 4, beacon.OFFSETS[10:])
                actual = [words[position // 2] // 5 if position % 2 == 0
                          else words[position // 2] % 5 for position in range(28)]
                self.assertEqual(actual, [int(color) for color in expected.split()])
            devices = [beacon.Device("127.0.0.1", 2), beacon.Device("127.0.0.2", 3)]
            packets = beacon.make_packets(devices)
            for index in range(5):
                expected = subprocess.check_output([str(executable), str(index), "5"], text=True)
                expected_colors = [beacon.COLORS[int(color)] for color in expected.split()]
                device_index, local_index = (0, index) if index < 2 else (1, index - 2)
                for position, expected_color in enumerate(expected_colors):
                    packet = packets[device_index][position]
                    self.assertEqual(packet[:2], bytes((2, 2)))
                    self.assertEqual(tuple(packet[2 + local_index * 3:5 + local_index * 3]),
                                     expected_color)

    def test_protocol_limit_and_config_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "devices.json"
            path.write_text(json.dumps({"devices": [
                {"ip": "192.0.2.1", "length": 490},
                {"ip": "192.0.2.2", "length": 1, "port": 1234},
            ]}), encoding="utf-8")
            devices = beacon.load_config(path)
            self.assertEqual(devices[1].port, 1234)
            self.assertEqual(len(beacon.make_packets(devices)[0][0]), 1472)
            for invalid in (
                {"devices": []},
                {"devices": [{"ip": "192.0.2.1", "length": 491}]},
                {"devices": [{"ip": "192.0.2.1", "length": True}]},
                {"devices": [{"ip": "192.0.2.1", "length": 1, "port": 0}]},
                {"devices": [{"ip": "192.0.2.1", "length": 1}] * 2},
                {"devices": [{"ip": "not-an-ip", "length": 1}]},
                {"devices": [{"ip": "192.0.2.1"}]},
            ):
                with self.subTest(invalid=invalid):
                    path.write_text(json.dumps(invalid), encoding="utf-8")
                    with self.assertRaises(ValueError):
                        beacon.load_config(path)
            too_many = [beacon.Device(f"192.0.2.{i}", 490) for i in range(1, 22)]
            with self.assertRaisesRegex(ValueError, "Total"):
                beacon.validate_devices(too_many)

    def test_interactive_selection_order_and_confirmation(self):
        discovered = [beacon.Device("192.0.2.1", 1, name="First"),
                      beacon.Device("192.0.2.2", 2, name="Second")]
        commands = ["start", "add 1 2", "move 2 1", "remove 2", "add 1", "start"]
        with patch.object(beacon, "discover_devices", return_value=discovered), \
             patch("builtins.input", side_effect=commands), contextlib.redirect_stdout(io.StringIO()) as output:
            selected = beacon.interactive()
        self.assertEqual(selected, [discovered[1], discovered[0]])
        self.assertIn("Select at least one device", output.getvalue())

    def test_direct_and_config_modes_do_not_discover(self):
        with patch.object(beacon, "interactive", side_effect=AssertionError("unexpected prompt")), \
             patch.object(beacon, "stream") as stream:
            self.assertEqual(beacon.main(["--ip", "192.0.2.1", "--length", "3"]), 0)
            stream.assert_called_once_with([beacon.Device("192.0.2.1", 3)])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "devices.json"
            path.write_text('{"devices":[{"ip":"192.0.2.2","length":2}]}', encoding="utf-8")
            with patch.object(beacon, "interactive", side_effect=AssertionError("unexpected prompt")), \
                 patch.object(beacon, "stream") as stream:
                self.assertEqual(beacon.main(["--config", str(path)]), 0)
                stream.assert_called_once_with([beacon.Device("192.0.2.2", 2)])

    def test_actual_udp_datagram_and_deadline(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as receiver:
            receiver.bind(("127.0.0.1", 0))
            receiver.settimeout(1)
            device = beacon.Device("127.0.0.1", 1, receiver.getsockname()[1])
            with patch.object(beacon.time, "monotonic", side_effect=[100, 100.001]), \
                 patch.object(beacon.time, "sleep", side_effect=[None] * 5 + [KeyboardInterrupt]) as sleep, \
                 contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(KeyboardInterrupt):
                    beacon.stream([device])
            self.assertEqual(sleep.call_args_list[:5], [call(0.350)] * 5)
            for color in ((0, 0, 0), *beacon.COLORS[:3], (0, 0, 0)):
                packet, _ = receiver.recvfrom(1024)
                self.assertEqual(packet, bytes((2, 2, *color)))
            packet, _ = receiver.recvfrom(1024)
            self.assertEqual(packet, beacon.make_packets([device])[0][0])
        with patch.object(beacon.time, "monotonic", side_effect=[100, 100.061]), \
             patch.object(beacon.time, "sleep"), \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError, "60 ms"):
                beacon.stream([device])

    def test_startup_flashes_all_leds_on_all_devices(self):
        devices = [beacon.Device("192.0.2.1", 2), beacon.Device("192.0.2.2", 3)]
        with patch.object(beacon.socket, "socket") as socket_factory, \
             patch.object(beacon.time, "monotonic", side_effect=[100, 100.001]), \
             patch.object(beacon.time, "sleep", side_effect=[None] * 5 + [KeyboardInterrupt]), \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(KeyboardInterrupt):
                beacon.stream(devices)
        udp = socket_factory.return_value.__enter__.return_value
        expected = [call(bytes((2, 2)) + bytes(color) * device.length, (device.ip, device.port))
                    for color in ((0, 0, 0), *beacon.COLORS[:3], (0, 0, 0))
                    for device in devices]
        self.assertEqual(udp.sendto.call_args_list[:10], expected)

    def test_probe_uses_info_and_exposes_oversized_devices(self):
        info = {"ver": "0.15", "name": "WLED", "leds": {"count": 500}, "udpport": 1234}
        with patch.object(beacon, "urlopen", return_value=io.BytesIO(json.dumps(info).encode())):
            device = beacon.probe_device("192.0.2.1", 80)
        self.assertEqual(device, beacon.Device("192.0.2.1", 500, 1234, "WLED"))
        with self.assertRaisesRegex(ValueError, "490"):
            beacon.validate_devices([device])
        with patch.object(beacon, "urlopen", return_value=io.BytesIO(b'{"name":"not WLED"}')):
            self.assertIsNone(beacon.probe_device("192.0.2.1", 80))


if __name__ == "__main__":
    unittest.main()
