"""The running marker of one data directory, and proof that its owner is gone.

`control` holds the secret of the running service. A service that is killed cannot remove it.
The service therefore also keeps an operating system lock on `control.lock` for as long as it
lives, and records there which marker it wrote. The system drops the lock when a process ends for
any reason. A marker is only cleared when the lock is free and the record matches, so markers from
earlier versions, copied directories and services on another port are left alone.
"""
import errno
import hashlib
import logging
import os
import sys
import time

# Beyond the content, because Windows locks also block reading.
_OFFSET = 1 << 30


def _try_lock(file):
    """False if another process holds it. Other errors mean this disk cannot lock files."""
    try:
        if sys.platform == "win32":
            import msvcrt
            file.seek(_OFFSET)
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError as error:
        if error.errno in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
            return False
        raise


def _wait_lock(file, seconds):
    """Windows frees the lock a few milliseconds after a killed process is gone."""
    deadline = time.monotonic() + seconds
    while not _try_lock(file):
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.02)
    return True


def _clear(file, control):
    """Call with the lock held. True if no marker is left."""
    try:
        owner = hashlib.sha256(control.read_bytes()).digest()
    except FileNotFoundError:
        return True
    file.seek(0)
    if file.read() != owner:
        return False
    control.unlink()
    return True


def clear_orphan(home):
    """Remove the marker of a service that was killed. Never raises."""
    try:
        with (home / "control.lock").open("r+b") as file:  # Closing also unlocks.
            return _wait_lock(file, 0.3) and _clear(file, home / "control")
    except OSError:
        return False


class Marker:
    """Owned by the service from startup until its process ends."""

    def __init__(self, home, token):
        self.path = home / "control"
        self.token = token
        self.file = None
        try:
            self._lock(home / "control.lock")
            with self.path.open("x", encoding="ascii") as marker:
                marker.write(token)
        except BaseException:
            self._unlock()
            raise

    def _lock(self, path):
        try:
            self.file = path.open("a+b")
            # A command may be checking the same lock for a moment.
            if not _wait_lock(self.file, 1):
                raise FileExistsError
        except FileExistsError:
            raise
        except OSError as error:
            logging.warning("Automatic recovery is unavailable on this disk (%s)", type(error).__name__)
            return self._unlock()
        if not _clear(self.file, self.path):
            raise FileExistsError
        self.file.truncate(0)
        self.file.write(hashlib.sha256(self.token.encode("ascii")).digest())
        self.file.flush()
        os.fsync(self.file.fileno())  # On disk before the marker, in case the power fails.

    def _unlock(self):
        if self.file:
            self.file.close()
            self.file = None

    def close(self):
        try:
            if self.path.is_file() and self.path.read_text(encoding="ascii") == self.token:
                self.path.unlink()
        finally:
            self._unlock()
