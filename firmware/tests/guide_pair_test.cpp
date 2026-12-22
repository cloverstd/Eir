#include "../main/guide_pair.h"
#include <cassert>
int main() {
  guide::Pairing pair;
  uint32_t value = 0;
  assert(pair.submit("123456") == 409);
  for (bool early : {true, false}) {
    pair.reset(true);
    assert(pair.submit("12345") == 400);
    assert(pair.submit("012a56") == 400);
    if (!early) pair.request();
    assert(pair.submit("000123") == 200);
    assert(pair.submit("111111") == 409);
    if (early) {
      assert(!pair.take(value));
      pair.request();
    }
    assert(pair.take(value) && value == 123);
    assert(!pair.take(value));
    pair.reset();
    assert(pair.submit("123456") == 409);
  }
  pair.reset(true);
  pair.submit("123456");
  pair.reset();
  pair.reset(true);
  pair.request();
  assert(!pair.take(value));
}
