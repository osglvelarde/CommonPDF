#pragma once

#include <string>
#include <vector>

namespace remediate {

// Reads a whole file given a wide path (MinGW's std::ifstream cannot open wide paths).
bool readFile(const std::wstring& path, std::string& out);
bool writeFile(const std::wstring& path, const std::string& data);
// Creates the folder and any missing parents.
bool ensureDir(const std::wstring& path);
// File names (not paths) in a folder matching a pattern such as L"*.json".
std::vector<std::wstring> listDir(const std::wstring& dir, const std::wstring& pattern);
// Full paths of the PDFs in a folder, optionally including subfolders.
std::vector<std::wstring> findPdfs(const std::wstring& dir, bool recursive, size_t limit = 5000);
bool isDir(const std::wstring& path);
// Shows the Windows folder picker; returns an empty string when cancelled.
std::wstring pickFolder(void* owner, const std::wstring& title);

std::wstring widen(const std::string& utf8);
std::string narrow(const std::wstring& wide);
// Keeps a user-supplied file name inside its folder.
std::wstring safeFileName(const std::string& utf8);

}  // namespace remediate
