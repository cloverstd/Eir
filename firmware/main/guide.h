#pragma once
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <memory>
#include <new>
#include <string>
#include <strings.h>

namespace guide {
inline constexpr char profile[] = "roche-accu-chek-guide";
constexpr size_t capacity = 720;
struct ServiceRange {
  uint16_t first = 0, last = 0;
  bool duplicate = false;
  void observe(uint16_t uuid, uint16_t start, uint16_t end) {
    if (uuid != 0x1808) return;
    if (first) duplicate = true;
    first = start;
    last = end;
  }
  bool valid() const { return first && last > first && !duplicate; }
};
inline bool advertised(const std::string &name) {
  return name.size() == 14 && strncasecmp(name.c_str(), "meter+", 6) == 0 &&
         name.find_first_not_of("0123456789", 6) == std::string::npos;
}
inline uint16_t le16(const uint8_t *p) { return p[0] | (p[1] << 8); }
struct Row {
  uint8_t size;
  uint8_t bytes[17];
  bool same(const Row &other) const {
    return !memcmp(bytes + 1, other.bytes + 1, 9);
  }
};
// Keep the complete response in bounded RAM. Flash writes inside the host
// callback would drop notifications during a large RACP transfer.
struct Batch {
  std::unique_ptr<Row[]> rows;
  size_t allocated = 0;
  bool reserve(size_t count) {
    if (count <= allocated)
      return true;
    if (count > capacity)
      return false;
    std::unique_ptr<Row[]> next(new (std::nothrow) Row[count]);
    if (!next)
      return false;
    if (used)
      std::copy_n(rows.get(), used, next.get());
    rows.swap(next);
    allocated = count;
    return true;
  }
  size_t used = 0;
  bool add(const uint8_t *p, size_t n) {
    if (n < 10 || n > 17)
      return false;
    Row row{};
    row.size = n;
    memcpy(row.bytes, p, n);
    for (size_t i = 0; i < used; ++i) {
      if (rows[i].same(row)) {
        rows[i] = row;
        return true;
      }
    }
    if (used == allocated && !reserve(std::min(capacity, used + 8)))
      return false;
    if (used == capacity)
      return false;
    rows[used++] = row;
    return true;
  }
  bool complete(const uint8_t *p, size_t n, size_t expected) const {
    return n == 4 && p[0] == 6 && !p[1] && p[2] == 1 &&
           (p[3] == 1 || (p[3] == 6 && !expected)) && used == expected;
  }
};
} // namespace guide
