# Flash the beacon with Arduino

[Back to the user manual](README.md)

This guide covers Arduino IDE and PlatformIO. The Arduino firmware is an
alternative to [ESP-IDF](esp-idf.md); it was not the firmware used for the
500-LED test.

## Get the source and configure it

Download or clone the [Mapper3D repository](https://github.com/yorenschriever/Mapper3d).
Open `firmware/arduino/Mapper3dBeacon/Mapper3dBeacon.ino` and adjust the
settings near the top:

| Setting | Meaning | Default |
| --- | --- | --- |
| `MAPPER_LED_COUNT` | Number of LEDs in the strand | `100` |
| `MAPPER_LED_PIN` | ESP32 data GPIO | `18` |
| `MAPPER_LED_BRIGHTNESS` | Brightness, from 1 to 255 | `128` |
| `MAPPER_LED_TYPE` | FastLED chipset type | `WS2812B` |
| `MAPPER_LED_COLOR_ORDER` | Color order for your LEDs | `GRB` |

Use the actual LED count, including LEDs that may be hidden in the final
installation. Choose a safe data GPIO for your particular board and match
the chipset and color order to your LEDs. Adjust brightness if the camera
sees overexposed white blobs.

## Arduino IDE

1. Install [Arduino IDE](https://www.arduino.cc/en/software/) and
   [ESP32 board support](https://docs.espressif.com/projects/arduino-esp32/en/latest/installing.html).
2. In the IDE, open **Sketch > Include Library > Manage Libraries**, search
   for **FastLED**, and install it.
3. Open `firmware/arduino/Mapper3dBeacon/Mapper3dBeacon.ino`. Select your
   ESP32 board and USB port under **Tools**.
4. Click **Upload**. If uploading fails, consult your board's instructions
   for entering bootloader mode and selecting the correct port.

## PlatformIO

Install [PlatformIO](https://docs.platformio.org/en/latest/core/installation/index.html).
The supplied project targets an ESP32 Dev Module; for another board, choose
the matching PlatformIO board in `firmware/arduino/platformio.ini`.

From the repository root, run:

```sh
cd firmware/arduino
pio run
pio run --target upload
pio device monitor
```

Exit the serial monitor with `Ctrl+C`. If needed, use PlatformIO's port
options to select the ESP32's USB port.

## Check the beacon

With the LED supply connected safely, the default startup sequence flashes
red, green and blue, followed by continuously changing colors. If the
startup colors are in a different order, change `MAPPER_LED_COLOR_ORDER` in
the sketch and upload it again. Also check the LED type. The serial monitor
runs at 115200 baud and reports the LED count or an error. If an update
exceeds the symbol period, the firmware reports an error and stops; large
counts and hardware timing are experimental.

Return to [capturing your project](README.md#2-capture-the-project). After
mapping, see the [export guide](README.md#4-export-your-coordinates), including
xLights export. Flash your usual controller firmware again if needed.
