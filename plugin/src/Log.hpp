#pragma once

#include <string>

namespace remediate::log {

// Log file: %LOCALAPPDATA%\AcroRemediate\remediate.log (rotated at 2 MB).
void init();
void info(const std::string& msg);
void error(const std::string& msg);
std::wstring dataDir();

}  // namespace remediate::log
