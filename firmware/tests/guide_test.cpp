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
  uint8_t before[]{2, 1, 0, 1};
  batch.context(before, sizeof(before));
  assert(!batch.rows[0].meal()); // 2A18 didn't announce a context
  raw[0] |= 16;
  assert(batch.add(raw, 13) && batch.used == 1);
  uint8_t different[]{2, 1, 1, 2};
  batch.context(different, sizeof(different));
  assert(!batch.rows[0].meal());
  batch.context(before, sizeof(before));
  assert(batch.rows[0].meal() == 1);
  assert(batch.add(raw, 13) && batch.rows[0].meal() == 1);
  raw[0] = 6;
  assert(batch.add(raw, 13) && batch.rows[0].meal() == 1);
  assert(batch.rows[0].bytes[0] & 0x10);
  raw[0] |= 16;
  uint8_t after[]{0x83, 1, 0, 0, 1, 0, 0, 2};
  batch.context(after, sizeof(after));
  assert(batch.rows[0].meal() == 2);
  uint8_t fasting[]{0x5e, 1, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0};
  for (size_t n = 0; n < sizeof(fasting); ++n)
    assert(!guide::meal_code(fasting, n));
  batch.context(fasting, sizeof(fasting));
  assert(batch.rows[0].meal() == 3);
  uint8_t unmarked[]{4, 1, 0, 1};
  uint8_t casual[]{2, 1, 0, 4};
  assert(!guide::meal_code(unmarked, sizeof(unmarked)));
  assert(!guide::meal_code(casual, sizeof(casual)));
  guide::Row saved = batch.rows[0];
  saved.size |= 0x80;
  assert(saved.length() == sizeof(raw) && saved.meal() == 3);
  assert(!memcmp(saved.bytes, raw, sizeof(raw)));
  assert(saved.same(batch.rows[0]));
  guide::Row legacy{};
  legacy.size = 17;
  assert(legacy.length() == 17 && !legacy.meal());
  assert(!batch.complete(success, 4, 2));
  raw[9]++;
  assert(batch.add(raw, 13) && batch.complete(success, 4, 2));
  batch.context(before, sizeof(before));
  assert(batch.rows[0].meal() == 3 && !batch.rows[1].meal());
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
