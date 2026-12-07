#include "PIHeaders.h"

#include "AcroGuard.hpp"
#include "Log.hpp"
#include "PanelWindow.hpp"
#include "StructTree.hpp"
#include "WinFile.hpp"
#include "remediate/json.hpp"

#include <shellapi.h>

#include <cmath>

#include <algorithm>
#include <cstring>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>

#ifndef REMEDIATE_VERSION
#define REMEDIATE_VERSION "0.2.0"
#endif

using namespace remediate;

extern HINSTANCE gHINSTANCE;

namespace {

struct OrderMark {
    PageRect rect;
    int number;
};

struct Batch {
    bool running = false;
    bool cancel = false;
    int64_t req = 0;
    std::vector<std::wstring> files;
    size_t next = 0;
};

struct App {
    StructTree tree;
    std::vector<PageRect> contentHl;
    std::vector<OrderMark> marks;
    Batch batch;
    std::string sharedFolder;
    PanelWindow panel;
    bool panelCreated = false;
    bool docSent = false;
    bool tagMode = false;
    CosID selected = 0;
    std::vector<PageRect> rects;
    std::unordered_set<std::string> chords;
    std::unordered_map<ASInt32, ASFixedRect> cropBoxes;
    DWORD lastToggleTick = 0;
    int keyLogBudget = 300;
    LARGE_INTEGER freq{};
};

App* gApp = nullptr;

double nowMs() {
    LARGE_INTEGER t;
    QueryPerformanceCounter(&t);
    return static_cast<double>(t.QuadPart) * 1000.0 / static_cast<double>(gApp->freq.QuadPart);
}

std::wstring moduleDir() {
    wchar_t path[MAX_PATH * 2] = {0};
    GetModuleFileNameW(gHINSTANCE, path, MAX_PATH * 2);
    std::wstring p(path);
    size_t slash = p.find_last_of(L"\\/");
    return slash == std::wstring::npos ? std::wstring() : p.substr(0, slash);
}

AVPageView frontPageView() {
    AVPageView pv = nullptr;
    guarded([&] {
        AVDoc d = AVAppGetActiveDoc();
        if (d) pv = AVDocGetPageView(d);
    });
    return pv;
}

void invalidateView() {
    AVPageView pv = frontPageView();
    if (pv) guarded([&] { AVPageViewInvalidateRect(pv, nullptr); });
}

void handleMessage(const std::string& raw);

bool ensurePanel() {
    if (gApp->panelCreated) return true;
    HWND owner = nullptr;
    guarded([&] { owner = WinAppGetModelessParent(); });
    std::wstring html = moduleDir() + L"\\panel\\index.html";
    gApp->panelCreated = gApp->panel.create(gHINSTANCE, owner, html, handleMessage);
    return gApp->panelCreated;
}

void sendDocument() {
    double t0 = nowMs();
    std::string doc = gApp->tree.exportDocument();
    double ms = nowMs() - t0;
    log::info("Exported tag tree: " + std::to_string(doc.size()) + " bytes in " + std::to_string(static_cast<int>(ms)) + " ms");
    gApp->panel.post(doc);
    gApp->docSent = true;
}

void sendMode() {
    json::Writer w;
    w.beginObject().key("type").value("mode").key("tagMode").value(gApp->tagMode).endObject();
    gApp->panel.post(w.str());
}

void showPanel(bool focus) {
    if (!ensurePanel()) return;
    gApp->panel.show(focus);
    if (!gApp->docSent) sendDocument();
}

void attachFrontDoc() {
    AVDoc d = nullptr;
    guarded([&] { d = AVAppGetActiveDoc(); });
    if (d == gApp->tree.avDoc() && gApp->tree.attached()) return;
    gApp->tree.attach(d);
    gApp->selected = 0;
    gApp->rects.clear();
    gApp->contentHl.clear();
    gApp->marks.clear();
    gApp->cropBoxes.clear();
    gApp->docSent = false;
    if (gApp->panelCreated && gApp->panel.visible()) sendDocument();
}

void setTagMode(bool on) {
    DWORD now = GetTickCount();
    gApp->lastToggleTick = now;
    if (gApp->tagMode == on) return;
    gApp->tagMode = on;
    log::info(std::string("Tag Mode ") + (on ? "on" : "off"));
    if (on) {
        attachFrontDoc();
        showPanel(false);
    }
    sendMode();
}

void toggleTagMode() {
    // A menu shortcut and the page-view key handler can both fire for one press.
    if (GetTickCount() - gApp->lastToggleTick < 250) return;
    setTagMode(!gApp->tagMode);
}

void togglePanel() {
    if (GetTickCount() - gApp->lastToggleTick < 250) return;
    gApp->lastToggleTick = GetTickCount();
    attachFrontDoc();
    if (gApp->panelCreated && gApp->panel.visible()) gApp->panel.hide();
    else showPanel(true);
}

ASFixedRect cropBoxOf(ASInt32 page) {
    auto it = gApp->cropBoxes.find(page);
    if (it != gApp->cropBoxes.end()) return it->second;
    ASFixedRect r{};
    PDDoc pd = gApp->tree.pdDoc();
    guarded([&] {
        PDPage p = PDDocAcquirePage(pd, page);
        PDPageGetCropBox(p, &r);
        PDPageRelease(p);
    });
    gApp->cropBoxes[page] = r;
    return r;
}

bool deviceRectFor(AVPageView pv, const PageRect& pr, AVDevRect& out) {
    ASFixedRect r = pr.rect;
    return guarded([&] {
               PDPageNumber old = AVPageViewSetPageNum(pv, pr.page);
               AVPageViewRectToDevice(pv, &r, &out);
               AVPageViewSetPageNum(pv, old);
           }) == 0;
}

void scrollToSelection() {
    if (gApp->rects.empty()) return;
    AVPageView pv = frontPageView();
    if (!pv) return;
    const PageRect& first = gApp->rects.front();
    ASBool visible = false;
    guarded([&] { visible = AVPageViewPageNumIsVisible(pv, first.page); });
    if (!visible) guarded([&] { AVPageViewGoTo(pv, first.page); });
    AVDevRect dev, aperture;
    if (!deviceRectFor(pv, first, dev)) return;
    guarded([&] { AVPageViewGetAperture(pv, &aperture); });
    bool inside = dev.left >= aperture.left && dev.right <= aperture.right && dev.top >= aperture.top && dev.bottom <= aperture.bottom;
    if (!inside) guarded([&] { AVPageViewScrollToRect(pv, &dev, false, true, 24); });
}

void select(CosID id, bool scroll) {
    gApp->selected = id;
    gApp->rects = id ? gApp->tree.contentRects(id) : std::vector<PageRect>();
    if (scroll) scrollToSelection();
    invalidateView();
}

void reply(int64_t req, bool ok, const std::string& error, double ms, const std::vector<CosID>& changed,
           const std::string& data = std::string(), bool withTree = false) {
    json::Writer w;
    w.beginObject().key("type").value("done").key("req").value(req).key("ok").value(ok).key("ms").value(ms);
    if (!error.empty()) w.key("error").value(error);
    w.key("nodes").beginArray();
    for (CosID id : changed) w.raw(gApp->tree.exportNode(id));
    w.endArray();
    if (!data.empty()) w.key("data").raw(data);
    if (withTree) w.key("doc").raw(gApp->tree.exportDocument());
    w.endObject();
    gApp->panel.post(w.str());
}

std::vector<CosID> idsOf(const json::Value& v) {
    std::vector<CosID> out;
    for (const json::Value& x : v.items()) out.push_back(static_cast<CosID>(x.asInt()));
    return out;
}

std::vector<std::vector<ASInt32>> pathsOf(const json::Value& v) {
    std::vector<std::vector<ASInt32>> out;
    for (const json::Value& p : v.items()) {
        std::vector<ASInt32> path;
        for (const json::Value& i : p.items()) path.push_back(static_cast<ASInt32>(i.asInt()));
        if (!path.empty()) out.push_back(path);
    }
    return out;
}

// ---------- settings and files ----------

std::wstring settingsPath() { return log::dataDir() + L"\\settings.json"; }

// Per-user settings win; settings.default.json next to the plug-in is written by the installer (/SHARED=).
void loadSettings() {
    std::string text;
    if (!readFile(settingsPath(), text) && !readFile(moduleDir() + L"\\settings.default.json", text)) return;
    try {
        json::Value v = json::parse(text);
        gApp->sharedFolder = v["sharedFolder"].asString();
    } catch (const std::exception& e) {
        log::error(std::string("settings.json ignored: ") + e.what());
    }
}

bool saveSettings() {
    json::Writer w;
    w.beginObject().key("sharedFolder").value(gApp->sharedFolder).endObject();
    return writeFile(settingsPath(), w.str());
}

// Templates, profiles and keymaps come from the team's shared folder when one is set.
std::wstring folderFor(const std::string& kind, bool shared) {
    static const char* kinds[] = {"reports", "templates", "profiles", "keymaps"};
    bool known = false;
    for (const char* k : kinds) known = known || kind == k;
    if (!known) return std::wstring();
    std::wstring base = log::dataDir();
    if (shared && !gApp->sharedFolder.empty() && isDir(widen(gApp->sharedFolder))) base = widen(gApp->sharedFolder);
    std::wstring dir = base + L"\\" + widen(kind);
    ensureDir(dir);
    return dir;
}

std::string jsonString(const std::string& s) {
    json::Writer w;
    w.value(s);
    return w.str();
}

std::string readKeymapOverride() {
    std::string text;
    bool found = readFile(log::dataDir() + L"\\keymap.json", text);
    if (!found && !gApp->sharedFolder.empty()) found = readFile(widen(gApp->sharedFolder) + L"\\keymap.json", text);
    if (!found) return std::string();
    try {
        json::Value v = json::parse(text);
        if (!v.isObject()) throw std::runtime_error("not an object");
    } catch (const std::exception& e) {
        log::error(std::string("keymap.json ignored: ") + e.what());
        return std::string();
    }
    return text;
}


// ---------- batch checking ----------

ACCB1 void ACCB2 onBatchIdle(void*);
AVIdleProc gBatchIdle = nullptr;

PDDoc openForBatch(const std::wstring& file, std::string& err) {
    PDDoc pd = nullptr;
    ASText text = nullptr;
    const std::wstring copy = file;
    guarded([&] { text = ASTextFromUnicode(reinterpret_cast<const ASUTF16Val*>(copy.c_str()), kUTF16HostEndian); });
    ASPathName path = nullptr;
    guarded([&] { path = ASFileSysCreatePathName(nullptr, ASAtomFromString("ASTextPath"), text, nullptr); });
    if (text) guarded([&] { ASTextDestroy(text); });
    if (!path) {
        int n = WideCharToMultiByte(CP_ACP, 0, copy.c_str(), -1, nullptr, 0, nullptr, nullptr);
        std::vector<char> ansi(static_cast<size_t>(n > 0 ? n : 1), '\0');
        WideCharToMultiByte(CP_ACP, 0, copy.c_str(), -1, ansi.data(), n, nullptr, nullptr);
        const char* a = ansi.data();
        guarded([&] { path = ASFileSysCreatePathName(nullptr, ASAtomFromString("Cstring"), a, nullptr); });
    }
    if (!path) {
        err = "Cannot build a path for this file";
        return nullptr;
    }
    ASInt32 e = guarded([&] { pd = PDDocOpen(path, nullptr, nullptr, true); });
    guarded([&] { ASFileSysReleasePath(nullptr, path); });
    if (e) err = errorString(e);
    return e ? nullptr : pd;
}

void finishBatch(const char* reason) {
    Batch& b = gApp->batch;
    if (gBatchIdle) guarded([&] { AVAppUnregisterIdleProc(gBatchIdle, nullptr); });
    json::Writer w;
    w.beginObject().key("type").value("batchDone").key("req").value(b.req).key("count").value(static_cast<int64_t>(b.next));
    w.key("reason").value(reason).endObject();
    gApp->panel.post(w.str());
    log::info(std::string("Batch ") + reason + " after " + std::to_string(b.next) + " files");
    b = Batch();
}

ACCB1 void ACCB2 onBatchIdle(void*) {
    Batch& b = gApp->batch;
    if (!b.running) return;
    if (b.cancel) return finishBatch("cancelled");
    if (b.next >= b.files.size()) return finishBatch("finished");
    const std::wstring file = b.files[b.next];
    size_t index = b.next++;
    double t0 = nowMs();
    std::string err;
    PDDoc pd = openForBatch(file, err);
    json::Writer w;
    w.beginObject().key("type").value("batchItem").key("req").value(b.req);
    w.key("index").value(static_cast<int64_t>(index)).key("total").value(static_cast<int64_t>(b.files.size()));
    w.key("file").value(narrow(file));
    if (pd) {
        StructTree t;
        t.attachPD(pd);
        w.key("doc").raw(t.exportDocument());
        json::Writer meta;
        t.writeMeta(meta);
        w.key("meta").raw(meta.str());
        json::Writer fonts;
        t.writeFonts(fonts);
        w.key("fonts").raw(fonts.str());
        t.detach();
        guarded([&] { PDDocClose(pd); });
        w.key("ok").value(true);
    } else {
        w.key("ok").value(false).key("error").value(err);
    }
    w.key("ms").value(nowMs() - t0).endObject();
    gApp->panel.post(w.str());
}

void startBatch(int64_t req, const std::string& folder, bool recursive) {
    Batch& b = gApp->batch;
    if (b.running) {
        reply(req, false, "A batch is already running", 0, {});
        return;
    }
    std::wstring dir = widen(folder);
    if (!isDir(dir)) {
        reply(req, false, "Folder not found: " + folder, 0, {});
        return;
    }
    b.files = findPdfs(dir, recursive);
    b.req = req;
    b.running = true;
    std::sort(b.files.begin(), b.files.end());
    reply(req, true, std::string(), 0, {}, "{\"total\":" + std::to_string(b.files.size()) + "}");
    if (!gBatchIdle) gBatchIdle = ASCallbackCreateProto(AVIdleProc, &onBatchIdle);
    guarded([&] { AVAppRegisterIdleProc(gBatchIdle, nullptr, 1); });
}

// ---------- page overlays ----------

void setOrderMarks(const json::Value& items) {
    gApp->marks.clear();
    for (const json::Value& it : items.items()) {
        CosID id = static_cast<CosID>(it["id"].asInt());
        int n = static_cast<int>(it["n"].asInt());
        std::vector<PageRect> rects = gApp->tree.contentRects(id, 64);
        if (rects.empty()) continue;
        ASFixedRect u = rects.front().rect;
        ASInt32 page = rects.front().page;
        for (const PageRect& r : rects) {
            if (r.page != page) continue;
            u.left = std::min(u.left, r.rect.left);
            u.right = std::max(u.right, r.rect.right);
            u.bottom = std::min(u.bottom, r.rect.bottom);
            u.top = std::max(u.top, r.rect.top);
        }
        gApp->marks.push_back({{page, u}, n});
        if (gApp->marks.size() >= 3000) break;
    }
    invalidateView();
}

void drawLabel(AVPageView pv, const AVDevRect& dev, int number) {
    void* port = nullptr;
    guarded([&] { port = AVPageViewAcquireMachinePort(pv); });
    if (!port) return;
    HDC dc = static_cast<WinPort>(port)->hDC;
    if (dc) {
        char text[16];
        int len = wsprintfA(text, "%d", number);
        SIZE sz{};
        GetTextExtentPoint32A(dc, text, len, &sz);
        RECT r{dev.left, dev.top, dev.left + sz.cx + 8, dev.top + sz.cy + 2};
        HBRUSH brush = CreateSolidBrush(RGB(31, 111, 235));
        FillRect(dc, &r, brush);
        DeleteObject(brush);
        int oldMode = SetBkMode(dc, TRANSPARENT);
        COLORREF oldColor = SetTextColor(dc, RGB(255, 255, 255));
        TextOutA(dc, r.left + 4, r.top + 1, text, len);
        SetTextColor(dc, oldColor);
        SetBkMode(dc, oldMode);
    }
    guarded([&] { AVPageViewReleaseMachinePort(pv, port); });
}

void focusAcrobat() {
    HWND frame = nullptr;
    guarded([&] { frame = WinAppGetModelessParent(); });
    if (frame) SetForegroundWindow(frame);
}

void handleMessage(const std::string& raw) {
    json::Value msg;
    try {
        msg = json::parse(raw);
    } catch (const std::exception& e) {
        log::error(std::string("Bad message from panel: ") + e.what());
        return;
    }
    const std::string& cmd = msg["cmd"].asString();
    int64_t req = msg["req"].asInt();
    double t0 = nowMs();

    if (cmd == "ready") {
        gApp->panel.markReady();
        json::Writer w;
        w.beginObject().key("type").value("hello").key("version").value(REMEDIATE_VERSION).key("host").value("acrobat");
        w.key("tagMode").value(gApp->tagMode);
        std::string km = readKeymapOverride();
        w.key("keymap");
        if (km.empty()) w.null(); else w.raw(km);
        w.key("settings").beginObject().key("sharedFolder").value(gApp->sharedFolder).endObject();
        w.endObject();
        gApp->panel.post(w.str());
        attachFrontDoc();
        sendDocument();
        if (gApp->selected) {
            json::Writer s;
            s.beginObject().key("type").value("select").key("id").value(static_cast<int64_t>(gApp->selected)).endObject();
            gApp->panel.post(s.str());
        }
    } else if (cmd == "keys") {
        gApp->chords.clear();
        for (const json::Value& c : msg["chords"].items()) gApp->chords.insert(c.asString());
    } else if (cmd == "select") {
        select(static_cast<CosID>(msg["id"].asInt()), msg["scroll"].asBool(true));
    } else if (cmd == "setType") {
        std::vector<CosID> changed;
        std::string err;
        bool ok = true;
        for (const json::Value& v : msg["ids"].items()) {
            CosID id = static_cast<CosID>(v.asInt());
            if (gApp->tree.setType(id, msg["value"].asString(), err)) changed.push_back(id);
            else ok = false;
        }
        reply(req, ok, err, nowMs() - t0, changed);
    } else if (cmd == "setText") {
        CosID id = static_cast<CosID>(msg["id"].asInt());
        std::string err;
        bool ok = gApp->tree.setText(id, msg["field"].asString(), msg["value"].asString(), err);
        reply(req, ok, err, nowMs() - t0, ok ? std::vector<CosID>{id} : std::vector<CosID>{});
    } else if (cmd == "move") {
        CosID id = static_cast<CosID>(msg["id"].asInt());
        std::string err;
        bool ok = gApp->tree.moveTo(id, static_cast<CosID>(msg["parent"].asInt()), static_cast<CosID>(msg["before"].asInt()), err);
        reply(req, ok, err, nowMs() - t0, {});
        if (ok && id == gApp->selected) invalidateView();
    } else if (cmd == "artifact") {
        int token = 0;
        std::string err;
        bool ok = gApp->tree.artifact(idsOf(msg["ids"]), msg["subtype"].asString(), token, err);
        gApp->tree.clearPageCache();
        reply(req, ok, err, nowMs() - t0, {}, "{\"token\":" + std::to_string(token) + "}", true);
        if (ok) select(0, false);
    } else if (cmd == "undoArtifact") {
        std::string err;
        bool ok = gApp->tree.undoArtifact(static_cast<int>(msg["token"].asInt()), err);
        gApp->tree.clearPageCache();
        reply(req, ok, err, nowMs() - t0, {}, std::string(), true);
    } else if (cmd == "create") {
        CosID out = 0;
        std::string err;
        bool ok = gApp->tree.createElement(msg["type"].asString(), static_cast<CosID>(msg["parent"].asInt()),
                                           static_cast<CosID>(msg["before"].asInt()), idsOf(msg["ids"]), out, err);
        reply(req, ok, err, nowMs() - t0, {}, "{\"id\":" + std::to_string(out) + "}", true);
    } else if (cmd == "unwrap" || cmd == "remove") {
        CosID id = static_cast<CosID>(msg["id"].asInt());
        std::string err;
        bool ok = cmd == "unwrap" ? gApp->tree.unwrap(id, err) : gApp->tree.removeEmpty(id, err);
        gApp->tree.clearPageCache();
        reply(req, ok, err, nowMs() - t0, {}, std::string(), true);
        if (ok && id == gApp->selected) select(0, false);
    } else if (cmd == "merge") {
        std::string err;
        std::vector<CosID> ids = idsOf(msg["ids"]);
        bool ok = gApp->tree.merge(ids, err);
        gApp->tree.clearPageCache();
        reply(req, ok, err, nowMs() - t0, {}, std::string(), true);
        if (ok && !ids.empty()) select(ids.front(), false);
    } else if (cmd == "setAttr") {
        CosID id = static_cast<CosID>(msg["id"].asInt());
        std::string err;
        bool ok = gApp->tree.setAttr(id, msg["key"].asString(), msg["value"].asString(), err);
        reply(req, ok, err, nowMs() - t0, ok ? std::vector<CosID>{id} : std::vector<CosID>{});
    } else if (cmd == "getMeta") {
        json::Writer w;
        gApp->tree.writeMeta(w);
        reply(req, true, std::string(), nowMs() - t0, {}, w.str());
    } else if (cmd == "setMeta") {
        std::string err;
        bool ok = gApp->tree.setMeta(msg, err);
        json::Writer w;
        gApp->tree.writeMeta(w);
        reply(req, ok, err, nowMs() - t0, {}, w.str());
    } else if (cmd == "fonts") {
        json::Writer w;
        gApp->tree.writeFonts(w);
        reply(req, true, std::string(), nowMs() - t0, {}, w.str());
    } else if (cmd == "setRole") {
        std::string err;
        bool ok = gApp->tree.setRole(msg["from"].asString(), msg["to"].asString(), err);
        reply(req, ok, err, nowMs() - t0, {}, std::string(), ok);
    } else if (cmd == "setTooltip") {
        std::string err;
        bool ok = gApp->tree.setTooltip(msg["name"].asString(), msg["value"].asString(), err);
        reply(req, ok, err, nowMs() - t0, {});
    } else if (cmd == "bookmarks") {
        std::string err;
        bool ok = gApp->tree.setBookmarks(msg["items"], err);
        reply(req, ok, err, nowMs() - t0, {});
    } else if (cmd == "untagged") {
        json::Writer w;
        gApp->tree.writeUntagged(w, static_cast<ASInt32>(msg["page"].asInt()));
        reply(req, true, std::string(), nowMs() - t0, {}, w.str());
    } else if (cmd == "tagContent") {
        CosID out = 0;
        std::string err;
        bool ok = gApp->tree.tagContent(static_cast<ASInt32>(msg["page"].asInt()), pathsOf(msg["paths"]), msg["type"].asString(),
                                        static_cast<CosID>(msg["parent"].asInt()), static_cast<CosID>(msg["before"].asInt()), out, err);
        gApp->tree.clearPageCache();
        gApp->contentHl.clear();
        reply(req, ok, err, nowMs() - t0, {}, "{\"id\":" + std::to_string(out) + "}", true);
        if (ok) select(out, false);
    } else if (cmd == "artifactContent") {
        std::string err;
        bool ok = gApp->tree.artifactContent(static_cast<ASInt32>(msg["page"].asInt()), pathsOf(msg["paths"]), msg["subtype"].asString(), err);
        gApp->tree.clearPageCache();
        gApp->contentHl.clear();
        invalidateView();
        reply(req, ok, err, nowMs() - t0, {});
    } else if (cmd == "contentInfo") {
        json::Writer w;
        gApp->tree.writeContentInfo(w, static_cast<ASInt32>(msg["first"].asInt()), static_cast<ASInt32>(msg["last"].asInt(1 << 30)));
        reply(req, true, std::string(), nowMs() - t0, {}, w.str());
    } else if (cmd == "highlight") {
        ASInt32 page = static_cast<ASInt32>(msg["page"].asInt());
        gApp->contentHl = gApp->tree.untaggedRects(page, pathsOf(msg["paths"]));
        if (!gApp->contentHl.empty() && msg["scroll"].asBool(true)) {
            AVPageView pv = frontPageView();
            if (pv) guarded([&] { if (!AVPageViewPageNumIsVisible(pv, page)) AVPageViewGoTo(pv, page); });
        }
        invalidateView();
    } else if (cmd == "overlay") {
        setOrderMarks(msg["items"]);
    } else if (cmd == "saveFile") {
        std::wstring dir = folderFor(msg["kind"].asString(), msg["shared"].asBool(false));
        if (dir.empty()) {
            reply(req, false, "Unknown file kind", 0, {});
            return;
        }
        std::wstring path = dir + L"\\" + safeFileName(msg["name"].asString());
        bool ok = writeFile(path, msg["content"].asString());
        if (ok && msg["open"].asBool()) ShellExecuteW(nullptr, L"open", path.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        reply(req, ok, ok ? std::string() : "Could not write " + narrow(path), nowMs() - t0, {},
              "{\"path\":" + jsonString(narrow(path)) + "}");
    } else if (cmd == "loadFile") {
        std::wstring dir = folderFor(msg["kind"].asString(), msg["shared"].asBool(false));
        std::string text;
        bool ok = !dir.empty() && readFile(dir + L"\\" + safeFileName(msg["name"].asString()), text);
        reply(req, ok, ok ? std::string() : "File not found", nowMs() - t0, {}, ok ? "{\"content\":" + jsonString(text) + "}" : std::string());
    } else if (cmd == "listFiles") {
        std::wstring dir = folderFor(msg["kind"].asString(), msg["shared"].asBool(false));
        json::Writer w;
        w.beginObject().key("folder").value(narrow(dir)).key("files").beginArray();
        if (!dir.empty())
            for (const std::wstring& f : listDir(dir, L"*.json")) w.value(narrow(f));
        w.endArray().endObject();
        reply(req, true, std::string(), nowMs() - t0, {}, w.str());
    } else if (cmd == "openFolder") {
        std::wstring dir = folderFor(msg["kind"].asString(), msg["shared"].asBool(false));
        if (!dir.empty()) ShellExecuteW(nullptr, L"open", dir.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        reply(req, !dir.empty(), dir.empty() ? "Unknown folder" : std::string(), nowMs() - t0, {});
    } else if (cmd == "pickFolder") {
        HWND owner = nullptr;
        guarded([&] { owner = WinAppGetModelessParent(); });
        std::wstring dir = pickFolder(owner, widen(msg["title"].asString().empty() ? std::string("Choose a folder") : msg["title"].asString()));
        reply(req, !dir.empty(), dir.empty() ? "cancelled" : std::string(), nowMs() - t0, {},
              "{\"folder\":" + jsonString(narrow(dir)) + "}");
        showPanel(true);
    } else if (cmd == "setSettings") {
        gApp->sharedFolder = msg["sharedFolder"].asString();
        bool ok = saveSettings();
        reply(req, ok, ok ? std::string() : "Could not save settings", nowMs() - t0, {});
    } else if (cmd == "batch") {
        startBatch(req, msg["folder"].asString(), msg["recursive"].asBool(false));
    } else if (cmd == "batchCancel") {
        gApp->batch.cancel = true;
    } else if (cmd == "tagMode") {
        gApp->lastToggleTick = 0;
        setTagMode(msg["on"].asBool());
    } else if (cmd == "focusPage") {
        focusAcrobat();
    } else if (cmd == "focusPanel") {
        showPanel(true);
    } else if (cmd == "refresh") {
        gApp->tree.clearPageCache();
        AVDoc d = gApp->tree.avDoc();
        gApp->tree.attach(d);
        sendDocument();
        if (gApp->selected) select(gApp->selected, false);
    } else if (cmd == "openLogFolder") {
        ShellExecuteW(nullptr, L"open", log::dataDir().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    } else if (cmd == "log") {
        log::info("panel: " + msg["text"].asString());
    } else {
        log::error("Unknown panel command: " + cmd);
    }
}

std::string chordFor(AVKeyCode key, AVFlagBits16 flags) {
    bool shift = flags & AV_SHIFT;
    bool ctrl = flags & (AV_COMMAND | AV_CONTROL);
    bool alt = flags & AV_OPTION;
    std::string base;
    bool letterLike = false;
    if (ctrl && key >= 1 && key <= 26) { base = std::string(1, static_cast<char>('a' + key - 1)); letterLike = true; }
    else if (key == ASKEY_ARROW_U) base = "up";
    else if (key == ASKEY_ARROW_D) base = "down";
    else if (key == ASKEY_ARROW_L) base = "left";
    else if (key == ASKEY_ARROW_R) base = "right";
    else if (key == ASKEY_ESCAPE) base = "escape";
    else if (key == ASKEY_ENTER) base = "enter";
    else if (key == ASKEY_TAB) base = "tab";
    else if (key == ASKEY_SPACE) base = "space";
    else if (key == ASKEY_BACKSPACE) base = "backspace";
    else if (key == ASKEY_RIGHT_DELETE) base = "delete";
    else if ((key >= 'a' && key <= 'z') || (key >= 'A' && key <= 'Z')) {
        base = std::string(1, static_cast<char>(key | 0x20));
        letterLike = true;
        if (key >= 'A' && key <= 'Z' && !ctrl) shift = true;
    } else if (key > 32 && key < 127) {
        // Punctuation already reflects Shift/AltGr on the user's layout, so the
        // character itself is the chord ("?" not "shift+/").
        if (ctrl && alt) { ctrl = false; alt = false; }
        shift = false;
        base = std::string(1, static_cast<char>(key));
    } else {
        return std::string();
    }
    if (!letterLike && base.size() == 1) shift = false;
    std::string chord;
    if (ctrl) chord += "ctrl+";
    if (alt) chord += "alt+";
    if (shift) chord += "shift+";
    return chord + base;
}

ACCB1 ASBool ACCB2 onPageViewKeyDown(AVPageView pv, AVKeyCode key, AVFlagBits16 flags, void*) {
    std::string chord = chordFor(key, flags);
    if (gApp->tagMode && gApp->keyLogBudget > 0) {
        --gApp->keyLogBudget;
        log::info("key code=" + std::to_string(key) + " flags=" + std::to_string(flags) + " chord=" + chord);
    }
    if (chord == "ctrl+alt+t") { toggleTagMode(); return true; }
    if (chord == "ctrl+alt+p") { togglePanel(); return true; }
    if (!gApp->tagMode || chord.empty()) return false;
    if (chord == "escape") { setTagMode(false); return true; }
    if (!gApp->chords.count(chord)) return false;
    AVDoc d = nullptr;
    guarded([&] { d = AVPageViewGetAVDoc(pv); });
    if (d != gApp->tree.avDoc()) attachFrontDoc();
    json::Writer w;
    w.beginObject().key("type").value("key").key("chord").value(chord).endObject();
    gApp->panel.post(w.str());
    return true;
}

ACCB1 ASBool ACCB2 onPageViewClick(AVPageView pv, AVDevCoord x, AVDevCoord y, AVFlagBits16, AVTCount, void*) {
    if (!gApp->tagMode || !gApp->tree.attached()) return false;
    PDPageNumber first = 0, last = -1;
    guarded([&] {
        first = AVPageViewGetFirstVisiblePageNum(pv);
        last = AVPageViewGetLastVisiblePageNum(pv);
    });
    for (PDPageNumber p = first; p <= last && p >= 0; ++p) {
        ASFixedPoint pt{};
        if (guarded([&] {
                PDPageNumber old = AVPageViewSetPageNum(pv, p);
                AVPageViewDevicePointToPage(pv, x, y, &pt);
                AVPageViewSetPageNum(pv, old);
            }))
            continue;
        ASFixedRect crop = cropBoxOf(p);
        ASFixed l = std::min(crop.left, crop.right), r = std::max(crop.left, crop.right);
        ASFixed b = std::min(crop.bottom, crop.top), t = std::max(crop.bottom, crop.top);
        if (pt.h < l || pt.h > r || pt.v < b || pt.v > t) continue;
        CosID id = gApp->tree.hitTest(p, pt);
        if (!id) return false;
        select(id, false);
        json::Writer w;
        w.beginObject().key("type").value("select").key("id").value(static_cast<int64_t>(id)).endObject();
        gApp->panel.post(w.str());
        return true;
    }
    return false;
}

ACCB1 void ACCB2 onPageViewDraw(AVPageView pv, AVDevRect*, void*) {
    if (!gApp || (gApp->rects.empty() && gApp->contentHl.empty() && gApp->marks.empty())) return;
    AVDoc d = nullptr;
    guarded([&] { d = AVPageViewGetAVDoc(pv); });
    if (d != gApp->tree.avDoc()) return;
    PDColorValueRec magenta{};
    magenta.space = PDDeviceRGB;
    magenta.value[0] = fixedOne;
    magenta.value[1] = 0;
    magenta.value[2] = fixedOne;
    guarded([&] { AVPageViewSetColor(pv, &magenta); });
    for (const PageRect& pr : gApp->rects) {
        ASBool visible = false;
        guarded([&] { visible = AVPageViewPageNumIsVisible(pv, pr.page); });
        if (!visible) continue;
        AVDevRect dev;
        if (!deviceRectFor(pv, pr, dev)) continue;
        guarded([&] { AVPageViewDrawRectOutline(pv, &dev, 2, nullptr, 0); });
    }
    if (!gApp->contentHl.empty()) {
        PDColorValueRec orange{};
        orange.space = PDDeviceRGB;
        orange.value[0] = fixedOne;
        orange.value[1] = FloatNToFixed(0.5);
        orange.value[2] = 0;
        guarded([&] { AVPageViewSetColor(pv, &orange); });
        for (const PageRect& pr : gApp->contentHl) {
            AVDevRect dev;
            if (deviceRectFor(pv, pr, dev)) guarded([&] { AVPageViewDrawRectOutline(pv, &dev, 2, nullptr, 0); });
        }
    }
    if (!gApp->marks.empty()) {
        PDColorValueRec blue{};
        blue.space = PDDeviceRGB;
        blue.value[0] = FloatNToFixed(0.12);
        blue.value[1] = FloatNToFixed(0.44);
        blue.value[2] = FloatNToFixed(0.92);
        guarded([&] { AVPageViewSetColor(pv, &blue); });
        PDPageNumber first = 0, last = -1;
        guarded([&] {
            first = AVPageViewGetFirstVisiblePageNum(pv);
            last = AVPageViewGetLastVisiblePageNum(pv);
        });
        for (const OrderMark& m : gApp->marks) {
            if (m.rect.page < first || m.rect.page > last) continue;
            AVDevRect dev;
            if (!deviceRectFor(pv, m.rect, dev)) continue;
            guarded([&] { AVPageViewDrawRectOutline(pv, &dev, 1, nullptr, 0); });
            drawLabel(pv, dev, m.number);
        }
    }
}

ACCB1 void ACCB2 onFrontDocChanged(AVDoc, void*) { attachFrontDoc(); }

ACCB1 void ACCB2 onDocWillClose(AVDoc doc, void*) {
    if (doc != gApp->tree.avDoc()) return;
    gApp->tree.detach();
    gApp->selected = 0;
    gApp->rects.clear();
    gApp->contentHl.clear();
    gApp->marks.clear();
    gApp->cropBoxes.clear();
    gApp->docSent = false;
    if (gApp->panelCreated) sendDocument();
}

ACCB1 void ACCB2 menuTogglePanel(void*) { togglePanel(); }
ACCB1 void ACCB2 menuToggleTagMode(void*) { toggleTagMode(); }
ACCB1 ASBool ACCB2 menuTagModeMarked(void*) { return gApp && gApp->tagMode; }
ACCB1 void ACCB2 menuRefresh(void*) {
    gApp->tree.attach(nullptr);
    attachFrontDoc();
    if (gApp->panelCreated) sendDocument();
}
ACCB1 void ACCB2 menuShortcuts(void*) {
    showPanel(true);
    gApp->panel.post(R"({"type":"command","name":"help"})");
}
void openView(const char* view) {
    showPanel(true);
    gApp->panel.post(std::string(R"({"type":"command","name":"view:)") + view + "\"}");
}
ACCB1 void ACCB2 menuViewContent(void*) { openView("content"); }
ACCB1 void ACCB2 menuViewDocument(void*) { openView("document"); }
ACCB1 void ACCB2 menuViewTable(void*) { openView("table"); }
ACCB1 void ACCB2 menuViewReport(void*) { openView("report"); }
ACCB1 void ACCB2 menuViewBulk(void*) { openView("bulk"); }
ACCB1 void ACCB2 menuOpenLog(void*) {
    ShellExecuteW(nullptr, L"open", log::dataDir().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}
ACCB1 void ACCB2 menuAbout(void*) {
    AVAlertNote("Remediate " REMEDIATE_VERSION "\n\n"
                "Ctrl+Alt+P  show or hide the Remediation panel\n"
                "Ctrl+Alt+T  turn Tag Mode on or off\n"
                "Esc         leave Tag Mode");
}

void addItem(AVMenu menu, const char* title, const char* name, char shortcut, AVFlagBits16 flags, AVExecuteProc proc,
             AVComputeMarkedProc marked = nullptr) {
    AVMenuItem item = AVMenuItemNew(title, name, nullptr, false, shortcut, flags, nullptr, gExtensionID);
    AVMenuItemSetExecuteProc(item, ASCallbackCreateProto(AVExecuteProc, proc), nullptr);
    if (marked) AVMenuItemSetComputeMarkedProc(item, ASCallbackCreateProto(AVComputeMarkedProc, marked), nullptr);
    AVMenuAddMenuItem(menu, item, APPEND_MENUITEM);
    AVMenuItemRelease(item);
}

void buildMenus() {
    AVMenubar bar = AVAppGetMenubar();
    if (!bar) return;
    AVMenu menu = AVMenuNew("Re&mediate", "RMDT:RemediateMenu", gExtensionID);
    const AVFlagBits16 ctrlAlt = AV_COMMAND | AV_OPTION;
    addItem(menu, "Remediation &Panel", "RMDT:Panel", 'P', ctrlAlt, &menuTogglePanel);
    addItem(menu, "&Tag Mode", "RMDT:TagMode", 'T', ctrlAlt, &menuToggleTagMode, &menuTagModeMarked);
    addItem(menu, "&Untagged Content", "RMDT:Content", NO_SHORTCUT, 0, &menuViewContent);
    addItem(menu, "&Document Settings", "RMDT:Document", NO_SHORTCUT, 0, &menuViewDocument);
    addItem(menu, "Ta&ble Editor", "RMDT:Table", NO_SHORTCUT, 0, &menuViewTable);
    addItem(menu, "&Check and Report", "RMDT:Report", NO_SHORTCUT, 0, &menuViewReport);
    addItem(menu, "B&ulk Fixes and Batch", "RMDT:Bulk", NO_SHORTCUT, 0, &menuViewBulk);
    addItem(menu, "&Reload Tag Tree", "RMDT:Refresh", NO_SHORTCUT, 0, &menuRefresh);
    addItem(menu, "&Keyboard Shortcuts", "RMDT:Shortcuts", NO_SHORTCUT, 0, &menuShortcuts);
    addItem(menu, "Open &Log Folder", "RMDT:Log", NO_SHORTCUT, 0, &menuOpenLog);
    addItem(menu, "&About Remediate", "RMDT:About", NO_SHORTCUT, 0, &menuAbout);
    AVMenubarAddMenu(bar, menu, APPEND_MENU);
    AVMenuRelease(menu);
}

}  // namespace

ACCB1 ASBool ACCB2 PluginExportHFTs(void) { return true; }

ACCB1 ASBool ACCB2 PluginImportReplaceAndRegister(void) { return true; }

ACCB1 ASBool ACCB2 PluginInit(void) {
    log::init();
    log::info("Remediate " REMEDIATE_VERSION " loading");
    gApp = new App();
    QueryPerformanceFrequency(&gApp->freq);
    loadSettings();

    ASInt32 err = guarded([&] {
        buildMenus();
        AVAppRegisterForPageViewKeyDown(ASCallbackCreateProto(AVPageViewKeyDownProc, &onPageViewKeyDown), nullptr);
        AVAppRegisterForPageViewClicks(ASCallbackCreateProto(AVPageViewClickProc, &onPageViewClick), nullptr);
        AVAppRegisterForPageViewDrawing(ASCallbackCreateProto(AVPageViewDrawProc, &onPageViewDraw), nullptr);
        AVAppRegisterNotification(AVAppFrontDocDidChangeNSEL, gExtensionID,
                                  (void*)ASCallbackCreateNotification(AVAppFrontDocDidChange, &onFrontDocChanged), nullptr);
        AVAppRegisterNotification(AVDocWillCloseNSEL, gExtensionID,
                                  (void*)ASCallbackCreateNotification(AVDocWillClose, &onDocWillClose), nullptr);
    });
    if (err) {
        log::error("Init failed: " + errorString(err));
        return false;
    }
    log::info("Remediate loaded");
    return true;
}

ACCB1 ASBool ACCB2 PluginUnload(void) {
    if (gApp) {
        if (gApp->batch.running && gBatchIdle) guarded([&] { AVAppUnregisterIdleProc(gBatchIdle, nullptr); });
        gApp->panel.destroy();
        delete gApp;
        gApp = nullptr;
    }
    log::info("Remediate unloaded");
    return true;
}

ASAtom GetExtensionName() { return ASAtomFromString("RMDT:Remediate"); }

ACCB1 ASBool ACCB2 PIHandshake(Uns32 handshakeVersion, void* handshakeData) {
    if (handshakeVersion != HANDSHAKE_V0200) return false;
    const char* product = static_cast<const char*>(ASGetConfiguration(ASAtomFromString("Product")));
    if (product && std::strcmp(product, "Reader") == 0) return false;

    auto* hs = static_cast<PIHandshakeData_V0200*>(handshakeData);
    hs->extensionName = GetExtensionName();
    hs->exportHFTsCallback = (void*)ASCallbackCreateProto(PIExportHFTsProcType, &PluginExportHFTs);
    hs->importReplaceAndRegisterCallback =
        (void*)ASCallbackCreateProto(PIImportReplaceAndRegisterProcType, &PluginImportReplaceAndRegister);
    hs->initCallback = (void*)ASCallbackCreateProto(PIInitProcType, &PluginInit);
    hs->unloadCallback = (void*)ASCallbackCreateProto(PIUnloadProcType, &PluginUnload);
    return true;
}
