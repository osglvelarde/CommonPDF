#include "StructTree.hpp"

#include "AcroGuard.hpp"
#include "Log.hpp"
#include "remediate/utf.hpp"

#include <algorithm>
#include <cmath>

namespace remediate {

namespace {

ASAtom atom(const char* s) { return ASAtomFromString(s); }

struct Atoms {
    ASAtom structElem = atom("StructElem");
    ASAtom mc = atom("MC");
    ASAtom objr = atom("OBJR");
    ASAtom alt = atom("Alt");
    ASAtom actualText = atom("ActualText");
    ASAtom e = atom("E");
    ASAtom t = atom("T");
    ASAtom lang = atom("Lang");
    ASAtom p = atom("P");
    ASAtom pg = atom("Pg");
    ASAtom obj = atom("Obj");
    ASAtom rect = atom("Rect");
    ASAtom mcid = atom("MCID");
    ASAtom artifact = atom("Artifact");
};

const Atoms& atoms() {
    static Atoms a;
    return a;
}

double fixedToDouble(ASFixed f) { return f / 65536.0; }

ASFixedRect normalized(const ASFixedRect& r) {
    ASFixedRect n;
    n.left = std::min(r.left, r.right);
    n.right = std::max(r.left, r.right);
    n.bottom = std::min(r.bottom, r.top);
    n.top = std::max(r.bottom, r.top);
    return n;
}

bool validTypeName(const std::string& t) {
    if (t.empty() || t.size() > 64) return false;
    return std::all_of(t.begin(), t.end(), [](char c) {
        return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == ':';
    });
}

bool cosIsDict(CosObj o) {
    CosType t = CosNull;
    guarded([&] { t = CosObjGetType(o); });
    return t == CosDict;
}

void walkContent(PDEContent content, std::vector<McBox>& out, int depth) {
    if (depth > 32) return;
    ASInt32 n = 0;
    if (guarded([&] { n = PDEContentGetNumElems(content); })) return;
    for (ASInt32 i = 0; i < n; ++i) {
        PDEElement el = nullptr;
        ASInt32 type = 0;
        if (guarded([&] {
                el = PDEContentGetElem(content, i);
                type = PDEObjectGetType(reinterpret_cast<PDEObject>(el));
            }))
            continue;
        if (type == kPDEContainer) {
            PDEContainer c = reinterpret_cast<PDEContainer>(el);
            ASAtom tag = ASAtomNull;
            CosObj dict = CosNewNull();
            ASBool isInline = false;
            ASBool hasDict = false;
            ASInt32 mcid = -1;
            ASFixedRect box{};
            PDEContent inner = nullptr;
            guarded([&] {
                tag = PDEContainerGetMCTag(c);
                hasDict = PDEContainerGetDict(c, &dict, &isInline);
                if (hasDict && CosObjGetType(dict) == CosDict && CosDictKnown(dict, atoms().mcid))
                    mcid = CosIntegerValue(CosDictGet(dict, atoms().mcid));
                PDEElementGetBBox(el, &box);
                inner = PDEContainerGetContent(c);
            });
            if (tag == atoms().artifact) continue;
            if (mcid >= 0) {
                ASFixedRect r = normalized(box);
                double area = fixedToDouble(r.right - r.left) * fixedToDouble(r.top - r.bottom);
                out.push_back({mcid, r, area});
            }
            if (inner) walkContent(inner, out, depth + 1);
        } else if (type == kPDEGroup) {
            PDEContent inner = nullptr;
            guarded([&] { inner = PDEGroupGetContent(reinterpret_cast<PDEGroup>(el)); });
            if (inner) walkContent(inner, out, depth + 1);
        }
    }
}

}  // namespace

std::string errorString(ASInt32 err) {
    char buf[512] = {0};
    guarded([&] { ASGetErrorString(err, buf, sizeof buf - 1); });
    return std::string(buf) + " (" + std::to_string(err) + ")";
}

void StructTree::attach(AVDoc avDoc) {
    detach();
    if (!avDoc) return;
    PDDoc pd = nullptr;
    if (guarded([&] { pd = AVDocGetPDDoc(avDoc); })) return;
    attachPD(pd);
    avDoc_ = avDoc;
}

void StructTree::attachPD(PDDoc pd) {
    detach();
    if (!pd) return;
    CosDoc cd = nullptr;
    if (guarded([&] { cd = PDDocGetCosDoc(pd); })) return;
    pdDoc_ = pd;
    cosDoc_ = cd;
    ASBool has = false;
    PDSTreeRoot root;
    ASInt32 err = guarded([&] { has = PDDocGetStructTreeRoot(pd, &root); });
    if (err) log::error("PDDocGetStructTreeRoot: " + errorString(err));
    hasRoot_ = has;
    if (has) {
        root_ = root;
        PDSRoleMap rm;
        ASBool hasRm = false;
        guarded([&] { hasRm = PDSTreeRootGetRoleMap(root, &rm); });
        hasRoleMap_ = hasRm;
        if (hasRm) roleMap_ = rm;
    }
}

void StructTree::detach() {
    avDoc_ = nullptr;
    pdDoc_ = nullptr;
    cosDoc_ = nullptr;
    hasRoot_ = false;
    hasRoleMap_ = false;
    pageIndex_.clear();
    pageBoxes_.clear();
    artifactUndo_.clear();
}

bool StructTree::resolve(CosID id, PDSElement& out) {
    if (!cosDoc_ || id <= 0) return false;
    CosObj obj = CosNewNull();
    if (guarded([&] { obj = CosDocGetObjByID(cosDoc_, id); })) return false;
    if (!cosIsDict(obj)) return false;
    out = obj;
    return true;
}

ASInt32 StructTree::pageNumberOf(CosObj pageObj) {
    if (pageIndex_.empty() && pdDoc_) {
        ASInt32 n = 0;
        guarded([&] { n = PDDocGetNumPages(pdDoc_); });
        for (ASInt32 i = 0; i < n; ++i) {
            CosID pid = 0;
            if (!guarded([&] { pid = CosObjGetID(PDDocGetPageObjByNum(pdDoc_, i)); })) pageIndex_[pid] = i;
        }
    }
    CosID id = 0;
    CosType t = CosNull;
    if (guarded([&] {
            t = CosObjGetType(pageObj);
            if (t != CosNull) id = CosObjGetID(pageObj);
        }))
        return -1;
    auto it = pageIndex_.find(id);
    return it == pageIndex_.end() ? -1 : it->second;
}

std::string StructTree::mappedType(ASAtom type) {
    if (!hasRoleMap_) return std::string();
    ASAtom cur = type;
    for (int hop = 0; hop < 8; ++hop) {
        ASAtom next = ASAtomNull;
        if (guarded([&] { next = PDSRoleMapGetDirectMap(roleMap_, cur); })) break;
        if (next == ASAtomNull || next == cur) break;
        cur = next;
    }
    if (cur == type) return std::string();
    return ASAtomGetString(cur);
}

std::string StructTree::readText(PDSElement el, const char* field) {
    const Atoms& a = atoms();
    std::string f(field);
    ASAtom key = f == "alt" ? a.alt : f == "act" ? a.actualText : f == "ttl" ? a.t : f == "e" ? a.e : a.lang;
    ASBool known = false;
    guarded([&] { known = CosDictKnown(el, key); });
    if (!known) return std::string();

    if (key == a.e) {
        CosObj v = CosNewNull();
        guarded([&] { v = CosDictGet(el, key); });
        return cosText(v);
    }

    if (key == a.lang) {
        ASInt32 n = 0;
        guarded([&] { n = PDSElementGetLanguage(el, nullptr); });
        if (n <= 0 || n > 4096) return std::string();
        std::vector<ASUns8> buf(static_cast<size_t>(n) + 2, 0);
        ASUns8* raw = buf.data();
        if (guarded([&] { PDSElementGetLanguage(el, raw); })) return std::string();
        if (n >= 2 && buf[0] == 0xFE && buf[1] == 0xFF) {
            std::u16string u;
            for (ASInt32 i = 2; i + 1 < n; i += 2) u += static_cast<char16_t>((buf[i] << 8) | buf[i + 1]);
            return utf::utf16ToUtf8(u);
        }
        return std::string(reinterpret_cast<const char*>(raw), static_cast<size_t>(n));
    }

    ASText text = nullptr;
    if (guarded([&] { text = ASTextNew(); })) return std::string();
    ASInt32 err = guarded([&] {
        if (key == a.alt) PDSElementGetAltASText(el, text);
        else if (key == a.actualText) PDSElementGetActualTextASText(el, text);
        else if (key == a.t) PDSElementGetTitleASText(el, text);
    });
    std::string result;
    if (!err) {
        ASUTF16Val* u = nullptr;
        guarded([&] { u = ASTextGetUnicodeCopy(text, kUTF16HostEndian); });
        if (u) {
            size_t len = 0;
            while (u[len]) ++len;
            result = utf::utf16ToUtf8(reinterpret_cast<const char16_t*>(u), len);
            guarded([&] { ASfree(u); });
        }
    }
    guarded([&] { ASTextDestroy(text); });
    return result;
}

void StructTree::writeElement(json::Writer& out, PDSElement el, int depth) {
    const Atoms& a = atoms();
    CosID id = 0;
    ASAtom type = ASAtomNull;
    ASInt32 numKids = 0;
    if (guarded([&] {
            id = CosObjGetID(el);
            type = PDSElementGetType(el);
            numKids = PDSElementGetNumKids(el);
        }))
        return;

    out.beginObject();
    out.key("id").value(static_cast<int64_t>(id));
    const char* typeName = ASAtomGetString(type);
    out.key("t").value(typeName ? typeName : "");
    std::string mapped = mappedType(type);
    if (!mapped.empty()) out.key("s").value(mapped);
    const std::pair<const char*, ASAtom> fields[] = {
        {"alt", a.alt}, {"act", a.actualText}, {"ttl", a.t}, {"lang", a.lang}, {"e", a.e}};
    for (const auto& [name, key] : fields) {
        ASBool known = false;
        guarded([&] { known = CosDictKnown(el, key); });
        if (known) out.key(name).value(readText(el, name));
    }
    writeTableAttrs(out, el);

    int mcCount = 0, objCount = 0;
    ASInt32 firstPage = -1;
    std::vector<CosObj> childElems;
    for (ASInt32 i = 0; i < numKids; ++i) {
        CosObj kid = CosNewNull();
        CosObj page = CosNewNull();
        PDSMCInfo info{};
        info.size = sizeof(PDSMCInfo);
        ASAtom kind = ASAtomNull;
        if (guarded([&] { kind = PDSElementGetKidWithMCInfo(el, i, &kid, &info, nullptr, &page); })) continue;
        if (kind == a.structElem) {
            childElems.push_back(kid);
        } else if (kind == a.mc) {
            ++mcCount;
            if (firstPage < 0) firstPage = pageNumberOf(page);
        } else if (kind == a.objr) {
            ++objCount;
            if (firstPage < 0) firstPage = pageNumberOf(page);
        }
    }
    if (firstPage >= 0) out.key("pg").value(static_cast<int64_t>(firstPage));
    if (mcCount) out.key("mc").value(mcCount);
    if (objCount) out.key("ob").value(objCount);
    if (!childElems.empty()) {
        out.key("k").beginArray();
        if (depth < 200)
            for (CosObj c : childElems) writeElement(out, c, depth + 1);
        out.endArray();
    }
    out.endObject();
}

std::string StructTree::fileName() {
    ASText text = nullptr;
    if (guarded([&] { text = ASTextNew(); })) return std::string();
    ASInt32 err = guarded([&] {
        ASFile file = PDDocGetFile(pdDoc_);
        ASFileSys fs = ASFileGetFileSys(file);
        ASPathName path = ASFileAcquirePathName(file);
        if (path) {
            ASFileSysGetNameFromPathAsASText(fs, path, text);
            ASFileSysReleasePath(fs, path);
        }
    });
    std::string result;
    ASUTF16Val* u = nullptr;
    if (!err) guarded([&] { u = ASTextGetUnicodeCopy(text, kUTF16HostEndian); });
    if (u) {
        size_t len = 0;
        while (u[len]) ++len;
        result = utf::utf16ToUtf8(reinterpret_cast<const char16_t*>(u), len);
        guarded([&] { ASfree(u); });
    }
    guarded([&] { ASTextDestroy(text); });
    return result;
}

std::string StructTree::exportDocument() {
    json::Writer out;
    out.beginObject().key("type").value("doc");
    if (!pdDoc_) {
        out.key("open").value(false).endObject();
        return out.take();
    }
    out.key("open").value(true);

    ASInt32 pages = 0;
    guarded([&] { pages = PDDocGetNumPages(pdDoc_); });
    out.key("pages").value(static_cast<int64_t>(pages));

    out.key("name").value(fileName());
    out.key("tagged").value(hasRoot_);

    if (hasRoot_) {
        ASInt32 n = 0;
        guarded([&] { n = PDSTreeRootGetNumKids(root_); });
        out.key("tree").beginArray();
        for (ASInt32 i = 0; i < n; ++i) {
            PDSElement kid;
            if (guarded([&] { PDSTreeRootGetKid(root_, i, &kid); })) continue;
            writeElement(out, kid, 0);
        }
        out.endArray();
    }
    out.endObject();
    return out.take();
}

std::string StructTree::exportNode(CosID id) {
    PDSElement el;
    if (!resolve(id, el)) return "null";
    json::Writer out;
    writeElement(out, el, 199);
    return out.take();
}

void StructTree::markDirty() {
    guarded([&] { PDDocSetFlags(pdDoc_, PDDocNeedsSave); });
}

bool StructTree::setType(CosID id, const std::string& type, std::string& err) {
    if (!validTypeName(type)) { err = "Invalid tag name"; return false; }
    PDSElement el;
    if (!resolve(id, el)) { err = "Tag not found"; return false; }
    const char* name = type.c_str();
    ASInt32 e = guarded([&] { PDSElementSetType(el, ASAtomFromString(name)); });
    if (e) { err = errorString(e); return false; }
    markDirty();
    return true;
}

bool StructTree::setText(CosID id, const std::string& field, const std::string& utf8, std::string& err) {
    const Atoms& a = atoms();
    PDSElement el;
    if (!resolve(id, el)) { err = "Tag not found"; return false; }
    ASAtom key = field == "alt" ? a.alt : field == "act" ? a.actualText : field == "ttl" ? a.t
               : field == "lang" ? a.lang : field == "e" ? a.e : ASAtomNull;
    if (key == ASAtomNull) { err = "Unknown field " + field; return false; }

    ASInt32 e = 0;
    if (!utf8.empty() && key == a.e) {
        CosObj str = makeCosText(utf8);
        e = guarded([&] { CosDictPut(el, key, str); });
    } else if (utf8.empty()) {
        e = guarded([&] { if (CosDictKnown(el, key)) CosDictRemove(el, key); });
    } else if (key == a.lang) {
        const ASUns8* bytes = reinterpret_cast<const ASUns8*>(utf8.data());
        ASInt32 n = static_cast<ASInt32>(utf8.size());
        e = guarded([&] { PDSElementSetLanguage(el, bytes, n); });
    } else {
        std::u16string u = utf::utf8ToUtf16(utf8);
        const ASUTF16Val* data = reinterpret_cast<const ASUTF16Val*>(u.data());
        ASTArraySize len = static_cast<ASTArraySize>(u.size());
        ASText text = nullptr;
        e = guarded([&] { text = ASTextFromSizedUnicode(data, kUTF16HostEndian, len); });
        if (!e) {
            e = guarded([&] {
                if (key == a.alt) PDSElementSetAltASText(el, text);
                else if (key == a.actualText) PDSElementSetActualTextASText(el, text);
                else PDSElementSetTitleASText(el, text);
            });
            guarded([&] { ASTextDestroy(text); });
        }
    }
    if (e) { err = errorString(e); return false; }
    markDirty();
    return true;
}

bool StructTree::moveTo(CosID id, CosID parent, CosID before, std::string& err) {
    const Atoms& a = atoms();
    if (!hasRoot_) { err = "Document is not tagged"; return false; }
    PDSElement el, newParent, beforeEl;
    if (!resolve(id, el)) { err = "Tag not found"; return false; }
    bool toRoot = parent == 0;
    if (!toRoot && !resolve(parent, newParent)) { err = "Target parent not found"; return false; }
    if (before && !resolve(before, beforeEl)) { err = "Target sibling not found"; return false; }
    if (before == id) { err = "Cannot move a tag before itself"; return false; }

    if (!toRoot) {
        PDSElement cur = newParent;
        for (int guard = 0; guard < 512; ++guard) {
            CosID cid = 0;
            guarded([&] { cid = CosObjGetID(cur); });
            if (cid == id) { err = "Cannot move a tag inside itself"; return false; }
            PDSElement up;
            ASBool upIsRoot = true;
            if (guarded([&] { PDSElementGetParent(cur, &up, &upIsRoot); }) || upIsRoot) break;
            cur = up;
        }
    }

    PDSElement oldParent;
    ASBool oldIsRoot = false;
    ASInt32 e = guarded([&] { PDSElementGetParent(el, &oldParent, &oldIsRoot); });
    if (e) { err = errorString(e); return false; }

    auto indexIn = [&](bool isRoot, PDSElement container, PDSElement target) -> ASInt32 {
        ASInt32 n = 0;
        guarded([&] { n = isRoot ? PDSTreeRootGetNumKids(root_) : PDSElementGetNumKids(container); });
        for (ASInt32 i = 0; i < n; ++i) {
            CosObj kid = CosNewNull();
            ASAtom kind = a.structElem;
            ASBool same = false;
            guarded([&] {
                if (isRoot) PDSTreeRootGetKid(root_, i, &kid);
                else kind = PDSElementGetKid(container, i, &kid, nullptr, nullptr);
                if (kind == a.structElem) same = CosObjEqual(kid, target);
            });
            if (same) return i;
        }
        return -1;
    };
    auto countKids = [&](bool isRoot, PDSElement container) -> ASInt32 {
        ASInt32 n = 0;
        guarded([&] { n = isRoot ? PDSTreeRootGetNumKids(root_) : PDSElementGetNumKids(container); });
        return n;
    };
    auto insertAt = [&](bool isRoot, PDSElement container, ASInt32 insertAfter) -> ASInt32 {
        return guarded([&] {
            if (isRoot) PDSTreeRootInsertKid(root_, el, insertAfter);
            else PDSElementInsertKid(container, el, insertAfter);
            CosDictPut(el, a.p, isRoot ? root_ : container);
        });
    };

    ASInt32 oldIndex = indexIn(oldIsRoot, oldParent, el);
    e = guarded([&] {
        if (oldIsRoot) PDSTreeRootRemoveKid(root_, el);
        else PDSElementRemoveKid(oldParent, el);
    });
    if (e) { err = errorString(e); return false; }

    ASInt32 insertAfter;
    if (before) {
        ASInt32 idx = indexIn(toRoot, newParent, beforeEl);
        if (idx < 0) {
            insertAt(oldIsRoot, oldParent, oldIndex <= 0 ? kPDSBeforeFirst : oldIndex - 1);
            err = "Target sibling is not a child of the target parent";
            return false;
        }
        insertAfter = idx == 0 ? kPDSBeforeFirst : idx - 1;
    } else {
        ASInt32 n = countKids(toRoot, newParent);
        insertAfter = n == 0 ? kPDSBeforeFirst : n - 1;
    }

    e = insertAt(toRoot, newParent, insertAfter);
    if (e) {
        err = errorString(e);
        insertAt(oldIsRoot, oldParent, oldIndex <= 0 ? kPDSBeforeFirst : oldIndex - 1);
        return false;
    }
    markDirty();
    return true;
}

const std::vector<McBox>& StructTree::pageBoxes(ASInt32 page) {
    auto it = pageBoxes_.find(page);
    if (it != pageBoxes_.end()) return it->second;
    std::vector<McBox>& boxes = pageBoxes_[page];
    PDPage pg = nullptr;
    PDEContent content = nullptr;
    ASInt32 e = guarded([&] {
        pg = PDDocAcquirePage(pdDoc_, page);
        content = PDPageAcquirePDEContent(pg, gExtensionID);
    });
    if (e) log::error("PDPageAcquirePDEContent page " + std::to_string(page) + ": " + errorString(e));
    if (content) walkContent(content, boxes, 0);
    if (content) guarded([&] { PDPageReleasePDEContent(pg, gExtensionID); });
    if (pg) guarded([&] { PDPageRelease(pg); });
    return boxes;
}

std::vector<PageRect> StructTree::contentRects(CosID id, size_t limit) {
    const Atoms& a = atoms();
    std::vector<PageRect> rects;
    PDSElement root;
    if (!resolve(id, root)) return rects;

    std::vector<PDSElement> stack{root};
    while (!stack.empty() && rects.size() < limit) {
        PDSElement el = stack.back();
        stack.pop_back();
        ASInt32 n = 0;
        guarded([&] { n = PDSElementGetNumKids(el); });
        std::vector<PDSElement> children;
        for (ASInt32 i = 0; i < n && rects.size() < limit; ++i) {
            CosObj kid = CosNewNull(), page = CosNewNull();
            PDSMCInfo info{};
            info.size = sizeof(PDSMCInfo);
            ASAtom kind = ASAtomNull;
            if (guarded([&] { kind = PDSElementGetKidWithMCInfo(el, i, &kid, &info, nullptr, &page); })) continue;
            if (kind == a.structElem) {
                children.push_back(kid);
            } else if (kind == a.mc) {
                ASInt32 pn = pageNumberOf(page);
                if (pn < 0) continue;
                for (const McBox& b : pageBoxes(pn))
                    if (b.mcid == info.mcid) rects.push_back({pn, b.rect});
            } else if (kind == a.objr) {
                ASFixedRect r{};
                bool ok = false;
                CosObj annotPage = page;
                guarded([&] {
                    CosObj annot = CosDictGet(kid, a.obj);
                    if (CosObjGetType(annot) != CosDict) return;
                    CosObj arr = CosDictGet(annot, a.rect);
                    if (CosObjGetType(arr) != CosArray || CosArrayLength(arr) < 4) return;
                    r.left = CosFixedValue(CosArrayGet(arr, 0));
                    r.bottom = CosFixedValue(CosArrayGet(arr, 1));
                    r.right = CosFixedValue(CosArrayGet(arr, 2));
                    r.top = CosFixedValue(CosArrayGet(arr, 3));
                    if (CosObjGetType(annotPage) == CosNull) annotPage = CosDictGet(annot, a.p);
                    ok = true;
                });
                ASInt32 pn = ok ? pageNumberOf(annotPage) : -1;
                if (pn >= 0) rects.push_back({pn, normalized(r)});
            }
        }
        for (auto it = children.rbegin(); it != children.rend(); ++it) stack.push_back(*it);
    }
    return rects;
}

CosID StructTree::hitTest(ASInt32 page, const ASFixedPoint& pt) {
    const McBox* best = nullptr;
    for (const McBox& b : pageBoxes(page)) {
        if (pt.h < b.rect.left || pt.h > b.rect.right || pt.v < b.rect.bottom || pt.v > b.rect.top) continue;
        if (!best || b.area < best->area) best = &b;
    }
    if (!best) return 0;
    ASInt32 mcid = best->mcid;
    PDSElement parent;
    ASBool found = false;
    CosID id = 0;
    guarded([&] {
        CosObj pageObj = PDDocGetPageObjByNum(pdDoc_, page);
        found = PDSMCIDGetParent(mcid, pageObj, &parent);
        if (found) id = CosObjGetID(parent);
    });
    return found ? id : 0;
}

}  // namespace remediate
