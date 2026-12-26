"""Incrementally refresh mounted text in memory. No copies on disk."""
import os
import stat
import sys
from collections import OrderedDict
from threading import Lock


class TextIndex:
    def __init__(self, budget):
        self.budget = budget
        self.lock = Lock()
        self.clear()

    def clear(self):
        with self.lock:
            self.entries = OrderedDict()
            self.size = 0

    def read(self, path):
        st = os.stat(path, follow_symlinks=False)
        if not stat.S_ISREG(st.st_mode) or st.st_size > 512_000:
            return "", ""
        revision = (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        with self.lock:
            entry = self.entries.get(path)
            if entry and entry[0] == revision:
                self.entries.move_to_end(path)
                return entry[1]
        with open(path, "r", encoding="utf-8", errors="ignore") as file:
            text = file.read(512_001)
        value = text, text.lower()
        cost = sum(map(sys.getsizeof, value)) + sys.getsizeof(path) + 256
        with self.lock:
            old = self.entries.pop(path, None)
            if old:
                self.size -= old[2]
            self.entries[path] = revision, value, cost
            self.size += cost
            while self.size > self.budget:
                self.size -= self.entries.popitem(last=False)[1][2]
        return value


index = TextIndex(24 * 1024 * 1024)
