#include "../main/guide.h"
#include <cassert>
int main() {
  guide::ServiceRange range;
  assert(!range.valid());
  range.observe(0x1808, 4, 22);
  range.observe(0x180a, 23, 34);
  range.observe(0, 35, 80);
  assert(range.valid() && range.first == 4 && range.last == 22);
  range.observe(0x1808, 81, 95);
  assert(!range.valid());
  assert(guide::advertised("meter+12345678"));
  assert(!guide::advertised("meter+12abc678"));
  guide::Batch batch;
  uint8_t raw[13]{6, 1, 0, 0xea, 7, 1, 1, 1, 1, 1, 56, 0xc0, 17};
  uint8_t success[]{6, 0, 1, 1};
  assert(!batch.add(raw, 9));
  assert(batch.add(raw, 13));
  raw[0] |= 16;
  assert(batch.add(raw, 13) && batch.used == 1);
  assert(!batch.complete(success, 4, 2));
  raw[9]++;
  assert(batch.add(raw, 13) && batch.complete(success, 4, 2));
  for (unsigned i = 2; i < 720; ++i) {
    raw[1] = i;
    raw[2] = i >> 8;
    assert(batch.add(raw, 13));
  }
  assert(batch.complete(success, 4, 720));
  raw[9]++;
  assert(!batch.add(raw, 13));
  success[3] = 8;
  assert(!batch.complete(success, 4, 720));
}
