#include "hyperion.hpp"
#include "common/distributeAndMonitor.hpp"
#include "pattern.hpp"

Hyperion hyp;

std::vector<int> distribution = {150,150,150,100,   150,150,150,100};

int main()
{
  int totalSize = 0;
  std::vector<int> distribution_bytes;
  for (auto size : distribution) {
      totalSize += size;
      distribution_bytes.push_back(size * sizeof(RGB));
  }

  auto input = new PatternInput<RGB>(totalSize, new SymbolEncoderPattern());

  auto splitInput = new Slicer(distribution_bytes);
  hyp.createChain(input,splitInput);

  for (int i = 0; i < splitInput->size(); i++)
    {
        hyp.createChain(
            splitInput->getSlice(i),
            new ColorConverter<RGB,GRB>(),
            new NeopixelOutput(i+1)
        );
    }

  hyp.start(Hyperion::minimal);

  while (1) Thread::sleep(1000);
}
