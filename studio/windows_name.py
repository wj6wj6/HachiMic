"""Let Task Manager show the background service as HachiMic instead of Python.

The base interpreter in the data directory is copied next to itself under a new name, and only
the version text of that copy is changed. It then runs the installed environment directly, which
also avoids the second process that python.exe in a virtual environment leaves behind.
"""
import ctypes
import logging
import os
import shutil
import struct
import tempfile
from pathlib import Path

NAME = "HachiMic"
_RT_VERSION = 16


def launch(runtime, home):
    """Executable and Popen options. Falls back to the unchanged runtime if anything is unusual."""
    try:
        base = _base(runtime)
        # A Python installed by the user or another tool is never modified or added to.
        if home.resolve() not in base.resolve().parents:
            return runtime, {}
        host = base.with_name(NAME + ".exe")
        if not host.is_file():
            _create(base, host)
    except (OSError, ValueError) as error:
        logging.warning("Using the plain Python process name (%s)", type(error).__name__)
        return runtime, {}
    # The same hand-over that the environment's own python.exe uses to start its base interpreter.
    return host, {"env": dict(os.environ, __PYVENV_LAUNCHER__=str(runtime))}


def _base(runtime):
    for line in (runtime.parents[1] / "pyvenv.cfg").read_text(encoding="utf-8").splitlines():
        key, _, value = line.partition("=")
        if key.strip().lower() == "home":
            return Path(value.strip()) / "python.exe"
    raise ValueError("No base interpreter")


def _create(base, host):
    handle, name = tempfile.mkstemp(dir=host.parent, prefix=NAME, suffix=".tmp")
    os.close(handle)
    copy = Path(name)
    try:
        shutil.copyfile(base, copy)
        _rename(copy, version_resource(NAME))
        os.replace(copy, host)
    finally:
        copy.unlink(missing_ok=True)


def _block(key, value=b"", children=(), text=False):
    def pad(data):
        return data + bytes(-len(data) % 4)

    size = len(value) // 2 if text else len(value)
    body = pad(bytes(6) + (key + "\0").encode("utf-16-le")) + value
    for child in children:
        body = pad(body) + child
    return struct.pack("<HHH", len(body), size, text) + body[6:]


def version_resource(name):
    """VS_VERSIONINFO in neutral language and Unicode."""
    def entry(key, value):
        return _block(key, (value + "\0").encode("utf-16-le"), text=True)

    fixed = struct.pack("<13I", 0xFEEF04BD, 0x10000, 0x10000, 0, 0x10000, 0, 0x3F, 0, 0x40004, 1, 0, 0, 0)
    # .NET ignores every name when FileVersion is missing.
    strings = [entry("FileDescription", name), entry("ProductName", name),
               entry("FileVersion", "1.0.0.0"), entry("ProductVersion", "1.0.0.0"),
               entry("InternalName", name), entry("OriginalFilename", name + ".exe"),
               entry("Comments", "Renamed copy of the Python interpreter"),
               entry("LegalCopyright", "Python: Copyright © Python Software Foundation")]
    return _block("VS_VERSION_INFO", fixed, [
        _block("StringFileInfo", children=[_block("000004b0", children=strings, text=True)], text=True),
        _block("VarFileInfo", children=[_block("Translation", struct.pack("<HH", 0, 1200))], text=True),
    ])


def _rename(path, resource):
    """Replace every version resource of an unsigned executable."""
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    pointer = ctypes.c_void_p
    visitor = ctypes.WINFUNCTYPE(w.BOOL, w.HMODULE, pointer, pointer, w.WORD, pointer)
    kernel.LoadLibraryExW.argtypes, kernel.LoadLibraryExW.restype = (w.LPCWSTR, w.HANDLE, w.DWORD), w.HMODULE
    kernel.EnumResourceLanguagesW.argtypes = w.HMODULE, pointer, pointer, visitor, pointer
    kernel.FreeLibrary.argtypes = (w.HMODULE,)
    kernel.BeginUpdateResourceW.argtypes, kernel.BeginUpdateResourceW.restype = (w.LPCWSTR, w.BOOL), w.HANDLE
    kernel.UpdateResourceW.argtypes = w.HANDLE, pointer, pointer, w.WORD, pointer, w.DWORD
    kernel.EndUpdateResourceW.argtypes = w.HANDLE, w.BOOL

    def check(result):
        if not result:
            raise ctypes.WinError(ctypes.get_last_error())
        return result

    languages = []
    module = check(kernel.LoadLibraryExW(str(path), None, 0x22))  # Data file and image resource only.
    try:
        kernel.EnumResourceLanguagesW(module, _RT_VERSION, 1,
                                      visitor(lambda *found: languages.append(found[3]) or True), None)
    finally:
        kernel.FreeLibrary(module)
    update = check(kernel.BeginUpdateResourceW(str(path), False))
    try:
        for language in languages:
            check(kernel.UpdateResourceW(update, _RT_VERSION, 1, language, None, 0))
        check(kernel.UpdateResourceW(update, _RT_VERSION, 1, 0, resource, len(resource)))
    except OSError:
        kernel.EndUpdateResourceW(update, True)
        raise
    check(kernel.EndUpdateResourceW(update, False))
