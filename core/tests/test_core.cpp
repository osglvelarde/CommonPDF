#include "remediate/json.hpp"
#include "remediate/utf.hpp"

#include <cstdio>
#include <stdexcept>
#include <string>

using namespace remediate;

static int failures = 0;

#define CHECK(cond)                                                       \
    do {                                                                  \
        if (!(cond)) {                                                    \
            std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
            ++failures;                                                   \
        }                                                                 \
    } while (0)

static void testParseCommand() {
    json::Value v = json::parse(R"({"cmd":"setType","req":7,"ids":[12,34],"value":"H1","scroll":true})");
    CHECK(v["cmd"].asString() == "setType");
    CHECK(v["req"].asInt() == 7);
    CHECK(v["ids"].items().size() == 2);
    CHECK(v["ids"].items()[1].asInt() == 34);
    CHECK(v["scroll"].asBool() == true);
    CHECK(v["missing"].isNull());
    CHECK(v["missing"].asString().empty());
}

static void testUnicodeRoundTrip() {
    json::Value v = json::parse(R"({"value":"Logo \u00e1rbol \ud83d\ude00 \"q\" \\ \n"})");
    std::string s = v["value"].asString();
    CHECK(s == "Logo \xC3\xA1rbol \xF0\x9F\x98\x80 \"q\" \\ \n");

    std::u16string u = utf::utf8ToUtf16(s);
    CHECK(utf::utf16ToUtf8(u) == s);

    json::Writer w;
    w.beginObject().key("alt").value(s).endObject();
    CHECK(json::parse(w.str())["alt"].asString() == s);
}

static void testWriterStructure() {
    json::Writer w;
    w.beginObject().key("type").value("doc").key("tree").beginArray();
    w.beginObject().key("id").value(int64_t{5}).key("k").beginArray().beginObject().key("id").value(6).endObject().endArray().endObject();
    w.beginObject().key("id").value(7).endObject();
    w.endArray().key("ok").value(true).key("none").null().endObject();
    CHECK(w.str() == R"({"type":"doc","tree":[{"id":5,"k":[{"id":6}]},{"id":7}],"ok":true,"none":null})");
    json::Value v = json::parse(w.str());
    CHECK(v["tree"].items()[0]["k"].items()[0]["id"].asInt() == 6);
}

static void testControlCharsEscaped() {
    json::Writer w;
    w.value(std::string("a\x01" "b\tc"));
    CHECK(w.str() == "\"a\\u0001b\\tc\"");
}

static void testMalformedRejected() {
    const char* bad[] = {"{", "{\"a\":}", "[1,2", "\"abc", "{\"a\" 1}", "tru", "{\"a\":1} x"};
    for (const char* b : bad) {
        bool threw = false;
        try { json::parse(b); } catch (const std::runtime_error&) { threw = true; }
        CHECK(threw);
    }
}

static void testInvalidUtf8Replaced() {
    std::u16string u = utf::utf8ToUtf16(std::string("a\xFF" "b\xC3"));
    CHECK(u.size() == 4);
    CHECK(u[0] == u'a' && u[1] == 0xFFFD && u[2] == u'b' && u[3] == 0xFFFD);
    const char16_t lone[] = {0xD800, u'x'};
    CHECK(utf::utf16ToUtf8(lone, 2) == "\xEF\xBF\xBDx");
}

int main() {
    testParseCommand();
    testUnicodeRoundTrip();
    testWriterStructure();
    testControlCharsEscaped();
    testMalformedRejected();
    testInvalidUtf8Replaced();
    if (failures) {
        std::fprintf(stderr, "%d check(s) failed\n", failures);
        return 1;
    }
    std::printf("core tests passed\n");
    return 0;
}
