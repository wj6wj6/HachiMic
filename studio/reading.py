"""What the model is asked to say. Scripts, captions and history keep the author's text."""
import json
import re
import threading
from pathlib import Path

from .library import validate_text
from .settings import HOME, StudioError, save_json

FILE = HOME / "readings.json"
LIMIT = 200

_PAIRS = Path(__file__).with_name("simplified.txt").read_text(encoding="utf-8").split("\n")
_TABLE = str.maketrans(_PAIRS[0], _PAIRS[1])
# One Traditional character, two Simplified ones. These words keep the original.
_CONTEXT = (
    (re.compile(r"(?<![名巨原论論专專编編译譯显顯卓昭土拙所])著(?![名作称稱者述录錄]|有[《“「『])"), "着"),
    (re.compile(r"乾(?![坤隆卦陵嘉])"), "干"),
    (re.compile(r"(?<![狼枕蕴蘊])藉"), "借"),
)


def simplify(text):
    """The model was mostly trained on Simplified Chinese. Length never changes."""
    for pattern, replacement in _CONTEXT:
        text = pattern.sub(replacement, text)
    return text.translate(_TABLE)


class Readings:
    def __init__(self, path=None):
        self.path = path or FILE
        self.lock = threading.Lock()
        self.simplified = True
        self.items = []
        self._compile()
        if self.path.is_file():
            try:
                self._accept(json.loads(self.path.read_text(encoding="utf-8")))
            except (OSError, ValueError, StudioError) as error:
                raise StudioError("无法读取读音表 readings.json，已保留原文件。") from error

    def listing(self):
        with self.lock:
            return dict(simplify=self.simplified, items=self.items)

    def save(self, data):
        with self.lock:
            before = self.simplified, self.items
            self._accept(data)
            try:
                save_json(self.path, dict(simplify=self.simplified, items=self.items))
            except OSError as error:
                self.simplified, self.items = before
                self._compile()
                raise StudioError("读音表没有保存，请检查磁盘空间。") from error
            return dict(simplify=self.simplified, items=self.items)

    def _accept(self, data):
        if not isinstance(data, dict) or not isinstance(data.get("simplify"), bool):
            raise StudioError("读音表格式不正确。")
        rows = data.get("items")
        if not isinstance(rows, list) or len(rows) > LIMIT:
            raise StudioError(f"读音表最多 {LIMIT} 条。")
        items, seen = [], set()
        for row in rows:
            if not isinstance(row, dict):
                raise StudioError("读音表格式不正确。")
            try:
                item = {"from": validate_text(row.get("from"), 20), "to": validate_text(row.get("to"), 40)}
            except StudioError:
                raise StudioError("每条读音都要填写原文（20 字内）和读作（40 字内）。") from None
            if any(re.search(r"[\r\n\t]", value) for value in item.values()):
                raise StudioError("读音不能换行。")
            key = simplify(item["from"])
            if key in seen:
                raise StudioError(f"“{item['from']}”重复了，请只保留一条。")
            seen.add(key)
            items.append(item)
        self.simplified, self.items = data["simplify"], items
        self._compile()

    def _compile(self):
        # Entries match either script. Longer words win over the characters inside them.
        self._map = {simplify(item["from"]): item["to"] for item in self.items}
        words = sorted(self._map, key=len, reverse=True)
        self._pattern = re.compile("|".join(map(re.escape, words))) if words else None

    def spoken(self, text):
        with self.lock:
            plain = simplify(text)
            result, end = [], 0
            for match in self._pattern.finditer(plain) if self._pattern else ():
                result += (plain if self.simplified else text)[end:match.start()], self._map[match[0]]
                end = match.end()
            result.append((plain if self.simplified else text)[end:])
            spoken = "".join(result)
            return simplify(spoken) if self.simplified else spoken
