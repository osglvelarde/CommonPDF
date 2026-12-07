// Structure and page-content edits. Every Acrobat call sits in its own
// guarded() leaf so that an Acrobat error never unwinds through C++ objects.
#include "StructTree.hpp"

#include "AcroGuard.hpp"
#include "Log.hpp"
#include "remediate/utf.hpp"

#include <algorithm>
#include <cmath>

namespace remediate {

namespace {

ASAtom atom(const char* s) { return ASAtomFromString(s); }

const ASAtom& kStructElem() { static ASAtom a = atom("StructElem"); return a; }
const ASAtom& kMC() { static ASAtom a = atom("MC"); return a; }
const ASAtom& kOBJR() { static ASAtom a = atom("OBJR"); return a; }
const ASAtom& kArtifact() { static ASAtom a = atom("Artifact"); return a; }
const ASAtom& kMCID() { static ASAtom a = atom("MCID"); return a; }
const ASAtom& kP() { static ASAtom a = atom("P"); return a; }
const ASAtom& kA() { static ASAtom a = atom("A"); return a; }
const ASAtom& kO() { static ASAtom a = atom("O"); return a; }
const ASAtom& kTable() { static ASAtom a = atom("Table"); return a; }
const ASAtom& kType() { static ASAtom a = atom("Type"); return a; }

bool validTag(const std::string& t) {
    if (t.empty() || t.size() > 64) return false;
    return std::all_of(t.begin(), t.end(), [](char c) {
        return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == ':';
    });
}

ASInt32 insertAfterFor(ASInt32 pos) { return pos <= 0 ? kPDSBeforeFirst : pos - 1; }

double fx(ASFixed f) { return f / 65536.0; }

ASFixedRect unionRect(const ASFixedRect& a, const ASFixedRect& b) {
    ASFixedRect r;
    r.left = std::min(a.left, b.left);
    r.bottom = std::min(a.bottom, b.bottom);
    r.right = std::max(a.right, b.right);
    r.top = std::max(a.top, b.top);
    return r;
}

ASFixedRect norm(const ASFixedRect& r) {
    ASFixedRect n;
    n.left = std::min(r.left, r.right);
    n.right = std::max(r.left, r.right);
    n.bottom = std::min(r.bottom, r.top);
    n.top = std::max(r.bottom, r.top);
    return n;
}

struct TextRun {
    std::string text;
    double size = 0;
};

// Text of a PDEText as printable characters. Bytes are in the font's encoding,
// which matches ASCII for most Latin fonts; other bytes become spaces.
TextRun readPdeText(PDEText text, size_t limit) {
    TextRun out;
    ASInt32 runs = 0;
    if (guarded([&] { runs = PDETextGetNumRuns(text); })) return out;
    for (ASInt32 r = 0; r < runs && out.text.size() < limit; ++r) {
        ASInt32 n = 0;
        if (guarded([&] { n = PDETextGetText(text, kPDETextRun, r, nullptr); }) || n <= 0 || n > 8192) continue;
        std::vector<ASUns8> buf(static_cast<size_t>(n) + 1, 0);
        ASUns8* raw = buf.data();
        if (guarded([&] { PDETextGetText(text, kPDETextRun, r, raw); })) continue;
        if (!out.text.empty() && out.text.back() != ' ') out.text += ' ';
        for (ASInt32 i = 0; i < n && out.text.size() < limit; ++i) {
            unsigned char c = buf[static_cast<size_t>(i)];
            out.text += (c >= 32 && c < 127) ? static_cast<char>(c) : ' ';
        }
        PDETextState st{};
        ASFixedMatrix m{};
        if (!guarded([&] {
                PDETextGetTextState(text, kPDETextRun, r, &st, sizeof st);
                PDETextGetTextMatrix(text, kPDETextRun, r, &m);
            })) {
            double scale = std::sqrt(fx(m.c) * fx(m.c) + fx(m.d) * fx(m.d));
            double size = fx(st.fontSize) * (scale > 0 ? scale : 1);
            out.size = std::max(out.size, size);
        }
    }
    return out;
}

bool contentHasMcid(PDEContent c, int depth) {
    if (depth > 16) return false;
    ASInt32 n = 0;
    if (guarded([&] { n = PDEContentGetNumElems(c); })) return false;
    for (ASInt32 i = 0; i < n; ++i) {
        PDEElement el = nullptr;
        ASInt32 type = 0;
        if (guarded([&] {
                el = PDEContentGetElem(c, i);
                type = PDEObjectGetType(reinterpret_cast<PDEObject>(el));
            }))
            continue;
        PDEContent inner = nullptr;
        if (type == kPDEContainer) {
            CosObj dict = CosNewNull();
            ASBool isInline = false, has = false, mc = false;
            guarded([&] {
                has = PDEContainerGetDict(reinterpret_cast<PDEContainer>(el), &dict, &isInline);
                mc = has && CosObjGetType(dict) == CosDict && CosDictKnown(dict, kMCID());
                inner = PDEContainerGetContent(reinterpret_cast<PDEContainer>(el));
            });
            if (mc) return true;
        } else if (type == kPDEGroup) {
            guarded([&] { inner = PDEGroupGetContent(reinterpret_cast<PDEGroup>(el)); });
        }
        if (inner && contentHasMcid(inner, depth + 1)) return true;
    }
    return false;
}

struct UntaggedItem {
    std::vector<ASInt32> path;
    const char* kind;
    ASFixedRect box;
    std::string text;
};

void walkUntagged(PDEContent c, std::vector<ASInt32>& path, std::vector<UntaggedItem>& out, int depth) {
    if (depth > 24 || out.size() >= 400) return;
    ASInt32 n = 0;
    if (guarded([&] { n = PDEContentGetNumElems(c); })) return;
    for (ASInt32 i = 0; i < n && out.size() < 400; ++i) {
        PDEElement el = nullptr;
        ASInt32 type = 0;
        if (guarded([&] {
                el = PDEContentGetElem(c, i);
                type = PDEObjectGetType(reinterpret_cast<PDEObject>(el));
            }))
            continue;
        if (type == kPDEContainer) {
            ASAtom tag = ASAtomNull;
            CosObj dict = CosNewNull();
            ASBool isInline = false, has = false, mc = false;
            PDEContent inner = nullptr;
            guarded([&] {
                tag = PDEContainerGetMCTag(reinterpret_cast<PDEContainer>(el));
                has = PDEContainerGetDict(reinterpret_cast<PDEContainer>(el), &dict, &isInline);
                mc = has && CosObjGetType(dict) == CosDict && CosDictKnown(dict, kMCID());
                inner = PDEContainerGetContent(reinterpret_cast<PDEContainer>(el));
            });
            if (tag == kArtifact() || mc || !inner) continue;
            path.push_back(i);
            walkUntagged(inner, path, out, depth + 1);
            path.pop_back();
            continue;
        }
        if (type == kPDEGroup) {
            PDEContent inner = nullptr;
            guarded([&] { inner = PDEGroupGetContent(reinterpret_cast<PDEGroup>(el)); });
            if (!inner) continue;
            path.push_back(i);
            walkUntagged(inner, path, out, depth + 1);
            path.pop_back();
            continue;
        }
        if (type == kPDEForm) {
            PDEContent inner = nullptr;
            guarded([&] { inner = PDEFormGetContent(reinterpret_cast<PDEForm>(el)); });
            bool tagged = inner && contentHasMcid(inner, 0);
            if (inner) guarded([&] { PDERelease(reinterpret_cast<PDEObject>(inner)); });
            if (tagged) continue;
        }
        UntaggedItem item;
        item.path = path;
        item.path.push_back(i);
        item.kind = type == kPDEText ? "text" : type == kPDEPath ? "path" : type == kPDEImage ? "image"
                  : type == kPDEForm ? "form" : type == kPDEShading ? "shading" : "other";
        ASFixedRect box{};
        guarded([&] { PDEElementGetBBox(el, &box); });
        item.box = norm(box);
        if (type == kPDEText) item.text = readPdeText(reinterpret_cast<PDEText>(el), 80).text;
        if (type == kPDEPath || type == kPDEShading) {
            // Zero-area paths (clip-only, invisible) are not worth showing.
            if (item.box.right - item.box.left <= 0 && item.box.top - item.box.bottom <= 0) continue;
        }
        out.push_back(std::move(item));
    }
}

struct McInfo {
    std::string text;
    double size = 0;
    ASFixedRect box{};
    bool hasBox = false;
};

void collectText(PDEContent c, McInfo& info, int depth) {
    if (depth > 16 || info.text.size() > 400) return;
    ASInt32 n = 0;
    if (guarded([&] { n = PDEContentGetNumElems(c); })) return;
    for (ASInt32 i = 0; i < n; ++i) {
        PDEElement el = nullptr;
        ASInt32 type = 0;
        if (guarded([&] {
                el = PDEContentGetElem(c, i);
                type = PDEObjectGetType(reinterpret_cast<PDEObject>(el));
            }))
            continue;
        if (type == kPDEText) {
            TextRun run = readPdeText(reinterpret_cast<PDEText>(el), 400 - info.text.size());
            if (!run.text.empty()) {
                if (!info.text.empty()) info.text += ' ';
                info.text += run.text;
            }
            info.size = std::max(info.size, run.size);
        } else {
            PDEContent inner = nullptr;
            if (type == kPDEContainer) guarded([&] { inner = PDEContainerGetContent(reinterpret_cast<PDEContainer>(el)); });
            else if (type == kPDEGroup) guarded([&] { inner = PDEGroupGetContent(reinterpret_cast<PDEGroup>(el)); });
            if (inner) collectText(inner, info, depth + 1);
        }
    }
}

void walkTagged(PDEContent c, std::map<ASInt32, McInfo>& out, int depth) {
    if (depth > 24) return;
    ASInt32 n = 0;
    if (guarded([&] { n = PDEContentGetNumElems(c); })) return;
    for (ASInt32 i = 0; i < n; ++i) {
        PDEElement el = nullptr;
        ASInt32 type = 0;
        if (guarded([&] {
                el = PDEContentGetElem(c, i);
                type = PDEObjectGetType(reinterpret_cast<PDEObject>(el));
            }))
            continue;
        PDEContent inner = nullptr;
        if (type == kPDEContainer) {
            ASAtom tag = ASAtomNull;
            CosObj dict = CosNewNull();
            ASBool isInline = false, has = false;
            ASInt32 mcid = -1;
            ASFixedRect box{};
            guarded([&] {
                tag = PDEContainerGetMCTag(reinterpret_cast<PDEContainer>(el));
                has = PDEContainerGetDict(reinterpret_cast<PDEContainer>(el), &dict, &isInline);
                if (has && CosObjGetType(dict) == CosDict && CosDictKnown(dict, kMCID()))
                    mcid = CosIntegerValue(CosDictGet(dict, kMCID()));
                inner = PDEContainerGetContent(reinterpret_cast<PDEContainer>(el));
                PDEElementGetBBox(el, &box);
            });
            if (tag == kArtifact()) continue;
            if (mcid >= 0) {
                McInfo& info = out[mcid];
                if (inner) collectText(inner, info, 0);
                ASFixedRect b = norm(box);
                info.box = info.hasBox ? unionRect(info.box, b) : b;
                info.hasBox = true;
                continue;
            }
        } else if (type == kPDEGroup) {
            guarded([&] { inner = PDEGroupGetContent(reinterpret_cast<PDEGroup>(el)); });
        }
        if (inner) walkTagged(inner, out, depth + 1);
    }
}

ACCB1 ASBool ACCB2 copyEntry(CosObj key, CosObj value, void* client) {
    CosObj* dst = static_cast<CosObj*>(client);
    CosDictPut(*dst, CosNameValue(key), CosObjCopy(value, CosObjGetDoc(*dst), false));
    return true;
}

bool pathLess(const std::vector<ASInt32>& a, const std::vector<ASInt32>& b) {
    return std::lexicographical_compare(a.begin(), a.end(), b.begin(), b.end());
}

}  // namespace

bool findMcContainer(PDEContent content, ASInt32 mcid, std::vector<ASInt32>& path, PDEContainer& found, int depth) {
    if (depth > 32) return false;
    ASInt32 n = 0;
    if (guarded([&] { n = PDEContentGetNumElems(content); })) return false;
    for (ASInt32 i = 0; i < n; ++i) {
        PDEElement el = nullptr;
        ASInt32 type = 0;
        if (guarded([&] {
                el = PDEContentGetElem(content, i);
                type = PDEObjectGetType(reinterpret_cast<PDEObject>(el));
            }))
            continue;
        PDEContent inner = nullptr;
        if (type == kPDEContainer) {
            PDEContainer c = reinterpret_cast<PDEContainer>(el);
            CosObj dict = CosNewNull();
            ASBool isInline = false, has = false;
            ASInt32 id = -1;
            guarded([&] {
                has = PDEContainerGetDict(c, &dict, &isInline);
                if (has && CosObjGetType(dict) == CosDict && CosDictKnown(dict, kMCID()))
                    id = CosIntegerValue(CosDictGet(dict, kMCID()));
                inner = PDEContainerGetContent(c);
            });
            if (id == mcid) {
                path.push_back(i);
                found = c;
                return true;
            }
        } else if (type == kPDEGroup) {
            guarded([&] { inner = PDEGroupGetContent(reinterpret_cast<PDEGroup>(el)); });
        }
        if (inner) {
            path.push_back(i);
            if (findMcContainer(inner, mcid, path, found, depth + 1)) return true;
            path.pop_back();
        }
    }
    return false;
}

PDEElement elementAtPath(PDEContent root, const std::vector<ASInt32>& path, PDEContent* parentOut) {
    PDEContent cur = root;
    PDEElement el = nullptr;
    for (size_t d = 0; d < path.size(); ++d) {
        ASInt32 n = 0, type = 0;
        if (guarded([&] { n = PDEContentGetNumElems(cur); }) || path[d] < 0 || path[d] >= n) return nullptr;
        ASInt32 idx = path[d];
        if (guarded([&] {
                el = PDEContentGetElem(cur, idx);
                type = PDEObjectGetType(reinterpret_cast<PDEObject>(el));
            }))
            return nullptr;
        if (d + 1 == path.size()) break;
        PDEContent next = nullptr;
        if (type == kPDEContainer) guarded([&] { next = PDEContainerGetContent(reinterpret_cast<PDEContainer>(el)); });
        else if (type == kPDEGroup) guarded([&] { next = PDEGroupGetContent(reinterpret_cast<PDEGroup>(el)); });
        if (!next) return nullptr;
        cur = next;
    }
    if (parentOut) *parentOut = cur;
    return el;
}

// ---------- helpers ----------

std::string StructTree::cosText(CosObj s) {
    CosType t = CosNull;
    guarded([&] { t = CosObjGetType(s); });
    if (t != CosString) return std::string();
    ASTCount n = 0;
    const char* p = nullptr;
    if (guarded([&] { p = CosStringValue(s, &n); }) || !p || n <= 0) return std::string();
    const auto* b = reinterpret_cast<const unsigned char*>(p);
    if (n >= 2 && b[0] == 0xFE && b[1] == 0xFF) {
        std::u16string u;
        for (ASTCount i = 2; i + 1 < n; i += 2) u += static_cast<char16_t>((b[i] << 8) | b[i + 1]);
        return utf::utf16ToUtf8(u);
    }
    std::u16string u;
    for (ASTCount i = 0; i < n; ++i) u += static_cast<char16_t>(b[i]);
    return utf::utf16ToUtf8(u);
}

CosObj StructTree::makeCosText(const std::string& utf8) {
    std::u16string u = utf::utf8ToUtf16(utf8);
    std::string bytes("\xFE\xFF", 2);
    for (char16_t c : u) {
        bytes += static_cast<char>(c >> 8);
        bytes += static_cast<char>(c & 0xFF);
    }
    CosObj s = CosNewNull();
    const char* data = bytes.data();
    ASTArraySize len = static_cast<ASTArraySize>(bytes.size());
    guarded([&] { s = CosNewString(cosDoc_, false, data, len); });
    return s;
}

std::vector<StructTree::Kid> StructTree::kidsOf(PDSElement el) {
    std::vector<Kid> kids;
    ASInt32 n = 0;
    guarded([&] { n = PDSElementGetNumKids(el); });
    for (ASInt32 i = 0; i < n; ++i) {
        CosObj kid = CosNewNull(), page = CosNewNull();
        PDSMCInfo info{};
        info.size = sizeof(PDSMCInfo);
        ASAtom kind = ASAtomNull;
        if (guarded([&] { kind = PDSElementGetKidWithMCInfo(el, i, &kid, &info, nullptr, &page); })) continue;
        Kid k{Kid::Other, kid, -1, page, i};
        if (kind == kStructElem()) k.kind = Kid::Elem;
        else if (kind == kMC()) { k.kind = Kid::MC; k.mcid = info.mcid; }
        else if (kind == kOBJR()) k.kind = Kid::Obj;
        kids.push_back(k);
    }
    return kids;
}

ASInt32 StructTree::indexIn(bool isRoot, PDSElement container, PDSElement target) {
    ASInt32 n = countKids(isRoot, container);
    for (ASInt32 i = 0; i < n; ++i) {
        CosObj kid = CosNewNull();
        ASAtom kind = kStructElem();
        ASBool same = false;
        guarded([&] {
            if (isRoot) PDSTreeRootGetKid(root_, i, &kid);
            else kind = PDSElementGetKid(container, i, &kid, nullptr, nullptr);
            if (kind == kStructElem()) same = CosObjEqual(kid, target);
        });
        if (same) return i;
    }
    return -1;
}

ASInt32 StructTree::countKids(bool isRoot, PDSElement container) {
    ASInt32 n = 0;
    guarded([&] { n = isRoot ? PDSTreeRootGetNumKids(root_) : PDSElementGetNumKids(container); });
    return n;
}

bool StructTree::parentOf(PDSElement el, PDSElement& parent, bool& isRoot, ASInt32& index) {
    ASBool root = false;
    if (guarded([&] { PDSElementGetParent(el, &parent, &root); })) return false;
    isRoot = root;
    index = indexIn(isRoot, parent, el);
    return index >= 0;
}

ASInt32 StructTree::insertElemAt(bool isRoot, PDSElement container, PDSElement el, ASInt32 pos) {
    ASInt32 after = insertAfterFor(pos);
    PDSTreeRoot root = root_;
    return guarded([&] {
        if (isRoot) PDSTreeRootInsertKid(root, el, after);
        else PDSElementInsertKid(container, el, after);
        CosDictPut(el, kP(), isRoot ? root : container);
    });
}

ASInt32 StructTree::removeFromParent(PDSElement el) {
    PDSElement parent;
    ASBool isRoot = false;
    ASInt32 e = guarded([&] { PDSElementGetParent(el, &parent, &isRoot); });
    if (e) return e;
    PDSTreeRoot root = root_;
    return guarded([&] {
        if (isRoot) PDSTreeRootRemoveKid(root, el);
        else PDSElementRemoveKid(parent, el);
    });
}

bool StructTree::openPage(ASInt32 n, PageContent& pc) {
    PDPage pg = nullptr;
    PDEContent c = nullptr;
    CosObj po = CosNewNull();
    PDDoc pd = pdDoc_;
    ASInt32 e = guarded([&] {
        pg = PDDocAcquirePage(pd, n);
        po = PDPageGetCosObj(pg);
        c = PDPageAcquirePDEContent(pg, gExtensionID);
    });
    if (e) {
        log::error("open page " + std::to_string(n) + ": " + errorString(e));
        if (pg) guarded([&] { PDPageRelease(pg); });
        return false;
    }
    pc.number = n;
    pc.page = pg;
    pc.content = c;
    pc.pageObj = po;
    pc.changed = false;
    return true;
}

ASInt32 StructTree::closePage(PageContent& pc) {
    ASInt32 e = 0;
    PDPage pg = pc.page;
    if (pc.changed && pg) e = guarded([&] { PDPageSetPDEContentCanRaise(pg, gExtensionID); });
    if (e) log::error("write page " + std::to_string(pc.number) + ": " + errorString(e));
    if (pc.content) guarded([&] { PDPageReleasePDEContent(pg, gExtensionID); });
    if (pg) guarded([&] { PDPageRelease(pg); });
    pageBoxes_.erase(pc.number);
    pc = PageContent{};
    return e;
}

PageContent* StructTree::pageFor(std::map<ASInt32, PageContent>& open, ASInt32 n) {
    auto it = open.find(n);
    if (it != open.end()) return &it->second;
    PageContent pc;
    if (!openPage(n, pc)) return nullptr;
    return &(open[n] = pc);
}

ASInt32 StructTree::closeAll(std::map<ASInt32, PageContent>& open) {
    ASInt32 first = 0;
    for (auto& [n, pc] : open) {
        ASInt32 e = closePage(pc);
        if (e && !first) first = e;
    }
    open.clear();
    return first;
}

// ---------- structure edits ----------

bool StructTree::createElement(const std::string& type, CosID parentId, CosID beforeId, const std::vector<CosID>& ids,
                               CosID& outId, std::string& err) {
    if (!validTag(type)) { err = "Invalid tag name"; return false; }
    if (!hasRoot_) { err = "Document is not tagged"; return false; }
    bool toRoot = parentId == 0;
    PDSElement parent{}, before{};
    if (!toRoot && !resolve(parentId, parent)) { err = "Parent tag not found"; return false; }
    ASInt32 pos;
    if (beforeId) {
        if (!resolve(beforeId, before)) { err = "Sibling tag not found"; return false; }
        pos = indexIn(toRoot, parent, before);
        if (pos < 0) { err = "Sibling is not a child of the parent"; return false; }
    } else {
        pos = countKids(toRoot, parent);
    }
    PDSElement el;
    PDDoc pd = pdDoc_;
    ASAtom t = ASAtomFromString(type.c_str());
    ASInt32 e = guarded([&] {
        PDSElementCreate(pd, &el);
        PDSElementSetType(el, t);
    });
    if (e) { err = errorString(e); return false; }
    e = insertElemAt(toRoot, parent, el, pos);
    if (e) { err = errorString(e); return false; }
    CosID newId = 0;
    guarded([&] { newId = CosObjGetID(el); });
    for (CosID id : ids)
        if (!moveTo(id, newId, 0, err)) return false;
    outId = newId;
    markDirty();
    return true;
}

bool StructTree::removeEmpty(CosID id, std::string& err) {
    PDSElement el;
    if (!resolve(id, el)) { err = "Tag not found"; return false; }
    if (!kidsOf(el).empty()) { err = "Only empty tags can be deleted; use Unwrap to keep the content"; return false; }
    ASInt32 e = removeFromParent(el);
    if (e) { err = errorString(e); return false; }
    markDirty();
    return true;
}

bool StructTree::unwrap(CosID id, std::string& err) {
    PDSElement el, parent;
    if (!resolve(id, el)) { err = "Tag not found"; return false; }
    bool isRoot = false;
    ASInt32 index = 0;
    if (!parentOf(el, parent, isRoot, index)) { err = "Parent not found"; return false; }
    std::vector<Kid> kids = kidsOf(el);
    for (const Kid& k : kids) {
        if (isRoot && k.kind != Kid::Elem) { err = "A top-level tag that holds content can't be unwrapped"; return false; }
        if (k.kind == Kid::Other) { err = "Tag has an unsupported kid"; return false; }
    }
    std::map<ASInt32, PageContent> open;
    ASInt32 pos = index;
    bool ok = true;
    for (const Kid& k : kids) {
        ASInt32 e = 0;
        if (k.kind == Kid::Elem) {
            PDSElement kid = k.obj;
            e = guarded([&] { PDSElementRemoveKid(el, kid); });
            if (!e) e = insertElemAt(isRoot, parent, kid, pos);
        } else if (k.kind == Kid::Obj) {
            CosObj page = k.page, obj = k.obj;
            ASInt32 after = insertAfterFor(pos);
            CosObj target = CosNewNull();
            guarded([&] { target = CosDictGet(obj, ASAtomFromString("Obj")); });
            e = guarded([&] {
                PDSElementRemoveKidOBJ(el, obj);
                PDSElementInsertOBJAsKid(parent, page, target, after);
            });
        } else {
            ASInt32 pn = pageNumberOf(k.page);
            PageContent* pc = pn >= 0 ? pageFor(open, pn) : nullptr;
            std::vector<ASInt32> path;
            PDEContainer cont = nullptr;
            if (!pc || !findMcContainer(pc->content, k.mcid, path, cont)) { err = "Marked content not found on the page"; ok = false; break; }
            CosObj pageObj = pc->pageObj;
            ASInt32 after = insertAfterFor(pos);
            e = guarded([&] {
                PDSElementRemoveKidMC(el, pageObj, cont);
                PDSElementInsertMCAsKid(parent, pageObj, cont, after);
            });
            pc->changed = true;
        }
        if (e) { err = errorString(e); ok = false; break; }
        ++pos;
    }
    if (ok) {
        ASInt32 e = removeFromParent(el);
        if (e) { err = errorString(e); ok = false; }
    }
    ASInt32 ce = closeAll(open);
    if (ok && ce) { err = errorString(ce); ok = false; }
    markDirty();
    return ok;
}

bool StructTree::merge(const std::vector<CosID>& ids, std::string& err) {
    if (ids.size() < 2) { err = "Select two or more tags to merge"; return false; }
    PDSElement first;
    if (!resolve(ids[0], first)) { err = "Tag not found"; return false; }
    std::map<ASInt32, PageContent> open;
    bool ok = true;
    for (size_t i = 1; i < ids.size() && ok; ++i) {
        PDSElement other;
        if (!resolve(ids[i], other)) { err = "Tag not found"; ok = false; break; }
        for (const Kid& k : kidsOf(other)) {
            ASInt32 e = 0;
            if (k.kind == Kid::Elem) {
                PDSElement kid = k.obj;
                ASInt32 n = countKids(false, first);
                e = guarded([&] { PDSElementRemoveKid(other, kid); });
                if (!e) e = insertElemAt(false, first, kid, n);
            } else if (k.kind == Kid::Obj) {
                CosObj page = k.page, obj = k.obj;
                CosObj target = CosNewNull();
                guarded([&] { target = CosDictGet(obj, ASAtomFromString("Obj")); });
                e = guarded([&] {
                    PDSElementRemoveKidOBJ(other, obj);
                    PDSElementInsertOBJAsKid(first, page, target, kPDSAfterLast);
                });
            } else if (k.kind == Kid::MC) {
                ASInt32 pn = pageNumberOf(k.page);
                PageContent* pc = pn >= 0 ? pageFor(open, pn) : nullptr;
                std::vector<ASInt32> path;
                PDEContainer cont = nullptr;
                if (!pc || !findMcContainer(pc->content, k.mcid, path, cont)) { err = "Marked content not found on the page"; ok = false; break; }
                CosObj pageObj = pc->pageObj;
                e = guarded([&] {
                    PDSElementRemoveKidMC(other, pageObj, cont);
                    PDSElementInsertMCAsKid(first, pageObj, cont, kPDSAfterLast);
                });
                pc->changed = true;
            }
            if (e) { err = errorString(e); ok = false; break; }
        }
        if (ok) {
            ASInt32 e = removeFromParent(other);
            if (e) { err = errorString(e); ok = false; }
        }
    }
    ASInt32 ce = closeAll(open);
    if (ok && ce) { err = errorString(ce); ok = false; }
    markDirty();
    return ok;
}

bool StructTree::artifact(const std::vector<CosID>& ids, const std::string& subtype, int& token, std::string& err) {
    if (ids.empty()) { err = "Select a tag first"; return false; }
    std::vector<ArtifactUndo> undos;
    std::map<ASInt32, PageContent> open;
    bool ok = true;
    for (CosID id : ids) {
        PDSElement top, parent;
        if (!resolve(id, top)) { err = "Tag not found"; ok = false; break; }
        ArtifactUndo u;
        u.top = id;
        bool isRoot = false;
        if (!parentOf(top, parent, isRoot, u.index)) { err = "Parent not found"; ok = false; break; }
        if (!isRoot) guarded([&] { u.parent = CosObjGetID(parent); });

        std::vector<PDSElement> stack{top};
        while (!stack.empty() && ok) {
            PDSElement el = stack.back();
            stack.pop_back();
            CosID elId = 0;
            guarded([&] { elId = CosObjGetID(el); });
            std::vector<Kid> kids = kidsOf(el);
            for (const Kid& k : kids)
                if (k.kind == Kid::Obj) { err = "Links and form fields can't be artifacts; untag the annotation instead"; ok = false; }
            if (!ok) break;
            for (const Kid& k : kids)
                if (k.kind == Kid::Elem) stack.push_back(k.obj);
            // Highest index first so the remaining kid indices stay valid.
            for (auto it = kids.rbegin(); it != kids.rend() && ok; ++it) {
                if (it->kind != Kid::MC) continue;
                ASInt32 pn = pageNumberOf(it->page);
                PageContent* pc = pn >= 0 ? pageFor(open, pn) : nullptr;
                ArtifactUndo::Mc rec{elId, pn, {}, ASAtomNull, CosNewNull(), false, it->index};
                PDEContainer cont = nullptr;
                if (!pc || !findMcContainer(pc->content, it->mcid, rec.path, cont)) { err = "Marked content not found on the page"; ok = false; break; }
                CosObj dict = CosNewNull();
                ASBool isInline = false, has = false;
                CosDoc cd = cosDoc_;
                CosObj pageObj = pc->pageObj;
                const char* sub = subtype.c_str();
                bool withSub = !subtype.empty();
                ASInt32 e = guarded([&] {
                    rec.tag = PDEContainerGetMCTag(cont);
                    has = PDEContainerGetDict(cont, &dict, &isInline);
                    rec.hadDict = has && CosObjGetType(dict) == CosDict;
                    if (rec.hadDict) {
                        rec.dictCopy = CosNewDict(cd, true, 4);
                        CosObjEnum(dict, &copyEntry, &rec.dictCopy);
                    }
                    PDSElementRemoveKidMC(el, pageObj, cont);
                    PDEContainerSetMCTag(cont, kArtifact());
                    CosObj props = CosNewDict(cd, false, 1);
                    if (withSub) CosDictPut(props, kType(), CosNewName(cd, false, ASAtomFromString(sub)));
                    PDEContainerSetDict(cont, &props, true);
                });
                if (e) { err = errorString(e); ok = false; break; }
                pc->changed = true;
                u.mcs.push_back(rec);
            }
        }
        if (!ok) break;
        ASInt32 e = removeFromParent(top);
        if (e) { err = errorString(e); ok = false; break; }
        std::reverse(u.mcs.begin(), u.mcs.end());
        undos.push_back(std::move(u));
    }
    ASInt32 ce = closeAll(open);
    if (ok && ce) { err = errorString(ce); ok = false; }
    markDirty();
    if (!undos.empty()) {
        token = nextToken_++;
        artifactUndo_[token] = std::move(undos);
    }
    return ok;
}

bool StructTree::undoArtifact(int token, std::string& err) {
    auto found = artifactUndo_.find(token);
    if (found == artifactUndo_.end()) { err = "Nothing to undo for this artifact"; return false; }
    std::vector<ArtifactUndo>& list = found->second;
    std::map<ASInt32, PageContent> open;
    bool ok = true;
    while (!list.empty() && ok) {
        ArtifactUndo& u = list.back();
        PDSElement top, parent{};
        if (!resolve(u.top, top)) { err = "Tag no longer exists"; ok = false; break; }
        bool toRoot = u.parent == 0;
        if (!toRoot && !resolve(u.parent, parent)) { err = "Parent tag no longer exists"; ok = false; break; }
        ASInt32 e = insertElemAt(toRoot, parent, top, u.index);
        if (e) { err = errorString(e); ok = false; break; }
        // Lowest kid index first per element rebuilds the original order.
        std::stable_sort(u.mcs.begin(), u.mcs.end(), [](const ArtifactUndo::Mc& a, const ArtifactUndo::Mc& b) {
            return a.elem == b.elem ? a.kidIndex < b.kidIndex : a.elem < b.elem;
        });
        for (const ArtifactUndo::Mc& m : u.mcs) {
            PDSElement el;
            if (!resolve(m.elem, el)) continue;
            PageContent* pc = pageFor(open, m.page);
            if (!pc) { err = "Page not available"; ok = false; break; }
            PDEElement hit = elementAtPath(pc->content, m.path, nullptr);
            if (!hit) { err = "Page content changed since the artifact was made"; ok = false; break; }
            PDEContainer cont = reinterpret_cast<PDEContainer>(hit);
            CosDoc cd = cosDoc_;
            CosObj pageObj = pc->pageObj;
            ASInt32 after = insertAfterFor(m.kidIndex);
            const ArtifactUndo::Mc* rec = &m;
            e = guarded([&] {
                PDEContainerSetMCTag(cont, rec->tag);
                CosObj props = rec->hadDict ? CosObjCopy(rec->dictCopy, cd, false) : CosNewDict(cd, false, 1);
                if (CosDictKnown(props, kMCID())) CosDictRemove(props, kMCID());
                PDEContainerSetDict(cont, &props, true);
                PDSElementInsertMCAsKid(el, pageObj, cont, after);
            });
            if (e) { err = errorString(e); ok = false; break; }
            pc->changed = true;
        }
        if (ok) list.pop_back();
    }
    if (list.empty()) artifactUndo_.erase(found);
    ASInt32 ce = closeAll(open);
    if (ok && ce) { err = errorString(ce); ok = false; }
    markDirty();
    return ok;
}

bool StructTree::setAttr(CosID id, const std::string& key, const std::string& value, std::string& err) {
    PDSElement el;
    if (!resolve(id, el)) { err = "Tag not found"; return false; }
    if (key != "Scope" && key != "RowSpan" && key != "ColSpan" && key != "Summary") { err = "Unsupported attribute " + key; return false; }
    if (key == "Scope" && !value.empty() && value != "Row" && value != "Column" && value != "Both") { err = "Scope must be Row, Column or Both"; return false; }
    int span = 0;
    if ((key == "RowSpan" || key == "ColSpan") && !value.empty()) {
        span = std::atoi(value.c_str());
        if (span < 1 || span > 1000) { err = "Span must be a number from 1"; return false; }
    }
    CosObj valueObj = CosNewNull();
    bool remove = value.empty() || span == 1;
    if (!remove) {
        if (key == "Summary") valueObj = makeCosText(value);
        else {
            CosDoc cd = cosDoc_;
            ASAtom name = ASAtomFromString(value.c_str());
            guarded([&] { valueObj = span ? CosNewInteger(cd, false, span) : CosNewName(cd, false, name); });
        }
    }
    ASAtom k = ASAtomFromString(key.c_str());
    CosDoc cd = cosDoc_;
    ASInt32 e = guarded([&] {
        CosObj a = CosDictGet(el, kA());
        CosObj table = CosNewNull();
        auto isTable = [&](CosObj d) {
            return CosObjGetType(d) == CosDict && CosDictKnown(d, kO()) && CosNameValue(CosDictGet(d, kO())) == kTable();
        };
        CosType at = CosObjGetType(a);
        if (at == CosDict && isTable(a)) table = a;
        else if (at == CosArray) {
            ASTArraySize n = CosArrayLength(a);
            for (ASTArraySize i = 0; i < n; ++i)
                if (isTable(CosArrayGet(a, i))) { table = CosArrayGet(a, i); break; }
        }
        if (CosObjGetType(table) == CosDict) {
            if (remove) { if (CosDictKnown(table, k)) CosDictRemove(table, k); }
            else CosDictPut(table, k, valueObj);
            return;
        }
        if (remove) return;
        table = CosNewDict(cd, false, 2);
        CosDictPut(table, kO(), CosNewName(cd, false, kTable()));
        CosDictPut(table, k, valueObj);
        if (at == CosNull) CosDictPut(el, kA(), table);
        else if (at == CosArray) CosArrayInsert(a, CosArrayLength(a), table);
        else {
            CosObj arr = CosNewArray(cd, false, 2);
            CosArrayInsert(arr, 0, a);
            CosArrayInsert(arr, 1, table);
            CosDictPut(el, kA(), arr);
        }
    });
    if (e) { err = errorString(e); return false; }
    markDirty();
    return true;
}

void StructTree::writeTableAttrs(json::Writer& out, PDSElement el) {
    std::string scope, summary;
    ASInt32 rs = 0, cs = 0;
    CosObj summaryObj = CosNewNull();
    guarded([&] {
        CosObj a = CosDictGet(el, kA());
        auto read = [&](CosObj d) {
            if (CosObjGetType(d) != CosDict || !CosDictKnown(d, kO()) || CosNameValue(CosDictGet(d, kO())) != kTable()) return;
            CosObj s = CosDictGet(d, ASAtomFromString("Scope"));
            if (CosObjGetType(s) == CosName) scope = ASAtomGetString(CosNameValue(s));
            CosObj r = CosDictGet(d, ASAtomFromString("RowSpan"));
            if (CosObjGetType(r) == CosInteger) rs = CosIntegerValue(r);
            CosObj c = CosDictGet(d, ASAtomFromString("ColSpan"));
            if (CosObjGetType(c) == CosInteger) cs = CosIntegerValue(c);
            CosObj sm = CosDictGet(d, ASAtomFromString("Summary"));
            if (CosObjGetType(sm) == CosString) summaryObj = sm;
        };
        if (CosObjGetType(a) == CosDict) read(a);
        else if (CosObjGetType(a) == CosArray)
            for (ASTArraySize i = 0; i < CosArrayLength(a); ++i) read(CosArrayGet(a, i));
    });
    summary = cosText(summaryObj);
    if (!scope.empty()) out.key("sc").value(scope);
    if (rs > 1) out.key("rs").value(rs);
    if (cs > 1) out.key("cs").value(cs);
    if (!summary.empty()) out.key("sum").value(summary);
}

// ---------- page content ----------

void StructTree::writeUntagged(json::Writer& out, ASInt32 page) {
    PageContent pc;
    out.beginArray();
    if (!openPage(page, pc)) {
        out.endArray();
        return;
    }
    std::vector<UntaggedItem> items;
    std::vector<ASInt32> path;
    walkUntagged(pc.content, path, items, 0);
    ASFixedRect crop{};
    PDPage pg = pc.page;
    guarded([&] { PDPageGetCropBox(pg, &crop); });
    crop = norm(crop);
    double w = fx(crop.right - crop.left), h = fx(crop.top - crop.bottom);
    for (const UntaggedItem& it : items) {
        out.beginObject();
        out.key("path").beginArray();
        for (ASInt32 i : it.path) out.value(static_cast<int64_t>(i));
        out.endArray();
        out.key("kind").value(it.kind);
        if (w > 0 && h > 0) {
            out.key("x").value(fx(it.box.left - crop.left) / w).key("y").value(fx(crop.top - it.box.top) / h);
            out.key("w").value(fx(it.box.right - it.box.left) / w).key("h").value(fx(it.box.top - it.box.bottom) / h);
        }
        if (!it.text.empty()) out.key("text").value(it.text);
        out.endObject();
    }
    out.endArray();
    closePage(pc);
}

std::vector<PageRect> StructTree::untaggedRects(ASInt32 page, const std::vector<std::vector<ASInt32>>& paths) {
    std::vector<PageRect> rects;
    PageContent pc;
    if (!openPage(page, pc)) return rects;
    for (const auto& p : paths) {
        PDEElement el = elementAtPath(pc.content, p, nullptr);
        if (!el) continue;
        ASFixedRect box{};
        if (!guarded([&] { PDEElementGetBBox(el, &box); })) rects.push_back({page, norm(box)});
    }
    closePage(pc);
    return rects;
}

bool StructTree::tagContent(ASInt32 page, const std::vector<std::vector<ASInt32>>& paths, const std::string& type, CosID parent,
                            CosID before, CosID& outId, std::string& err) {
    if (paths.empty()) { err = "Nothing selected"; return false; }
    if (parent == 0) { err = "Choose a parent tag for the new content"; return false; }
    if (!createElement(type, parent, before, {}, outId, err)) return false;
    PDSElement el;
    if (!resolve(outId, el)) { err = "New tag not found"; return false; }
    PageContent pc;
    if (!openPage(page, pc)) { err = "Page not available"; return false; }
    std::vector<std::vector<ASInt32>> sorted = paths;
    std::sort(sorted.begin(), sorted.end(), pathLess);
    bool ok = true;
    ASAtom tag = ASAtomFromString(type.c_str());
    for (auto it = sorted.rbegin(); it != sorted.rend(); ++it) {
        PDEContent parentContent = nullptr;
        PDEElement target = elementAtPath(pc.content, *it, &parentContent);
        if (!target || !parentContent) { err = "Content moved; reload the page list"; ok = false; break; }
        ASInt32 index = it->back();
        CosObj pageObj = pc.pageObj;
        ASInt32 e = guarded([&] {
            PDEContainer cont = PDEContainerCreate(tag, nullptr, false);
            PDEContent inner = PDEContentCreate();
            PDEContentAddElem(inner, kPDEBeforeFirst, target);
            PDEContainerSetContent(cont, inner);
            PDERelease(reinterpret_cast<PDEObject>(inner));
            PDEContentRemoveElem(parentContent, index);
            PDEContentAddElem(parentContent, index - 1, reinterpret_cast<PDEElement>(cont));
            PDSElementInsertMCAsKid(el, pageObj, cont, kPDSBeforeFirst);
            PDERelease(reinterpret_cast<PDEObject>(cont));
        });
        if (e) { err = errorString(e); ok = false; break; }
        pc.changed = true;
    }
    ASInt32 ce = closePage(pc);
    if (ok && ce) { err = errorString(ce); ok = false; }
    markDirty();
    return ok;
}

bool StructTree::artifactContent(ASInt32 page, const std::vector<std::vector<ASInt32>>& paths, const std::string& subtype,
                                 std::string& err) {
    if (paths.empty()) { err = "Nothing selected"; return false; }
    PageContent pc;
    if (!openPage(page, pc)) { err = "Page not available"; return false; }
    std::vector<std::vector<ASInt32>> sorted = paths;
    std::sort(sorted.begin(), sorted.end(), pathLess);
    bool ok = true;
    CosDoc cd = cosDoc_;
    ASAtom sub = subtype.empty() ? ASAtomNull : ASAtomFromString(subtype.c_str());
    for (auto it = sorted.rbegin(); it != sorted.rend(); ++it) {
        PDEContent parentContent = nullptr;
        PDEElement target = elementAtPath(pc.content, *it, &parentContent);
        if (!target || !parentContent) { err = "Content moved; reload the page list"; ok = false; break; }
        ASInt32 index = it->back();
        ASInt32 e = guarded([&] {
            CosObj props = CosNewDict(cd, false, 1);
            if (sub != ASAtomNull) CosDictPut(props, kType(), CosNewName(cd, false, sub));
            PDEContainer cont = PDEContainerCreate(kArtifact(), &props, true);
            PDEContent inner = PDEContentCreate();
            PDEContentAddElem(inner, kPDEBeforeFirst, target);
            PDEContainerSetContent(cont, inner);
            PDERelease(reinterpret_cast<PDEObject>(inner));
            PDEContentRemoveElem(parentContent, index);
            PDEContentAddElem(parentContent, index - 1, reinterpret_cast<PDEElement>(cont));
            PDERelease(reinterpret_cast<PDEObject>(cont));
        });
        if (e) { err = errorString(e); ok = false; break; }
        pc.changed = true;
    }
    ASInt32 ce = closePage(pc);
    if (ok && ce) { err = errorString(ce); ok = false; }
    markDirty();
    return ok;
}

void StructTree::writeContentInfo(json::Writer& out, ASInt32 firstPage, ASInt32 lastPage) {
    struct Agg {
        ASInt32 page;
        std::string text;
        double size;
        ASFixedRect box;
        double w, h;
        ASFixedRect crop;
    };
    std::map<CosID, Agg> byElem;
    std::vector<CosID> order;
    ASInt32 pages = 0;
    PDDoc pd = pdDoc_;
    guarded([&] { pages = PDDocGetNumPages(pd); });
    lastPage = std::min(lastPage, pages - 1);
    for (ASInt32 p = std::max(0, firstPage); p <= lastPage; ++p) {
        PageContent pc;
        if (!openPage(p, pc)) continue;
        std::map<ASInt32, McInfo> mcs;
        walkTagged(pc.content, mcs, 0);
        ASFixedRect crop{};
        PDPage pg = pc.page;
        guarded([&] { PDPageGetCropBox(pg, &crop); });
        crop = norm(crop);
        for (auto& [mcid, info] : mcs) {
            PDSElement parent;
            ASBool found = false;
            CosID id = 0;
            CosObj pageObj = pc.pageObj;
            ASInt32 m = mcid;
            guarded([&] {
                found = PDSMCIDGetParent(m, pageObj, &parent);
                if (found) id = CosObjGetID(parent);
            });
            if (!found) continue;
            auto it = byElem.find(id);
            if (it == byElem.end()) {
                byElem[id] = Agg{p, info.text, info.size, info.box, 0, 0, crop};
                order.push_back(id);
            } else if (it->second.page == p) {
                Agg& a = it->second;
                if (!info.text.empty() && a.text.size() < 400) a.text += (a.text.empty() ? "" : " ") + info.text;
                a.size = std::max(a.size, info.size);
                if (info.hasBox) a.box = unionRect(a.box, info.box);
            }
        }
        closePage(pc);
    }
    out.beginArray();
    for (CosID id : order) {
        const Agg& a = byElem[id];
        double w = fx(a.crop.right - a.crop.left), h = fx(a.crop.top - a.crop.bottom);
        out.beginObject().key("id").value(static_cast<int64_t>(id)).key("pg").value(static_cast<int64_t>(a.page));
        out.key("tx").value(a.text.substr(0, 400)).key("fs").value(std::round(a.size * 10) / 10);
        if (w > 0 && h > 0) {
            out.key("x").value(fx(a.box.left - a.crop.left) / w).key("y").value(fx(a.crop.top - a.box.top) / h);
            out.key("w").value(fx(a.box.right - a.box.left) / w).key("h").value(fx(a.box.top - a.box.bottom) / h);
        }
        out.endObject();
    }
    out.endArray();
}

}  // namespace remediate
