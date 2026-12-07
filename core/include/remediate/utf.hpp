#pragma once

#include <string>

namespace remediate::utf {

// Invalid sequences become U+FFFD rather than failing: PDF text strings in the
// wild are often malformed and must never abort a tree export.
std::u16string utf8ToUtf16(const std::string& in);
std::string utf16ToUtf8(const char16_t* in, size_t len);
inline std::string utf16ToUtf8(const std::u16string& in) { return utf16ToUtf8(in.data(), in.size()); }

}  // namespace remediate::utf
