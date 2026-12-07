#include "remediate/json.hpp"

#include <cmath>
#include <cstdio>
#include <stdexcept>

namespace remediate::json {

const Value& Value::operator[](const std::string& key) const {
    static const Value nullValue;
    auto it = obj_.find(key);
    return it == obj_.end() ? nullValue : it->second;
}

namespace {

class Parser {
public:
    explicit Parser(const std::string& s) : s_(s) {}

    Value parseDocument() {
        Value v = parseValue();
        skipWs();
        if (pos_ != s_.size()) fail("trailing characters");
        return v;
    }

private:
    [[noreturn]] void fail(const char* what) {
        throw std::runtime_error(std::string("json: ") + what + " at " + std::to_string(pos_));
    }

    void skipWs() {
        while (pos_ < s_.size() && (s_[pos_] == ' ' || s_[pos_] == '\n' || s_[pos_] == '\r' || s_[pos_] == '\t')) ++pos_;
    }

    bool consume(const char* lit) {
        size_t n = std::char_traits<char>::length(lit);
        if (s_.compare(pos_, n, lit) == 0) { pos_ += n; return true; }
        return false;
    }

    Value parseValue() {
        if (++depth_ > 512) fail("nesting too deep");
        skipWs();
        if (pos_ >= s_.size()) fail("unexpected end");
        Value result;
        char c = s_[pos_];
        if (c == '{') result = parseObject();
        else if (c == '[') result = parseArray();
        else if (c == '"') result = Value::string(parseString());
        else if (consume("true")) result = Value::boolean(true);
        else if (consume("false")) result = Value::boolean(false);
        else if (consume("null")) result = Value();
        else result = parseNumber();
        --depth_;
        return result;
    }

    Value parseObject() {
        Value obj = Value::object();
        ++pos_;
        skipWs();
        if (pos_ < s_.size() && s_[pos_] == '}') { ++pos_; return obj; }
        for (;;) {
            skipWs();
            if (pos_ >= s_.size() || s_[pos_] != '"') fail("expected key");
            std::string k = parseString();
            skipWs();
            if (pos_ >= s_.size() || s_[pos_] != ':') fail("expected ':'");
            ++pos_;
            obj.set(k, parseValue());
            skipWs();
            if (pos_ >= s_.size()) fail("unterminated object");
            if (s_[pos_] == ',') { ++pos_; continue; }
            if (s_[pos_] == '}') { ++pos_; return obj; }
            fail("expected ',' or '}'");
        }
    }

    Value parseArray() {
        Value arr = Value::array();
        ++pos_;
        skipWs();
        if (pos_ < s_.size() && s_[pos_] == ']') { ++pos_; return arr; }
        for (;;) {
            arr.push(parseValue());
            skipWs();
            if (pos_ >= s_.size()) fail("unterminated array");
            if (s_[pos_] == ',') { ++pos_; continue; }
            if (s_[pos_] == ']') { ++pos_; return arr; }
            fail("expected ',' or ']'");
        }
    }

    Value parseNumber() {
        size_t start = pos_;
        if (s_[pos_] == '-') ++pos_;
        while (pos_ < s_.size() && (isdigit(static_cast<unsigned char>(s_[pos_])) || s_[pos_] == '.' ||
                                    s_[pos_] == 'e' || s_[pos_] == 'E' || s_[pos_] == '+' || s_[pos_] == '-'))
            ++pos_;
        if (start == pos_) fail("unexpected character");
        try {
            return Value::number(std::stod(s_.substr(start, pos_ - start)));
        } catch (...) {
            fail("bad number");
        }
    }

    unsigned parseHex4() {
        if (pos_ + 4 > s_.size()) fail("bad \\u escape");
        unsigned v = 0;
        for (int i = 0; i < 4; ++i) {
            char c = s_[pos_++];
            v <<= 4;
            if (c >= '0' && c <= '9') v |= c - '0';
            else if (c >= 'a' && c <= 'f') v |= c - 'a' + 10;
            else if (c >= 'A' && c <= 'F') v |= c - 'A' + 10;
            else fail("bad hex digit");
        }
        return v;
    }

    static void appendUtf8(std::string& out, unsigned cp) {
        if (cp < 0x80) out += static_cast<char>(cp);
        else if (cp < 0x800) {
            out += static_cast<char>(0xC0 | (cp >> 6));
            out += static_cast<char>(0x80 | (cp & 0x3F));
        } else if (cp < 0x10000) {
            out += static_cast<char>(0xE0 | (cp >> 12));
            out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            out += static_cast<char>(0x80 | (cp & 0x3F));
        } else {
            out += static_cast<char>(0xF0 | (cp >> 18));
            out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
            out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            out += static_cast<char>(0x80 | (cp & 0x3F));
        }
    }

    std::string parseString() {
        ++pos_;
        std::string out;
        while (pos_ < s_.size()) {
            char c = s_[pos_++];
            if (c == '"') return out;
            if (c != '\\') { out += c; continue; }
            if (pos_ >= s_.size()) break;
            char e = s_[pos_++];
            switch (e) {
                case '"': out += '"'; break;
                case '\\': out += '\\'; break;
                case '/': out += '/'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                case 'u': {
                    unsigned cp = parseHex4();
                    if (cp >= 0xD800 && cp <= 0xDBFF && pos_ + 6 <= s_.size() && s_[pos_] == '\\' && s_[pos_ + 1] == 'u') {
                        pos_ += 2;
                        unsigned lo = parseHex4();
                        if (lo >= 0xDC00 && lo <= 0xDFFF) cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                        else { appendUtf8(out, 0xFFFD); cp = lo; }
                    }
                    appendUtf8(out, cp);
                    break;
                }
                default: fail("bad escape");
            }
        }
        fail("unterminated string");
    }

    const std::string& s_;
    size_t pos_ = 0;
    int depth_ = 0;
};

}  // namespace

Value parse(const std::string& text) { return Parser(text).parseDocument(); }

void appendEscaped(std::string& out, const std::string& s) {
    out += '"';
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof buf, "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    out += '"';
}

void Writer::separator() {
    if (afterKey_) { afterKey_ = false; return; }
    if (!first_.empty()) {
        if (!first_.back()) out_ += ',';
        first_.back() = false;
    }
}

Writer& Writer::beginObject() { separator(); out_ += '{'; first_.push_back(true); return *this; }
Writer& Writer::endObject() { out_ += '}'; first_.pop_back(); return *this; }
Writer& Writer::beginArray() { separator(); out_ += '['; first_.push_back(true); return *this; }
Writer& Writer::endArray() { out_ += ']'; first_.pop_back(); return *this; }

Writer& Writer::key(const std::string& k) {
    separator();
    appendEscaped(out_, k);
    out_ += ':';
    afterKey_ = true;
    return *this;
}

Writer& Writer::value(const std::string& s) { separator(); appendEscaped(out_, s); return *this; }
Writer& Writer::value(int64_t n) { separator(); out_ += std::to_string(n); return *this; }

Writer& Writer::value(double d) {
    separator();
    if (!std::isfinite(d)) { out_ += "null"; return *this; }
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.6g", d);
    out_ += buf;
    return *this;
}

Writer& Writer::value(bool b) { separator(); out_ += b ? "true" : "false"; return *this; }
Writer& Writer::null() { separator(); out_ += "null"; return *this; }
Writer& Writer::raw(const std::string& json) { separator(); out_ += json; return *this; }

}  // namespace remediate::json
