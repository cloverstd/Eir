#pragma once
#include <cstdint>
#include <mutex>
#include <string>

namespace guide {
// One explicit pairing session. Never persist the digits or expose them in
// status. A passkey can arrive before or after the SMP input request.
class Pairing {
  std::mutex mutex;
  bool active = false, supplied = false, requested = false, consumed = false;
  uint32_t digits = 0;

public:
  void reset(bool start = false) {
    std::lock_guard<std::mutex> lock(mutex);
    active = start;
    requested = supplied = consumed = false;
    digits = 0;
  }
  void request() {
    std::lock_guard<std::mutex> lock(mutex);
    if (active) requested = true;
  }
  int submit(const std::string &code) {
    if (code.size() != 6 || code.find_first_not_of("0123456789") != std::string::npos)
      return 400;
    std::lock_guard<std::mutex> lock(mutex);
    if (!active || supplied || consumed) return 409;
    for (char digit : code) digits = digits * 10 + (digit - '0');
    supplied = true;
    return 200;
  }
  bool take(uint32_t &out) {
    std::lock_guard<std::mutex> lock(mutex);
    if (!active || !requested || !supplied || consumed) return false;
    out = digits;
    digits = 0;
    consumed = true;
    return true;
  }
  const char *state() {
    std::lock_guard<std::mutex> lock(mutex);
    if (!active) return "idle";
    if (consumed) return "authenticating";
    if (supplied) return "queued";
    return requested ? "enter_code" : "connecting";
  }
};
}
