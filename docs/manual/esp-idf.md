# Flash the beacon with ESP-IDF

[Back to the user manual](README.md)

The ESP-IDF beacon was used for the 500-LED test. It targets a
WS2812-compatible RGB strand. The project requires ESP-IDF 5.1 or newer
within the 5.x series; ESP-IDF 6.x is not currently supported.

## Build and flash

1. Install and set up [ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/get-started/)
   and open a terminal with its environment enabled.
2. Download or clone the [Mapper3D repository](https://github.com/yorenschriever/Mapper3d).
3. From the repository root, run:

   ```sh
   cd firmware/esp-idf
   idf.py set-target esp32
   idf.py menuconfig
   ```

4. In **Mapper3D beacon**, set the number of LEDs, data GPIO and brightness
   for your project. Defaults are 100 LEDs, GPIO 18 and brightness 128.
   Count all LEDs in the strand, including any that may be hidden. Choose
   a safe GPIO for your particular board.
5. Save and exit, then build, flash and open the serial monitor:

   ```sh
   idf.py build flash monitor
   ```

   The build downloads Espressif's `led_strip` component. If needed, select
   your board's serial port with the `-p` option; follow your board's
   instructions if it needs bootloader mode. Exit the monitor with
   `Ctrl+]`.

The normal beacon output is configured for GRB LEDs. The color-order
setting in the menu affects the startup flash sequence; it does not change
the normal beacon's output order. For other color orders, use the
[Arduino firmware](arduino.md) or adapt and verify the ESP-IDF firmware.

## Check the beacon

With the LED supply connected safely, the default startup sequence flashes
red, green and blue, followed by continuously changing colors. If the
startup colors are in a different order, check the wiring and color order.
The menu's color-order setting can change the startup sequence after
reflashing, but cannot correct the normal beacon output; see the limitation
above. The serial monitor reports the configured count and any errors.

If preparing and transmitting a frame exceeds the symbol period, the
firmware logs an error and stops. Long strands, memory use, timing and signal
integrity need hardware testing; the original ESP32 RMT backend has no DMA
and can be sensitive to interrupt latency.

Return to [capturing your project](README.md#2-capture-the-project). After
mapping, see the [export guide](README.md#4-export-your-coordinates), including
xLights export. Flash your usual controller firmware again if needed.
