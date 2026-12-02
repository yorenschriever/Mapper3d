#pragma once
#include "hyperion.hpp"
#include <math.h>
#include <vector>
#include <stdint.h>

// Mapper3D protocol v2 encoder: every LED repeats a frame of 28 colors, 60 ms each.
// Two colors form a GF(23) symbol; 10 symbols encode the LED index, 4 the LED count.
class SymbolEncoderPattern : public Pattern<RGB>
{
    static constexpr int FIELD = 23;
    static constexpr int INDEX_SYMBOLS = 10;
    static constexpr int COUNT_SYMBOLS = 4;
    static constexpr int CODE_WORDS = INDEX_SYMBOLS + COUNT_SYMBOLS;
    static constexpr int FRAME_SYMBOLS = 28;
    static constexpr int MAX_LEDS = 10000;
    static constexpr int SYMBOL_PERIOD_MS = 60;
    static constexpr int FLASH_MS = 350;

    std::vector<uint8_t> words; // width * CODE_WORDS
    int encodedWidth = -1;
    unsigned long startMs = 0;
    bool started = false;
    RGB flashColor[3]; // startup sequence
    RGB symbolColor[5]; // red, green, blue, yellow, magenta

    static void evaluate(unsigned int value, uint8_t *symbols, int length, const uint8_t *offset)
    {
        unsigned int digit[3];
        for (int i = 0; i < 3; i++)
        {
            digit[i] = value % FIELD;
            value /= FIELD;
        }
        for (int j = 0; j < length; j++)
        {
            unsigned int x = j + 1;
            symbols[j] = (digit[0] + digit[1] * x + digit[2] * x * x + offset[j]) % FIELD;
        }
    }

    void encodeAll(int width)
    {
        static const uint8_t OFFSET[CODE_WORDS] = {17, 3, 11, 20, 6, 14, 1, 9, 22, 12, 5, 18, 8, 15};
        words.assign((size_t)width * CODE_WORDS, 0);
        for (int index = 0; index < width; index++)
        {
            uint8_t *w = &words[(size_t)index * CODE_WORDS];
            evaluate(index, w, INDEX_SYMBOLS, OFFSET);
            evaluate(width, w + INDEX_SYMBOLS, COUNT_SYMBOLS, OFFSET + INDEX_SYMBOLS);
        }
        encodedWidth = width;
    }

public:
    // brightness (0-255) is the level of each lit color channel
    SymbolEncoderPattern(uint8_t brightness = 128)
    {
        this->name = "Symbol encoder";

        const RGB red(brightness, 0, 0);
        const RGB green(0, brightness, 0);
        const RGB blue(0, 0, brightness);
        const RGB yellow(brightness, brightness, 0);
        const RGB magenta(brightness, 0, brightness);

        symbolColor[0] = red;
        symbolColor[1] = green;
        symbolColor[2] = blue;
        symbolColor[3] = yellow;
        symbolColor[4] = magenta;

        flashColor[0] = red;
        flashColor[1] = green;
        flashColor[2] = blue;
    }

    inline void Calculate(RGB *pixels, int width, bool active, Params *params) override
    {
        if (!active || width <= 0 || width > MAX_LEDS)
            return;

        unsigned long now = Utils::millis();

        // Startup flash: red, green, blue for 350 ms each to verify the color order
        if (!started)
        {
            startMs = now;
            started = true;
        }
        unsigned long elapsed = now - startMs;
        if (elapsed < 3 * FLASH_MS)
        {
            RGB flash = flashColor[elapsed / FLASH_MS];
            for (int index = 0; index < width; index++)
                pixels[index] = flash;
            return;
        }

        if (width != encodedWidth)
            encodeAll(width);

        // Derive the slot from the clock so the 60fps output holds each symbol for 60 ms
        int position = (now / SYMBOL_PERIOD_MS) % FRAME_SYMBOLS;
        bool first = position % 2 == 0;
        int wordIndex = position / 2;

        for (int index = 0; index < width; index++)
        {
            uint8_t value = words[(size_t)index * CODE_WORDS + wordIndex];
            int color = first ? value / 5 : value % 5;
            pixels[index] = symbolColor[color];
        }
    }
};
