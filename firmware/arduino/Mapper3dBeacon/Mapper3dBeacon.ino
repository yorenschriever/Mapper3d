#include <Arduino.h>
#include <FastLED.h>
#include <stdint.h>
#include "protocol.h"

#ifndef MAPPER_LED_COUNT
#define MAPPER_LED_COUNT 100
#endif

#ifndef MAPPER_LED_PIN
#define MAPPER_LED_PIN 18
#endif

#ifndef MAPPER_LED_BRIGHTNESS
#define MAPPER_LED_BRIGHTNESS 128
#endif

#ifndef MAPPER_LED_TYPE
#define MAPPER_LED_TYPE WS2812B
#endif

#ifndef MAPPER_LED_COLOR_ORDER
#define MAPPER_LED_COLOR_ORDER GRB
#endif

#ifndef MAPPER_STARTUP_FLASH_COLORS
#define MAPPER_STARTUP_FLASH_COLORS 1
#endif

static_assert(MAPPER_LED_COUNT > 0, "MAPPER_LED_COUNT must be positive");
static_assert(MAPPER_LED_COUNT <= MAPPER_MAX_LEDS, "MAPPER_LED_COUNT exceeds the protocol limit");

constexpr uint32_t SYMBOL_PERIOD_US = 60000;
static CRGB leds[MAPPER_LED_COUNT];
static const CRGB signalColors[MAPPER_COLORS] = {
    CRGB::Red, CRGB::Green, CRGB::Blue, CRGB::Yellow, CRGB::Magenta,
};

static void stopWithError(const char *message) {
  FastLED.clear();
  FastLED.show();
  Serial.println(message);
  while (true) delay(1000);
}

void setup() {
  Serial.begin(115200);
  FastLED.addLeds<MAPPER_LED_TYPE, MAPPER_LED_PIN, MAPPER_LED_COLOR_ORDER>(leds, MAPPER_LED_COUNT);
  FastLED.setBrightness(MAPPER_LED_BRIGHTNESS);

#if MAPPER_STARTUP_FLASH_COLORS
  const CRGB startupColors[] = {CRGB::Red, CRGB::Green, CRGB::Blue};
  for (const CRGB color : startupColors) {
    fill_solid(leds, MAPPER_LED_COUNT, color);
    FastLED.show();
    delay(350);
  }
  FastLED.clear(true);
#endif

  Serial.print("Encoding ");
  Serial.print(MAPPER_LED_COUNT);
  Serial.println(" LEDs; symbol period 60 ms");
}

void loop() {
  static uint8_t framePosition = 0;
  static uint32_t deadline = micros();
  uint8_t words[MAPPER_CODE_WORDS];

  for (uint16_t index = 0; index < MAPPER_LED_COUNT; ++index) {
    if (!mapper_encode(index, MAPPER_LED_COUNT, words)) {
      Serial.print("Failed to encode LED ");
      Serial.println(index);
      stopWithError("LED encoding failed; stopping");
    }
    leds[index] = signalColors[mapper_frame_symbol(words, framePosition)];
  }

  FastLED.show();
  deadline += SYMBOL_PERIOD_US;
  const int32_t remaining = static_cast<int32_t>(deadline - micros());
  if (remaining <= 0) stopWithError("LED update exceeded symbol period; stopping");
  delayMicroseconds(static_cast<uint32_t>(remaining));

  framePosition = (framePosition + 1) % MAPPER_FRAME_SYMBOLS;
}
