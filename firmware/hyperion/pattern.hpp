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
    static constexpr int BRIGHTNESS = 128;
    static constexpr int FLASH_MS = 350;

    std::vector<uint8_t> words; // width * CODE_WORDS
    int encodedWidth = -1;
    long long startMs = -1;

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
    SymbolEncoderPattern()
    {
        this->name = "Symbol encoder";
    }

    inline void Calculate(RGB *pixels, int width, bool active, Params *params) override
    {
        if (!active || width <= 0 || width > MAX_LEDS)
            return;

        // Derive the slot from wall-clock time so the 60fps output holds each symbol for 60 ms
        long long ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                           std::chrono::steady_clock::now().time_since_epoch())
                           .count();

        // Startup flash: red, green, blue for 350 ms each to verify the color order
        if (startMs < 0)
            startMs = ms;
        long long elapsed = ms - startMs;
        if (elapsed < 3 * FLASH_MS)
        {
            int c = (int)(elapsed / FLASH_MS);
            RGB flash(c == 0 ? BRIGHTNESS : 0, c == 1 ? BRIGHTNESS : 0, c == 2 ? BRIGHTNESS : 0);
            for (int index = 0; index < width; index++)
                pixels[index] = flash;
            return;
        }

        if (width != encodedWidth)
            encodeAll(width);

        int position = (int)((ms / SYMBOL_PERIOD_MS) % FRAME_SYMBOLS);
        bool first = position % 2 == 0;
        int wordIndex = position / 2;

        for (int index = 0; index < width; index++)
        {
            uint8_t value = words[(size_t)index * CODE_WORDS + wordIndex];
            int color = first ? value / 5 : value % 5; // red, green, blue, yellow, magenta
            static const uint8_t COLORS[5][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {1, 1, 0}, {1, 0, 1}};
            pixels[index] = RGB(COLORS[color][0] * BRIGHTNESS, COLORS[color][1] * BRIGHTNESS, COLORS[color][2] * BRIGHTNESS);
        }
    }
};
