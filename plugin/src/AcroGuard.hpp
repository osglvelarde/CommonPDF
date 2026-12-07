#pragma once

#include "PIHeaders.h"

#include <string>

namespace remediate {

// Runs `fn` inside an Acrobat exception frame and returns the Acrobat error code
// (0 on success). Acrobat raises errors with longjmp, so `fn` must not create
// objects with destructors: it should only call SDK functions and write into
// variables owned by the caller.
template <typename F>
ASInt32 guarded(F&& fn) {
    ASInt32 err = 0;
    DURING
        fn();
    HANDLER
        err = ERRORCODE;
    END_HANDLER
    return err;
}

std::string errorString(ASInt32 err);

}  // namespace remediate
