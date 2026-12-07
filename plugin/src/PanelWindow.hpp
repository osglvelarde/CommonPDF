#pragma once

#include <windows.h>

#include <functional>
#include <string>
#include <vector>

struct ICoreWebView2;
struct ICoreWebView2Controller;
struct ICoreWebView2Environment;

namespace remediate {

// A floating tool window owned by Acrobat's frame that hosts the panel UI in
// WebView2. Messages are JSON strings in both directions.
class PanelWindow {
public:
    using MessageHandler = std::function<void(const std::string& utf8Json)>;

    bool create(HINSTANCE instance, HWND owner, const std::wstring& htmlPath, MessageHandler onMessage);
    void destroy();

    void show(bool focus);
    void hide();
    bool visible() const;
    void focusWeb();

    // Queued until the page has loaded and sent {"cmd":"ready"}.
    void post(const std::string& utf8Json);
    void markReady();
    bool ready() const { return ready_; }
    HWND hwnd() const { return hwnd_; }
    const std::string& lastError() const { return lastError_; }

private:
    static LRESULT CALLBACK wndProc(HWND, UINT, WPARAM, LPARAM);
    void startWebView();
    void onControllerCreated(ICoreWebView2Controller* controller);
    void resize();
    void placeNextToOwner();

    HINSTANCE instance_ = nullptr;
    HWND owner_ = nullptr;
    HWND hwnd_ = nullptr;
    std::wstring htmlPath_;
    MessageHandler onMessage_;
    ICoreWebView2Environment* env_ = nullptr;
    ICoreWebView2Controller* controller_ = nullptr;
    ICoreWebView2* webview_ = nullptr;
    HMODULE loader_ = nullptr;
    bool ready_ = false;
    bool placed_ = false;
    std::vector<std::wstring> pending_;
    std::string lastError_;
};

}  // namespace remediate
