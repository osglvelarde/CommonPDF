#pragma once

#include <string>

namespace remediate {

// Reads a whole file given a wide path (MinGW's std::ifstream cannot open wide paths).
bool readFile(const std::wstring& path, std::string& out);

}  // namespace remediate
